/* STT (Speech-to-Text) provider abstraction.

   The voice-input UI talks ONLY to this module, never to a specific engine, so
   the engine can be swapped without touching components:

     STT_PROVIDER = "browser"  → Web Speech API (SpeechRecognition), local, free.
     STT_PROVIDER = "backend"  → future server-side STT (POST audio to an API).

   The browser engine is Chromium-only and needs https/localhost + mic permission;
   support is reported via isSttSupported() so the UI can disable the mic
   gracefully instead of breaking the edit panel.

   NOTE: this is Speech-to-Text (dictation → text), NOT text-to-speech. */

export const STT_PROVIDER = "browser"; // swap to "backend" later; UI is unaffected

/* Is the active STT provider usable in this browser right now? */
export function isSttSupported() {
  if (STT_PROVIDER !== "browser") return false; // backend provider: implement later
  return (
    typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window)
  );
}

/* Create a configured browser recognizer, or null if unsupported.
   `lang` follows the active editing tab (e.g. "fa-IR" or "en-US"). */
export function createBrowserRecognizer({ lang }) {
  const Ctor =
    (typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null;
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = lang || "en-US";
  rec.interimResults = false; // phase 1: final transcript only (clean insert)
  rec.continuous = false;
  rec.maxAlternatives = 1;
  return rec;
}

/* Map editing locale ("fa" | "en") → BCP-47 STT language tag. */
export function sttLangFor(locale) {
  return locale === "fa" ? "fa-IR" : "en-US";
}
