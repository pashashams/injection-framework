/* Translation provider abstraction.

   The rest of the app talks to translateText() and never to a specific vendor.
   The active provider is chosen by env (TRANSLATION_PROVIDER). Swapping providers
   means adding an adapter here — no controller/route/UI change.

   Providers:
     local_mt5_fa_en (DEFAULT) — a LOCAL Python service running a lightweight,
                              CPU-friendly fa->en model (default
                              persiannlp/mt5-small-parsinlu-opus-translation_fa_en).
                              No external/paid API, no key. localhost only.
     local_madlad           — same local service contract, heavier MADLAD model
                              (kept working for back-compat; not the default).
     anthropic              — Claude API adapter, kept for the abstraction but
                              dormant (only used if explicitly selected AND
                              ANTHROPIC_API_KEY is set).
     none                   — disabled (manual English editing only).

   Any provider whose name starts with "local" is served by the same generic
   localhost adapter below — they differ only in which model the Python service
   loads (LOCAL_TRANSLATION_MODEL), so swapping models needs no Node change.

   CONFIG (server/.env):
     TRANSLATION_PROVIDER            = local_mt5_fa_en | local_madlad | anthropic | none
     LOCAL_TRANSLATION_URL           = http://127.0.0.1:8010/translate
     LOCAL_TRANSLATION_MODEL         = persiannlp/mt5-small-parsinlu-opus-translation_fa_en (configurable)
     LOCAL_TRANSLATION_DEVICE        = cpu | auto | cuda
     LOCAL_TRANSLATION_MAX_NEW_TOKENS= 128
     LOCAL_TRANSLATION_TIMEOUT_MS    = 60000  (Node request timeout → graceful 503)
     ANTHROPIC_API_KEY               = sk-...  (optional / unused for local providers)
     TRANSLATION_MODEL               = <claude model id> (anthropic only)

   No secret/model id reaches the frontend; only translatedText/provider/model are
   returned by the endpoint. */

/* Defaults — overridable from .env without code changes. */
const DEFAULT_MODEL = "claude-sonnet-4-6";                 // anthropic (dormant)
const DEFAULT_LOCAL_MODEL = "persiannlp/mt5-small-parsinlu-opus-translation_fa_en";
const DEFAULT_LOCAL_URL = "http://127.0.0.1:8010/translate";
const DEFAULT_LOCAL_TIMEOUT_MS = 60000;

export function getTranslationConfig() {
  return {
    provider: (process.env.TRANSLATION_PROVIDER || "local_mt5_fa_en").toLowerCase(),
    apiKey: process.env.ANTHROPIC_API_KEY || "",
    model: process.env.TRANSLATION_MODEL || DEFAULT_MODEL,
    localUrl: process.env.LOCAL_TRANSLATION_URL || DEFAULT_LOCAL_URL,
    localModel: process.env.LOCAL_TRANSLATION_MODEL || DEFAULT_LOCAL_MODEL,
    localDevice: process.env.LOCAL_TRANSLATION_DEVICE || "auto",
    localMaxNewTokens: Number(process.env.LOCAL_TRANSLATION_MAX_NEW_TOKENS) || 256,
    localTimeoutMs: Number(process.env.LOCAL_TRANSLATION_TIMEOUT_MS) || DEFAULT_LOCAL_TIMEOUT_MS,
  };
}

export function getTranslationProvider() {
  return getTranslationConfig().provider;
}

/* True only when the active provider has everything it needs to run. For the
   local provider this just means a URL is configured (there's always a default);
   "service down/loading" is detected per-request and surfaced as a clear 503. */
export function isTranslationConfigured() {
  const { provider, apiKey, localUrl } = getTranslationConfig();
  if (provider.startsWith("local")) return Boolean(localUrl);
  if (provider === "anthropic") return Boolean(apiKey);
  return false; // "none" or unknown provider → manual English editing only
}

const LOCALE_NAMES = { fa: "Persian (Farsi)", en: "English" };
const localeName = (code) => LOCALE_NAMES[code] || code;

/* Build a focused instruction. Kept deterministic and field-aware so names,
   technical terms and proper nouns survive, and so non-display tokens are never
   translated. */
