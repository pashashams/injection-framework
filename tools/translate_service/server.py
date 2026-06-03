"""Local Persian->English translation microservice (localhost-only).

Loads a lightweight, CPU-friendly MT model ONCE in a background thread at startup
and exposes two endpoints to the Node/Express backend only:

    GET  /health     -> { status: loading|ok|error, model, device, error? }
    POST /translate  -> { translatedText, provider, model }

Default model: `persiannlp/mt5-small-parsinlu-opus-translation_fa_en` — an
mT5-small model fine-tuned specifically for fa->en, small enough to run on CPU.
The model is configurable via LOCAL_TRANSLATION_MODEL (swap without code changes).

Design notes / safety:
  * Binds to 127.0.0.1 only — never publicly exposed. Express is the sole caller.
  * The model loads on a background thread so the server can answer /health with
    "loading" immediately (first-run downloads the weights).
  * This parsinlu model takes RAW Persian text — NO task prefix. A prefix is kept
    configurable (LOCAL_TRANSLATION_PREFIX, default empty) for models that need
    one; it is applied in exactly one place.
  * The model doesn't follow instructions, so we don't rely on prompting to
    protect non-translatable tokens. Instead we do lightweight pre/post-
    processing: URLs, relationship enum keys, and obvious ids/slugs are swapped
    for sentinel placeholders before translation and restored afterwards.

Config via environment (all optional, with safe defaults):
    LOCAL_TRANSLATION_MODEL          (default: persiannlp/mt5-small-parsinlu-opus-translation_fa_en)
    LOCAL_TRANSLATION_DEVICE         (auto | cpu | cuda; default: cpu)
    LOCAL_TRANSLATION_MAX_NEW_TOKENS (default: 128)
    LOCAL_TRANSLATION_PREFIX         (default: "" — no task prefix for this model)
    LOCAL_TRANSLATION_PROVIDER_NAME  (default: local_mt5_fa_en — echoed in responses)
    LOCAL_TRANSLATION_HOST           (default: 127.0.0.1)
    LOCAL_TRANSLATION_PORT           (default: 8010)
"""
import json
import os
import re
import threading

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel

# ---- configuration (env-driven; model is NOT hardcoded beyond the default) ----
_HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_NAME = os.environ.get("LOCAL_TRANSLATION_MODEL", "persiannlp/mt5-small-parsinlu-opus-translation_fa_en")
DEVICE_PREF = os.environ.get("LOCAL_TRANSLATION_DEVICE", "cpu").lower()
MAX_NEW_TOKENS = int(os.environ.get("LOCAL_TRANSLATION_MAX_NEW_TOKENS", "128"))
# Optional task prefix (applied in ONE place). Empty for the parsinlu fa->en model.
PREFIX = os.environ.get("LOCAL_TRANSLATION_PREFIX", "")
PROVIDER_NAME = os.environ.get("LOCAL_TRANSLATION_PROVIDER_NAME", "local_mt5_fa_en")
GLOSSARY_PATH = os.environ.get("LOCAL_TRANSLATION_GLOSSARY", os.path.join(_HERE, "glossary.fa-en.json"))
HOST = os.environ.get("LOCAL_TRANSLATION_HOST", "127.0.0.1")
PORT = int(os.environ.get("LOCAL_TRANSLATION_PORT", "8010"))

# ---- shared model state (read by /health, written by the loader thread) ----
STATE = {
    "status": "loading",   # loading | ok | error
    "model": MODEL_NAME,
    "device": None,
    "error": None,
}
_tokenizer = None
_model = None
_torch = None


def _resolve_device():
    global _torch
    import torch
    _torch = torch
    if DEVICE_PREF == "cpu":
        return "cpu"
    if DEVICE_PREF == "cuda":
        return "cuda" if torch.cuda.is_available() else "cpu"
    # auto
    return "cuda" if torch.cuda.is_available() else "cpu"


def _load_model():
    """Runs on a background thread. Sets STATE to ok/error when done."""
    global _tokenizer, _model
    try:
        device = _resolve_device()
        STATE["device"] = device
        print(f"[translate] loading model '{MODEL_NAME}' on device '{device}' "
              f"(first run downloads the weights — please wait)…", flush=True)

        from transformers import AutoTokenizer, AutoModelForSeq2SeqLM

        # use_fast=False → load the SentencePiece (slow) tokenizer mT5 ships with,
        # which avoids fast-tokenizer/protobuf conversion issues on Windows.
        _tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME, use_fast=False)
        dtype = _torch.float16 if device == "cuda" else _torch.float32
        _model = AutoModelForSeq2SeqLM.from_pretrained(
            MODEL_NAME, torch_dtype=dtype, low_cpu_mem_usage=True
        )
        _model.to(device)
        _model.eval()

        STATE["status"] = "ok"
        print(f"[translate] model ready ✓  ({MODEL_NAME} on {device})", flush=True)
    except Exception as exc:  # noqa: BLE001 — surface any load failure via /health
        STATE["status"] = "error"
        STATE["error"] = str(exc)
        print(f"[translate] MODEL LOAD FAILED: {exc}", flush=True)


