/* Subtle per-field STT (Speech-to-Text) mic button for the admin editor.

   - Lives inside ONE field; calls onTranscript(text) with the recognized speech.
   - `locale` ("fa" | "en") follows the active editing tab → fa-IR / en-US.
   - Click toggles record/stop; while listening it shows a clear active state and
     which field is listening (via the label passed in `fieldLabel`).
   - If the browser has no STT support, renders a disabled mic with a tooltip and
     never blocks typing.
   - Microphone-permission denial shows a clear error state + title. */
import React from "react";
import { Mic, MicOff, Loader2, Check, AlertCircle, Square } from "lucide-react";
import { useVoiceInput } from "../../hooks/useVoiceInput.js";
import { sttLangFor } from "../../lib/speechProvider.js";

export default function VoiceInputButton({ locale, onTranscript, fieldLabel, ui, disabled }) {
  const t = ui || {};
  const { supported, state, start, stop, listening, transcribing } = useVoiceInput({
    lang: sttLangFor(locale),
    onResult: (text) => { if (text) onTranscript?.(text); },
  });

  if (!supported) {
    return (
      <button
        type="button"
        className="ifg-mic is-unsupported"
        disabled
        tabIndex={-1}
        title={t.sttUnsupported || "Voice input is not supported in this browser"}
        aria-label={t.sttUnsupported || "Voice input unavailable"}
      >
        <MicOff size={14} strokeWidth={1.7} />
      </button>
    );
  }

  const active = listening || transcribing;
  const onClick = () => { if (active) stop(); else start(); };

  let Icon = Mic;
  if (transcribing) Icon = Loader2;
  else if (listening) Icon = Square;
  else if (state === "success") Icon = Check;
  else if (state === "denied" || state === "error") Icon = AlertCircle;

  const title =
    state === "denied" ? (t.micDenied || "Microphone access denied")
    : listening ? `${t.micStop || "Stop"}${fieldLabel ? ` — ${fieldLabel}` : ""}`
    : transcribing ? (t.micTranscribing || "Transcribing…")
    : (t.micDictate || "Voice input");

  return (
    <button
      type="button"
      className={`ifg-mic state-${state} ${active ? "is-active" : ""}`}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={title}
      aria-label={title}
    >
      <Icon size={14} strokeWidth={1.7} className={transcribing ? "ifg-spin" : ""} />
    </button>
  );
}
