# Local Persian → English translation service (lightweight, CPU-friendly)

A small **localhost-only** FastAPI service that runs a lightweight fa→en
machine-translation model locally, so the app needs **no external/paid
translation API** (no Anthropic, no Google Translate, no Gemini).

**Default model:** [`persiannlp/mt5-small-parsinlu-opus-translation_fa_en`](https://huggingface.co/persiannlp/mt5-small-parsinlu-opus-translation_fa_en)
— an mT5-small model fine-tuned specifically for Persian→English. It is far
smaller than a 3B model and runs on CPU. The model is configurable via
`LOCAL_TRANSLATION_MODEL` (swap without code changes).

The Node/Express backend (`/api/admin/translate`) is the **only** caller. The
service binds to `127.0.0.1` and is never exposed publicly. The frontend never
talks to it directly.

---

## 1. Create a virtual environment (do NOT install globally)

**Windows (PowerShell):**

```powershell
python -m venv .venv-translate
.venv-translate\Scripts\activate
```

**macOS / Linux:**

```bash
python -m venv .venv-translate
source .venv-translate/bin/activate
```

## 2. Install dependencies (CPU-only PyTorch)

With the venv **activated**:

```powershell
npm run translate:install
```

That runs, in order:

```
python -m pip install torch==2.2.2 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r tools/translate_service/requirements.txt
```

> The **CPU index URL is important** — it installs a small CPU-only PyTorch wheel
> and never pulls a multi-GB CUDA build. `torch` is deliberately **not** in
> `requirements.txt` so it can only come from the CPU index.

Prefer to run it by hand (same thing):

```powershell
python -m pip install torch==2.2.2 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r tools/translate_service/requirements.txt
```

For GPU later, install a CUDA torch build from
<https://pytorch.org/get-started/locally/> and set `LOCAL_TRANSLATION_DEVICE=cuda`.

---

## 3. Run the service

```powershell
# venv still activated
python tools/translate_service/server.py
# or:
npm run translate:serve
```

Watch the logs — the model loads in the background:

```
[translate] loading model 'persiannlp/mt5-small-parsinlu-opus-translation_fa_en' on device 'cpu' (first run downloads the weights — please wait)…
[translate] model ready ✓  (persiannlp/mt5-small-parsinlu-opus-translation_fa_en on cpu)
```

Check readiness:

```powershell
curl http://127.0.0.1:8010/health
# {"status":"ok","model":"persiannlp/mt5-small-parsinlu-opus-translation_fa_en","device":"cpu","error":null}
```

Quick translation test (raw Persian, no prefix):

```powershell
curl -X POST http://127.0.0.1:8010/translate -H "Content-Type: application/json" -d "{\"sourceLocale\":\"fa\",\"targetLocale\":\"en\",\"fieldName\":\"descriptionFa\",\"text\":\"شبکه هوش مصنوعی ایران\"}"
```

---

## 4. Recommended dev workflow

The main app does **not** depend on this service. `npm run dev:full` starts only
Node + Vite; if the translation service is down, the editor shows a warning and
you edit English manually.

**Safe workflow (two terminals):**

```
Terminal 1:  python tools/translate_service/server.py
Terminal 2:  npm run dev:full
```

Optional all-in-one (not the primary command): `npm run dev:full:translate`.

---

## 5. Resource notes

`persiannlp/mt5-small-parsinlu-opus-translation_fa_en` is an **mT5-small** model:

- **First run downloads ~1–1.2 GB** of weights (cached afterwards under your
  Hugging Face cache, e.g. `%USERPROFILE%\.cache\huggingface`).
- **CPU**: practical for field-level translation — typically ~1–4 s per field
  after warm-up; modest RAM.
- If you want different speed/quality, swap `LOCAL_TRANSLATION_MODEL` in
  `server/.env` — **no code changes required**.

Node guards every request with `LOCAL_TRANSLATION_TIMEOUT_MS` (default 60s) and
returns a clear 503 if the service is loading, down, or too slow — saving Persian
content is never blocked.

---

## 6. Configuration (env)

| Variable | Default | Meaning |
|---|---|---|
| `LOCAL_TRANSLATION_MODEL` | `persiannlp/mt5-small-parsinlu-opus-translation_fa_en` | HF model id |
| `LOCAL_TRANSLATION_DEVICE` | `cpu` | `cpu` \| `auto` \| `cuda` |
| `LOCAL_TRANSLATION_MAX_NEW_TOKENS` | `128` | max generated tokens |
| `LOCAL_TRANSLATION_PREFIX` | `` (empty) | optional task prefix (parsinlu needs none) |
| `LOCAL_TRANSLATION_PROVIDER_NAME` | `local_mt5_fa_en` | provider string echoed in responses |
| `LOCAL_TRANSLATION_HOST` | `127.0.0.1` | bind host (keep localhost) |
| `LOCAL_TRANSLATION_PORT` | `8010` | bind port |

---

## 7. Windows troubleshooting (DLL / PyTorch)

If `python tools/translate_service/server.py` shows the model status as `error`
on `/health` with a DLL message such as **`c10.dll`**, **`fbgemm.dll`**, or
*"DLL load failed while importing _C"*:

1. **Install the latest Microsoft Visual C++ Redistributable (x64)** and reboot:
   <https://aka.ms/vs/17/release/vc_redist.x64.exe>. PyTorch's native libs need it.
2. **Make sure torch is the CPU build** installed from the CPU index (step 2).
   A mismatched/partial install is the usual cause — reinstall cleanly:
   ```powershell
   python -m pip uninstall -y torch
   python -m pip install torch==2.2.2 --index-url https://download.pytorch.org/whl/cpu
   ```
3. Use a **64-bit Python** (`python -c "import platform; print(platform.architecture())"` → `64bit`).
4. If the **mT5 tokenizer** fails to load, ensure `sentencepiece` and `protobuf<5`
   are installed (they are in `requirements.txt`).

`/health` always reports the real load error, so check it first:

```powershell
curl http://127.0.0.1:8010/health
```

---

## 8. Non-translatable token protection + glossary

The model doesn't follow instructions and is small, so it can mistranslate
proper nouns and mangle special tokens. The service handles this **without
sending those spans through the model at all** (segment-based): the text is
split on protected spans, only the Persian segments are translated, and the
protected spans are reinserted in order.

Two kinds of protected span:

- **Verbatim** — **URLs**, relationship **enum keys** (`HAS_HEAD`, `HAS_BRANCH`,
  `RELATED_TO`, `DEPENDS_ON`, `INFLUENCES`, `CONTRIBUTES_TO`), and obvious
  **ids/slugs** — emitted unchanged.
- **Glossary** — terms in `glossary.fa-en.json` (person/org/project names,
  technical AI terms) — emitted as their English value, so the model can never
  mistranslate them.

### Glossary

`tools/translate_service/glossary.fa-en.json` (override path with
`LOCAL_TRANSLATION_GLOSSARY`) maps a Persian phrase → its English form:

```json
{
  "شبکه هوش مصنوعی ایران": "Iran Artificial Intelligence Network",
  "بینایی ماشین": "Computer Vision",
  "هوش مصنوعی": "Artificial Intelligence",
  "علی فرهادی": "Ali Farhadi"
}
```

- Longer phrases are matched before shorter ones (the full network name wins over
  "هوش مصنوعی"). Keys starting with `_` are ignored (use for comments).
- Add entries freely; the file is loaded at startup, so **restart the service**
  after editing it.
- This is a quality guardrail only — it does not change the model.

**Add proper names and project terms here.** Person names, organization names, and
project/technical terms must NOT be semantically translated (the small model once
turned "پویان شمس" into "a shuttlecock"). The glossary is the **accurate** fix —
e.g. `"پویان شمس": "Pouyan Shams"`. Glossary terms are split out and protected
*before* model inference, so they always come back exactly as written.

### Person names & transliteration (fallback)

When a translation request's `context` indicates a **person node**
(`context.type === "person"`, `context.role === "person"`, or a person-ish
`context.category`), the person's Persian name (`context.titleFa` / `context.title`)
is protected and **transliterated** (sound-preserving) instead of being sent to
the model — so an unknown name becomes e.g. `محمد رضایی → Mahamad Razaii` rather
than a wrong English word.

Priority (highest first): **glossary exact → protected person name (transliteration)
→ verbatim tokens (URL/enum/slug) → model translation** for ordinary prose.

Transliteration is best-effort (Persian omits short vowels), so for **exact**
spelling of a name, add it to the glossary — the glossary always overrides
transliteration.