# ---- non-translatable token protection + glossary (segment-based) -------
# Small MT models mangle in-text sentinel placeholders unreliably (mt5-small
# turns "XX0XX" into "XXXVIII", drops "⟦0⟧", etc.). So instead of masking, we
# SPLIT the text on protected spans and translate ONLY the non-protected
# segments. Two kinds of protected span:
#   * VERBATIM  — URLs, relationship enum keys, ids/slugs → emitted unchanged.
#   * GLOSSARY  — a configured fa phrase → emitted as its English value, so the
#                 model never sees (and never mistranslates) proper nouns / terms.
# Protected spans never pass through the model. Relative ordering is preserved
# (word-order shifts between fa/en are accepted for a lightweight model).
_ENUM_KEYS = ["HAS_HEAD", "HAS_BRANCH", "RELATED_TO", "DEPENDS_ON", "INFLUENCES", "CONTRIBUTES_TO"]
_VERBATIM_PATTERNS = (
    r"https?://\S+|www\.\S+"                                   # URLs
    r"|\b(?:" + "|".join(_ENUM_KEYS) + r")\b"                  # relationship enum keys
    r"|\b[a-z0-9]+(?:[-_][a-z0-9]+)+\b"                        # ids / slugs (a-b, a_b)
)

GLOSSARY = {}        # { fa_term: en_value }