function buildSystemPrompt({ sourceLocale, targetLocale, fieldName, context }) {
  const ctxLines = [];
  if (context?.title) ctxLines.push(`- Node title: ${context.title}`);
  if (context?.type) ctxLines.push(`- Node type: ${context.type}`);
  if (context?.category) ctxLines.push(`- Category: ${context.category}`);
  const ctxBlock = ctxLines.length ? `\nContext for accuracy (do NOT translate this context, only the user text):\n${ctxLines.join("\n")}` : "";

  return [
    `You are a professional ${localeName(sourceLocale)}→${localeName(targetLocale)} translator for a knowledge-graph UI.`,
    `Translate the user's text from ${localeName(sourceLocale)} to ${localeName(targetLocale)}.`,
    `This text is the "${fieldName || "text"}" field of a graph node.`,
    ``,
    `Rules:`,
    `- Preserve meaning and a professional, concise tone.`,
    `- Keep proper nouns, people's names, organization names, product names, and established technical terms (e.g. LLM, RAG, computer vision) intact; do not over-localize them.`,
    `- Do NOT translate code, IDs, slugs, URLs, enum keys, or numbers.`,
    `- Do NOT add explanations, notes, quotes, or markdown. Return ONLY the translated text.`,
    `- If the input is empty or has nothing to translate, return it unchanged.`,
    ctxBlock,
  ].join("\n");
}

/* ---- Anthropic (Claude) adapter ----------------------------------------
   Uses a dynamic import so a missing SDK or key degrades gracefully (the
   controller gates on isTranslationConfigured() first, but this stays defensive
   and never crashes the server at load time). */
async function translateWithAnthropic({ sourceLocale, targetLocale, fieldName, text, context }) {
  const { apiKey, model } = getTranslationConfig();
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey });

  const system = buildSystemPrompt({ sourceLocale, targetLocale, fieldName, context });
  const msg = await client.messages.create({
    model,
    max_tokens: 1024,
    system,
    messages: [{ role: "user", content: String(text) }],
  });

  const out = (msg.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  return {
    translatedText: out,
    provider: "anthropic",
    model,
    confidence: null, // Claude does not return a numeric confidence
  };
}

/* ---- Local service adapter (any "local*" provider) ----------------------
   Calls the localhost Python service (LOCAL_TRANSLATION_URL). All non-translatable
   token protection (URLs, enum keys, ids/slugs) happens inside that service.

   Failure modes are mapped so the controller can return the right status:
     - connection refused / DNS / request timeout (AbortError) → SERVICE_UNAVAILABLE
     - service replies 503 (model still loading, or load failed)   → SERVICE_UNAVAILABLE
     - any other non-2xx                                           → PROVIDER_ERROR
   In every case translateText() THROWS — saving Persian is never blocked, and the
   editor shows a warning + keeps manual English editing available. */
async function translateWithLocalService({ sourceLocale, targetLocale, fieldName, text, context }) {
  const { provider, localUrl, localModel, localTimeoutMs } = getTranslationConfig();

  let res;
  try {
    res = await fetch(localUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // context (node type/role/category/titleFa) lets the service protect person
      // names via transliteration instead of semantic mistranslation.
      body: JSON.stringify({ sourceLocale, targetLocale, fieldName, text, context }),
      signal: AbortSignal.timeout(localTimeoutMs),
    });
  } catch {
    // ECONNREFUSED / network error / AbortError (timeout)
    const err = new Error("Local translation service is unavailable or timed out.");
    err.code = "SERVICE_UNAVAILABLE";
    throw err;
  }

  if (res.status === 503) {
    const err = new Error("Local translation service is unavailable or timed out.");
    err.code = "SERVICE_UNAVAILABLE";
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Local translation failed (${res.status})`);
    err.code = "PROVIDER_ERROR";
    throw err;
  }

  const data = await res.json().catch(() => ({}));
  return {
    translatedText: data.translatedText || "",
    provider: data.provider || provider,
    model: data.model || localModel,
    confidence: null,
  };
}

/* Public entry point. Throws on provider failure; the caller maps that to a
   non-blocking warning so saving Persian content is never prevented. */
export async function translateText({ sourceLocale, targetLocale, fieldName, text, context }) {
  const { provider } = getTranslationConfig();
  if (!String(text || "").trim()) {
    return { translatedText: "", provider, model: null, confidence: null };
  }
  if (provider.startsWith("local")) {
    return translateWithLocalService({ sourceLocale, targetLocale, fieldName, text, context });
  }
  if (provider === "anthropic") {
    return translateWithAnthropic({ sourceLocale, targetLocale, fieldName, text, context });
  }
  const err = new Error(`Translation provider "${provider}" is not available`);
  err.code = "NOT_CONFIGURED";
  throw err;
}
