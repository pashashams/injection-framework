/* RTL-friendly drawer for creating a relationship between two existing nodes.

   The relationship TYPE (HAS_HEAD, RELATED_TO, …) is an internal enum and is
   never translated. Only the human-facing label + description are bilingual,
   edited under فارسی / English tabs with the same STT mic + auto-translate guard
   as the node editor. */
import React, { useState, useEffect, useRef } from "react";
import { X, GitBranch, RefreshCw } from "lucide-react";
import BilingualField from "./BilingualField.jsx";
import { translateField } from "../../api/translateApi.js";

const REL_OPTIONS = ["HAS_BRANCH", "HAS_HEAD", "RELATED_TO", "DEPENDS_ON", "INFLUENCES", "CONTRIBUTES_TO"];
const DIRECTIONS = ["out", "both"];

const TEXT_FIELDS = [
  { key: "label", labelKey: "fLabel" },
  { key: "description", labelKey: "fRelDescription", multiline: true, rows: 2 },
];

export default function RelationshipForm({
  ui,
  nodeOptions,    // [{ id, title }]
  defaultSourceId,
  onSave,
  onClose,
  busy,
  error,
}) {
  const [tab, setTab] = useState("fa");
  const [form, setForm] = useState({
    sourceId: defaultSourceId || "",
    targetId: "",
    type: "RELATED_TO",
    direction: "out",
    weight: 1,
    labelFa: "", labelEn: "",
    descriptionFa: "", descriptionEn: "",
  });
  const [autoEn, setAutoEn] = useState({ label: true, description: true });
  const [translating, setTranslating] = useState({});
  const [translateWarn, setTranslateWarn] = useState(null);
  const [localError, setLocalError] = useState(null);
  const firstRef = useRef(null);

  useEffect(() => { firstRef.current?.focus(); }, []);

  const setField = (k) => (val) => setForm((f) => ({ ...f, [k]: val }));
  const setSel = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const doTranslate = async (key, { force = false } = {}) => {
    const fa = (form[`${key}Fa`] || "").trim();
    if (!fa) return;
    if (!force && !autoEn[key]) return;
    setTranslating((t) => ({ ...t, [key]: true }));
    setTranslateWarn(null);
    try {
      const res = await translateField({
        sourceLocale: "fa", targetLocale: "en", fieldName: `rel.${key}`, text: fa,
        context: { entityType: "relationship", type: form.type },
      });
      // Success only — never inject Persian into the English field on failure.
      if (res && res.translatedText) {
        setForm((f) => ({ ...f, [`${key}En`]: res.translatedText }));
        setAutoEn((a) => ({ ...a, [key]: true }));
      }
    } catch (err) {
      const down = err?.status === 503 || err?.data?.code === "SERVICE_UNAVAILABLE";
      setTranslateWarn(down ? ui.translateWarnLocalDown : ui.translateWarn);
    } finally {
      setTranslating((t) => ({ ...t, [key]: false }));
    }
  };

  const onEnChange = (key) => (val) => {
    setForm((f) => ({ ...f, [`${key}En`]: val }));
    setAutoEn((a) => ({ ...a, [key]: false }));
  };

  const submit = (e) => {
    e.preventDefault();
    setLocalError(null);
    if (!form.sourceId || !form.targetId) { setLocalError(ui.errSourceTarget); return; }
    if (form.sourceId === form.targetId) { setLocalError(ui.errSameNode); return; }
    const primary = (en, fa) => (en && en.trim() ? en.trim() : (fa || "").trim());
    onSave({
      sourceId: form.sourceId,
      targetId: form.targetId,
      type: form.type,
      direction: form.direction,
      weight: Number(form.weight) || 1,
      labelFa: form.labelFa.trim(), labelEn: form.labelEn.trim(),
      descriptionFa: form.descriptionFa.trim(), descriptionEn: form.descriptionEn.trim(),
      // mirrored legacy label (English-primary) for backward compatibility
      label: primary(form.labelEn, form.labelFa),
    });
  };

  const statusChip = (key) => {
    if (!(form[`${key}En`] || "").trim()) return null;
    const auto = autoEn[key];
    return <span className={`ifg-bi-chip ${auto ? "is-auto" : "is-manual"}`}>{auto ? ui.badgeAuto : ui.badgeManual}</span>;
  };

  return (
    <aside className="ifg-panel ifg-edit-panel is-open" aria-label={ui.addBranch}>
      <div className="ifg-panel-inner">
        <div className="ifg-panel-top">
          <span className="ifg-cat">{ui.addBranch}</span>
          <button className="ifg-close" onClick={onClose} aria-label={ui.closeLabel}>
            <X size={16} strokeWidth={1.7} />
          </button>
        </div>

        <form className="ifg-form" onSubmit={submit}>
          {/* structural endpoints + type (language-neutral) */}
          <label className="ifg-field">
            <span className="ifg-field-label">{ui.fSource} *</span>
            <select ref={firstRef} className="ifg-input" value={form.sourceId} onChange={setSel("sourceId")} required>
              <option value="">{ui.choose}</option>
              {nodeOptions.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
            </select>
          </label>

          <label className="ifg-field">
            <span className="ifg-field-label">{ui.fTarget} *</span>
            <select className="ifg-input" value={form.targetId} onChange={setSel("targetId")} required>
              <option value="">{ui.choose}</option>
              {nodeOptions.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
            </select>
          </label>

          <div className="ifg-field-row">
            <label className="ifg-field">
              <span className="ifg-field-label">{ui.fRelType}</span>
              <select className="ifg-input" value={form.type} onChange={setSel("type")}>
                {REL_OPTIONS.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label className="ifg-field">
              <span className="ifg-field-label">{ui.fDirection}</span>
              <select className="ifg-input" value={form.direction} onChange={setSel("direction")}>
                {DIRECTIONS.map((d) => <option key={d} value={d}>{d === "out" ? ui.dirOut : ui.dirBoth}</option>)}
              </select>
            </label>
          </div>

          <label className="ifg-field">
            <span className="ifg-field-label">{ui.fWeight}</span>
            <input className="ifg-input" type="number" min="0" step="1" value={form.weight} onChange={setSel("weight")} dir="ltr" />
          </label>

          {/* bilingual label + description tabs */}
          <div className="ifg-bi-tabs" role="tablist" aria-label={ui.langTabsLabel}>
            <button type="button" role="tab" aria-selected={tab === "fa"}
              className={`ifg-bi-tab ${tab === "fa" ? "is-active" : ""}`} onClick={() => setTab("fa")}>{ui.tabFa}</button>
            <button type="button" role="tab" aria-selected={tab === "en"}
              className={`ifg-bi-tab ${tab === "en" ? "is-active" : ""}`} onClick={() => setTab("en")}>{ui.tabEn}</button>
          </div>

          <div className={`ifg-bi-pane ${tab === "fa" ? "is-rtl-pane" : "is-ltr-pane"}`} dir={tab === "fa" ? "rtl" : "ltr"}>
            {TEXT_FIELDS.map((f) => (
              tab === "fa" ? (
                <BilingualField key={f.key} locale="fa" ui={ui} label={ui[f.labelKey]}
                  value={form[`${f.key}Fa`]} onChange={setField(`${f.key}Fa`)} onBlur={() => doTranslate(f.key)}
                  multiline={f.multiline} rows={f.rows} />
              ) : (
                <BilingualField key={f.key} locale="en" ui={ui} label={ui[f.labelKey]}
                  value={form[`${f.key}En`]} onChange={onEnChange(f.key)}
                  multiline={f.multiline} rows={f.rows} status={statusChip(f.key)}
                  action={{ icon: RefreshCw, title: ui.updateFromFa, onClick: () => doTranslate(f.key, { force: true }),
                    busy: !!translating[f.key], disabled: !(form[`${f.key}Fa`] || "").trim() }} />
              )
            ))}
          </div>

          {translateWarn && <div className="ifg-form-warn" role="status">{translateWarn}</div>}
          {(localError || error) && <div className="ifg-form-error" role="alert">{localError || error}</div>}

          <button className="ifg-btn ifg-btn-primary ifg-form-submit" type="submit" disabled={busy}>
            <GitBranch size={14} strokeWidth={1.7} />
            <span>{busy ? ui.saving : ui.save}</span>
          </button>
        </form>
      </div>
    </aside>
  );
}