def _load_glossary():
    """Load the fa->en glossary. Glossary is the highest-priority protection:
    proper nouns / org / project / technical terms map to an exact English value
    the model never gets to mistranslate."""
    global GLOSSARY
    glossary = {}
    try:
        with open(GLOSSARY_PATH, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        glossary = {k: v for k, v in raw.items() if not k.startswith("_") and isinstance(v, str)}
        print(f"[translate] glossary loaded: {len(glossary)} term(s) from {GLOSSARY_PATH}", flush=True)
    except FileNotFoundError:
        print(f"[translate] no glossary at {GLOSSARY_PATH} (continuing without one)", flush=True)
    except Exception as exc:  # noqa: BLE001 — bad glossary must not break the service
        print(f"[translate] glossary load failed ({exc}); continuing without one", flush=True)
    GLOSSARY = glossary


# ---- person-name transliteration -----------------------------------------
# Person names must be TRANSLITERATED (sound-preserving), never semantically
# translated (mt5-small turned "پویان شمس" into "a shuttlecock"). This is a
# best-effort fa->Latin romanizer — NOT perfect (Persian omits short vowels), but
# it always yields a recognizable name instead of a wrong word. For exact spelling,
# add the name to the glossary (which overrides transliteration).
_PERSIAN_RE = re.compile(r"[؀-ۿ]")


def _has_persian(s):
    return bool(_PERSIAN_RE.search(s or ""))


_DIGRAPH = {"خ": "kh", "چ": "ch", "ش": "sh", "ژ": "zh", "غ": "gh", "ق": "gh"}
# (romanization, kind) — kind: "v" vowel, "c" consonant, "x" silent
_CHAR_MAP = {
    "ا": ("a", "v"), "آ": ("a", "v"), "أ": ("a", "v"), "إ": ("e", "v"), "ؤ": ("o", "v"),
    "ء": ("", "x"), "ئ": ("", "x"), "ة": ("h", "c"),
    "ب": ("b", "c"), "پ": ("p", "c"), "ت": ("t", "c"), "ث": ("s", "c"), "ج": ("j", "c"),
    "ح": ("h", "c"), "د": ("d", "c"), "ذ": ("z", "c"), "ر": ("r", "c"), "ز": ("z", "c"),
    "س": ("s", "c"), "ص": ("s", "c"), "ض": ("z", "c"), "ط": ("t", "c"), "ظ": ("z", "c"),
    "ع": ("a", "v"), "ف": ("f", "c"), "ک": ("k", "c"), "ك": ("k", "c"), "گ": ("g", "c"),
    "ل": ("l", "c"), "م": ("m", "c"), "ن": ("n", "c"), "ه": ("h", "c"),
    # short-vowel diacritics
    "َ": ("a", "v"), "ُ": ("o", "v"), "ِ": ("e", "v"), "ّ": ("", "x"), "ْ": ("", "x"),
}


def _translit_word(word):
    chars = [c for c in word if c != "‌"]  # drop ZWNJ
    units = []
    for i, ch in enumerate(chars):
        if ch in _DIGRAPH:
            units.append((_DIGRAPH[ch], "c"))
        elif ch == "و":
            units.append(("v", "c") if i == 0 else ("ou", "v"))  # initial و = consonant v
        elif ch in ("ی", "ي"):
            units.append(("y", "c") if i == 0 else ("i", "v"))   # initial ی = consonant y
        elif ch in _CHAR_MAP:
            units.append(_CHAR_MAP[ch])
        else:
            units.append((ch, "o"))  # digits / latin / punctuation: keep as-is
    out, prev = "", None
    for text, kind in units:
        if prev == "c" and kind == "c":
            out += "a"  # epenthetic vowel so consonant clusters stay pronounceable
        out += text
        prev = kind if kind in ("c", "v") else None
    return out.capitalize()


def _translit(text):
    return " ".join(_translit_word(w) for w in text.split() if w).strip()


# ---- person-context detection ---------------------------------------------
_PERSON_CAT_WORDS = ("person", "personality", "individual", "people", "فرد", "شخص", "اشخاص", "افراد")


def _is_person(context):
    if not context:
        return False
    typ = str(context.get("type") or "").lower()
    role = str(context.get("role") or "").lower()
    cat = str(context.get("category") or "").lower()
    if typ == "person" or role == "person":
        return True
    return any(w in cat for w in _PERSON_CAT_WORDS)


def _person_names(context):
    """Persian name spans to protect for a person node (its own title/name)."""
    if not _is_person(context):
        return []
    names = []
    for key in ("titleFa", "title"):
        v = str((context or {}).get(key) or "").strip()
        if v and _has_persian(v) and v not in names:
            names.append(v)
    return names


def _build_protect(context):
    """Per-request: build the replacement map + split regex.
    Priority (highest first): glossary exact > protected person name (translit).
    Verbatim patterns (URLs/enum/slug) are matched too and kept unchanged."""
    repl = dict(GLOSSARY)  # glossary wins
    for name in _person_names(context):
        if name not in repl:          # never override a glossary entry
            repl[name] = _translit(name)
    parts = []
    if repl:
        keys = sorted(repl.keys(), key=len, reverse=True)  # longest match first
        parts.append("|".join(re.escape(k) for k in keys))
    parts.append(_VERBATIM_PATTERNS)
    rx = re.compile("(" + "|".join(parts) + ")")  # one group → odd-index = protected
    return rx, repl


def _run_model(text):
    """Translate a single non-protected segment of Persian text."""
    # parsinlu fa->en takes raw text; PREFIX is empty by default (configurable).
    model_input = f"{PREFIX} {text}".strip() if PREFIX else text
    inputs = _tokenizer(model_input, return_tensors="pt").to(STATE["device"])
    with _torch.no_grad():
        output_ids = _model.generate(
            **inputs,
            max_new_tokens=MAX_NEW_TOKENS,
            num_beams=1,
            do_sample=False,
        )
    return _tokenizer.decode(output_ids[0], skip_special_tokens=True).strip()


def _translate(text, context=None):
    rx, repl = _build_protect(context)
    parts = rx.split(text)
    out = []
    for i, part in enumerate(parts):
        if i % 2 == 1:
            # protected span: glossary/person → English value; else (URL/enum/slug) verbatim
            out.append(repl.get(part, part))
        else:
            seg = part.strip()
            if seg:
                out.append(_run_model(seg))
    # collapse whitespace introduced by joining segments
    return re.sub(r"\s+", " ", " ".join(out)).strip()


_load_glossary()  # load at import so glossary is ready before any request


# ---- API ----
app = FastAPI(title="Local fa->en translation", docs_url=None, redoc_url=None)


class TranslateBody(BaseModel):
    sourceLocale: str = "fa"
    targetLocale: str = "en"
    fieldName: str | None = None
    text: str = ""
    # optional node context (type/role/category/titleFa/title) used to detect
    # person nodes and protect their name spans via transliteration
    context: dict | None = None


@app.on_event("startup")
def _startup():
    threading.Thread(target=_load_model, daemon=True).start()


@app.get("/health")
def health():
    return {
        "status": STATE["status"],
        "model": STATE["model"],
        "device": STATE["device"],
        "error": STATE["error"],
    }


@app.post("/translate")
def translate(body: TranslateBody):
    if STATE["status"] == "loading":
        return JSONResponse(status_code=503, content={"error": "Model is still loading", "status": "loading"})
    if STATE["status"] == "error":
        return JSONResponse(status_code=503, content={"error": f"Model failed to load: {STATE['error']}", "status": "error"})

    text = (body.text or "").strip()
    if not text:
        return {"translatedText": "", "provider": PROVIDER_NAME, "model": MODEL_NAME}

    translated = _translate(text, body.context)
    return {"translatedText": translated, "provider": PROVIDER_NAME, "model": MODEL_NAME}


if __name__ == "__main__":
    import uvicorn
    print(f"[translate] starting local translation service on http://{HOST}:{PORT} "
          f"(localhost-only)…", flush=True)
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
