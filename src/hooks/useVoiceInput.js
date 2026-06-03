/* useVoiceInput — STT (Speech-to-Text) hook wrapping the speech provider.

   Exposes a small state machine the mic button renders:
     idle | listening | transcribing | success | error | denied | unsupported

   - start(): begin a recording session (one utterance).
   - stop():  end recording and let the final transcript arrive.
   - cancel(): abort with no result.
   onResult(text) is called once with the final transcript. Microphone-permission
   denial surfaces as the "denied" state so the UI can show a clear message.
   Never throws into the component; if STT is unsupported the hook reports
   "unsupported" and typing/editing is completely unaffected. */
import { useCallback, useEffect, useRef, useState } from "react";
import { isSttSupported, createBrowserRecognizer, STT_PROVIDER } from "../lib/speechProvider.js";

export function useVoiceInput({ lang, onResult, onError } = {}) {
  const supported = isSttSupported();
  const [state, setState] = useState(supported ? "idle" : "unsupported");
  const [error, setError] = useState(null);
  const recRef = useRef(null);
  const langRef = useRef(lang);
  const onResultRef = useRef(onResult);
  const onErrorRef = useRef(onError);

  useEffect(() => { langRef.current = lang; }, [lang]);
  useEffect(() => { onResultRef.current = onResult; }, [onResult]);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);

  const stop = useCallback(() => {
    try { recRef.current?.stop(); } catch { /* no-op */ }
  }, []);

  const cancel = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    try { rec?.abort?.(); } catch { /* no-op */ }
    setState(supported ? "idle" : "unsupported");
  }, [supported]);

  const start = useCallback(() => {
    if (!supported || STT_PROVIDER !== "browser") { setState("unsupported"); return; }
    const rec = createBrowserRecognizer({ lang: langRef.current });
    if (!rec) { setState("unsupported"); return; }
    recRef.current = rec;
    setError(null);

    rec.onstart = () => setState("listening");
    rec.onresult = (e) => {
      const txt = Array.from(e.results)
        .map((r) => r[0]?.transcript || "")
        .join(" ")
        .trim();
      setState("transcribing");
      if (txt) onResultRef.current?.(txt);
      setState("success");
      setTimeout(() => setState((s) => (s === "success" ? "idle" : s)), 900);
    };
    rec.onerror = (e) => {
      const code = e?.error || "error";
      if (code === "not-allowed" || code === "service-not-allowed") setState("denied");
      else if (code === "no-speech" || code === "aborted") setState("idle");
      else setState("error");
      setError(code);
      onErrorRef.current?.(code);
    };
    rec.onend = () => setState((s) => (s === "listening" ? "idle" : s));

    try { rec.start(); }
    catch (err) { setState("error"); setError(err?.message || "start failed"); }
  }, [supported]);

  // Abort any in-flight recognition on unmount.
  useEffect(() => () => { try { recRef.current?.abort?.(); } catch { /* no-op */ } }, []);

  return {
    supported,
    state,
    error,
    start,
    stop,
    cancel,
    listening: state === "listening",
    transcribing: state === "transcribing",
  };
}
