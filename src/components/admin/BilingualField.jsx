/* One editable text field for the bilingual admin editor.

   Bundles: label · input/textarea · subtle STT mic · optional right-side action
   (e.g. "Update English from Persian") · optional status chip.

   STT insertion: transcribed text REPLACES the current selection, or is inserted
   at the caret; if the field isn't focused it appends cleanly. Implemented here
   because this component owns the input ref. `onChange` receives the next string
   value (not a DOM event) to keep the parent form simple. */
import React, { useRef } from "react";
import VoiceInputButton from "./VoiceInputButton.jsx";

export default function BilingualField({
  label,
  value,
  onChange,
  onBlur,
  locale,            // "fa" | "en" — drives mic language + text direction
  multiline = false,
  rows = 2,
  placeholder,
  ui,
  micEnabled = true,
  action,            // optional { icon, title, onClick, busy, disabled }
  status,            // optional React node (chip)
}) {
  const ref = useRef(null);
  const dir = locale === "fa" ? "rtl" : "ltr";
  const v = value ?? "";

  const insert = (text) => {
    const el = ref.current;
    if (!el || typeof el.selectionStart !== "number") {
      onChange(v ? `${v} ${text}` : text);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = v.slice(0, start) + text + v.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      try {
        el.focus();
        const pos = start + text.length;
        el.setSelectionRange(pos, pos);
      } catch { /* no-op */ }
    });
  };

  const ActionIcon = action?.icon;

  return (
    <label className="ifg-field ifg-bi-field">
      <span className="ifg-field-label">
        <span className="ifg-bi-label-text">{label}</span>
        <span className="ifg-bi-tools">
          {status}
          {action && (
            <button
              type="button"
              className="ifg-bi-action"
              onClick={action.onClick}
              disabled={action.disabled || action.busy}
              title={action.title}
              aria-label={action.title}
            >
              {ActionIcon && <ActionIcon size={13} strokeWidth={1.7} className={action.busy ? "ifg-spin" : ""} />}
            </button>
          )}
          {micEnabled && (
            <VoiceInputButton locale={locale} ui={ui} fieldLabel={label} onTranscript={insert} />
          )}
        </span>
      </span>
      {multiline ? (
        <textarea
          ref={ref}
          className="ifg-input ifg-textarea"
          rows={rows}
          value={v}
          dir={dir}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
        />
      ) : (
        <input
          ref={ref}
          className="ifg-input"
          value={v}
          dir={dir}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
        />
      )}
    </label>
  );
}
