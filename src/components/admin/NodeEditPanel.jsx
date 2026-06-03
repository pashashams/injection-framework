/* RTL-friendly side drawer for adding or editing a node + its popover content.

   BILINGUAL: text content is edited under two tabs — فارسی (fa) and English (en).
   Each text field has a subtle STT (Speech-to-Text) mic whose language follows
   the active tab. Persian is the authoring language; on blur of a Persian field
   its English counterpart is auto-translated ONLY when the English field is still
   empty / auto-generated. If English was edited manually it is never overwritten
   — an explicit "Update English from Persian" (↻) action is shown instead.
   Translation failures are non-blocking warnings; saving Persian always works.

   Structural fields (category, type, parent, metadata) are language-neutral and
   shown once, below the tabs. Tags/sources are bilingual but not auto-translated
   (source URLs must not be translated; titles/notes are edited by hand). */
import React, { useState, useEffect } from "react";
import { X, Save, RefreshCw } from "lucide-react";
import BilingualField from "./BilingualField.jsx";
import { translateField } from "../../api/translateApi.js";

const TYPE_OPTIONS = ["child", "head", "cluster", "investor", "center"];
const REL_OPTIONS = ["HAS_BRANCH", "HAS_HEAD", "RELATED_TO", "DEPENDS_ON", "INFLUENCES", "CONTRIBUTES_TO"];

/* Text fields that support bilingual editing + auto-translate (fa→en). */
const TEXT_FIELDS = [
  { key: "title", labelKey: "fTitle", required: true },
  { key: "subtitle", labelKey: "fSubtitle" },
  { key: "description", labelKey: "fDescription", multiline: true, rows: 2 },
  { key: "content", labelKey: "fContent", multiline: true, rows: 4 },
  { key: "whyItMatters", labelKey: "fWhy", multiline: true, rows: 2 },
];
/* Bilingual list fields (comma-separated) — manual, never auto-translated. */
const LIST_FIELDS = [
  { key: "tags", labelKey: "fTags" },
  { key: "sources", labelKey: "fSources" },
];

const toCsv = (arr) => (Array.isArray(arr) ? arr.join(", ") : "");
const fromCsv = (str) => (str || "").split(",").map((s) => s.trim()).filter(Boolean);

export default function NodeEditPanel({
  ui,
  mode,           // 'add' | 'edit'
  node,           // raw graph node (bilingual fields), edit mode
  nodeOptions,    // [{ id, title }] for parent select
  defaultParentId,
  onSave,
  onClose,
  busy,
  error,
}) {
  const isEdit = mode === "edit";
  const [tab, setTab] = useState("fa");

  const [form, setForm] = useState(() => ({
    titleFa: node?.titleFa || "", titleEn: node?.titleEn || node?.title || "",
    subtitleFa: node?.subtitleFa || "", subtitleEn: node?.subtitleEn || node?.subtitle || "",
    descriptionFa: node?.descriptionFa || "", descriptionEn: node?.descriptionEn || node?.description || "",
    contentFa: node?.contentFa || "", contentEn: node?.contentEn || node?.content || "",
    whyItMattersFa: node?.whyItMattersFa || "", whyItMattersEn: node?.whyItMattersEn || node?.whyItMatters || "",
    tagsFa: toCsv(node?.tagsFa), tagsEn: toCsv(node?.tagsEn?.length ? node?.tagsEn : node?.tags),
    sourcesFa: toCsv(node?.sourcesFa), sourcesEn: toCsv(node?.sourcesEn?.length ? node?.sourcesEn : node?.sources),
    category: node?.category || "",
    type: node?.type || "child",
    metadata: node?.metadata && Object.keys(node.metadata).length ? JSON.stringify(node.metadata, null, 2) : "",
    parentId: defaultParentId || "",
    relType: "HAS_BRANCH",
  }));

  /* Per-field flag: is the English value still safe to auto-overwrite? True only
     while it is empty or was filled by our own auto-translate this session. Set
     false the moment the Admin types in the English field. Non-empty English
     loaded from Neo4j (migrated/seeded/previously-saved) starts protected. */
  const [autoEn, setAutoEn] = useState(() => {
    const init = {};
    for (const f of TEXT_FIELDS) init[f.key] = !(node?.[`${f.key}En`] || (f.key === "title" ? node?.title : ""));
    return init;
  });

  const [translating, setTranslating] = useState({});
  const [translateWarn, setTranslateWarn] = useState(null);
  const [localError, setLocalError] = useState(null);

  useEffect(() => { setTab("fa"); }, [node?.id]);

  const setField = (k) => (val) => setForm((f) => ({ ...f, [k]: val }));
  const setSel = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const label = (key) => ui[key];

  /* Translate one field fa→en. Skips when fa empty. Without `force`, respects the
     manual-edit guard (only fills when English is empty / auto). */
  const doTranslate = async (key, { force = false } = {}) => {
    const fa = (form[`${key}Fa`] || "").trim();
    if (!fa) return;
    if (!force && !autoEn[key]) return;
    setTranslating((t) => ({ ...t, [key]: true }));
    setTranslateWarn(null);
    try {
      const res = await translateField({
        sourceLocale: "fa",
        targetLocale: "en",
        fieldName: key,
        text: fa,
        entityId: node?.id,
        context: {
          id: node?.id, entityType: "node",
          title: form.titleEn || form.titleFa, titleFa: form.titleFa,
          type: form.type, role: node?.role, category: form.category,
        },
      });
      // Only write English on success. On failure we never touch the English
      // field (no Persian fallback is ever injected into the English tab).
      if (res && res.translatedText) {
        setForm((f) => ({ ...f, [`${key}En`]: res.translatedText }));
        setAutoEn((a) => ({ ...a, [key]: true })); // synced from fa → stays auto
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
    setAutoEn((a) => ({ ...a, [key]: false })); // manual edit → protect from overwrite
  };

  const submit = (e) => {
    e.preventDefault();
    setLocalError(null);
    if (!form.titleFa.trim() && !form.titleEn.trim()) {
      setLocalError(ui.errTitleRequired);
      return;
    }
    let metadata;
    if (form.metadata.trim()) {
      try { metadata = JSON.parse(form.metadata); }
      catch { setLocalError(ui.errBadMetadata); return; }
    }

    const tagsFa = fromCsv(form.tagsFa), tagsEn = fromCsv(form.tagsEn);
    const sourcesFa = fromCsv(form.sourcesFa), sourcesEn = fromCsv(form.sourcesEn);

    // Legacy single fields stay mirrored (English-primary) for backward-compat
    // consumers (node selects, search). Title must be non-empty for the backend.
    const primary = (en, fa) => (en && en.trim() ? en.trim() : (fa || "").trim());

    const manualEn = TEXT_FIELDS.some((f) => autoEn[f.key] === false);
    const manuallyEditedLocales = [];
    if (TEXT_FIELDS.some((f) => (form[`${f.key}Fa`] || "").trim())) manuallyEditedLocales.push("fa");
    if (manualEn) manuallyEditedLocales.push("en");

    const payload = {
      // bilingual
      titleFa: form.titleFa.trim(), titleEn: form.titleEn.trim(),
      subtitleFa: form.subtitleFa.trim(), subtitleEn: form.subtitleEn.trim(),
      descriptionFa: form.descriptionFa, descriptionEn: form.descriptionEn,
      contentFa: form.contentFa, contentEn: form.contentEn,
      whyItMattersFa: form.whyItMattersFa, whyItMattersEn: form.whyItMattersEn,
      tagsFa, tagsEn, sourcesFa, sourcesEn,
      // mirrored legacy
      title: primary(form.titleEn, form.titleFa),
      subtitle: primary(form.subtitleEn, form.subtitleFa),
      description: primary(form.descriptionEn, form.descriptionFa),
      content: primary(form.contentEn, form.contentFa),
      whyItMatters: primary(form.whyItMattersEn, form.whyItMattersFa),
      tags: tagsEn.length ? tagsEn : tagsFa,
      sources: sourcesEn.length ? sourcesEn : sourcesFa,
      // structural
      category: form.category.trim(),
      type: form.type,
      // bookkeeping
      manuallyEditedLocales,
      translationStatus: manualEn ? "manual" : (node?.translationStatus || "edited"),
      translationUpdatedAt: new Date().toISOString(),
      translatedFrom: "fa",
    };
    if (metadata !== undefined) payload.metadata = metadata;

    if (!isEdit && form.parentId) {
      payload.parentId = form.parentId;
      payload.relType = form.relType;
    }
    onSave(payload);
  };

  const statusChip = (key) => {
    const hasFa = (form[`${key}Fa`] || "").trim();
    const hasEn = (form[`${key}En`] || "").trim();
    if (!hasEn) return null;
    const auto = autoEn[key];
    return (
      <span className={`ifg-bi-chip ${auto ? "is-auto" : "is-manual"}`}>
        {auto ? ui.badgeAuto : ui.badgeManual}
      </span>
    );
  };

  return (
    <aside className="ifg-panel ifg-edit-panel is-open" aria-label={isEdit ? ui.editNode : ui.addNode}>
      <div className="ifg-panel-inner">
        <div className="ifg-panel-top">
          <span className="ifg-cat">{isEdit ? ui.editNode : ui.addNode}</span>
          <button className="ifg-close" onClick={onClose} aria-label={ui.closeLabel}>
            <X size={16} strokeWidth={1.7} />
          </button>
        </div>

        {/* language tabs */}
        <div className="ifg-bi-tabs" role="tablist" aria-label={ui.langTabsLabel}>
          <button type="button" role="tab" aria-selected={tab === "fa"}
            className={`ifg-bi-tab ${tab === "fa" ? "is-active" : ""}`} onClick={() => setTab("fa")}>
            {ui.tabFa}
          </button>
          <button type="button" role="tab" aria-selected={tab === "en"}
            className={`ifg-bi-tab ${tab === "en" ? "is-active" : ""}`} onClick={() => setTab("en")}>
            {ui.tabEn}
          </button>
        </div>

        <form className="ifg-form" onSubmit={submit}>
          {/* ---- bilingual text fields (active tab) ---- */}
          <div className={`ifg-bi-pane ${tab === "fa" ? "is-rtl-pane" : "is-ltr-pane"}`} dir={tab === "fa" ? "rtl" : "ltr"}>
            {tab === "fa" ? (
              <>
                {TEXT_FIELDS.map((f) => (
                  <BilingualField
                    key={f.key}
                    locale="fa"
                    ui={ui}
                    label={`${label(f.labelKey)}${f.required ? " *" : ""}`}
                    value={form[`${f.key}Fa`]}
                    onChange={setField(`${f.key}Fa`)}
                    onBlur={() => doTranslate(f.key)}
                    multiline={f.multiline}
                    rows={f.rows}
                  />
                ))}
                {LIST_FIELDS.map((f) => (
                  <BilingualField
                    key={f.key}
                    locale="fa"
                    ui={ui}
                    label={label(f.labelKey)}
                    value={form[`${f.key}Fa`]}
                    onChange={setField(`${f.key}Fa`)}
                    placeholder={ui.csvHint}
                  />
                ))}
              </>
            ) : (
              <>
                {TEXT_FIELDS.map((f) => (
                  <BilingualField
                    key={f.key}
                    locale="en"
                    ui={ui}
                    label={`${label(f.labelKey)}${f.required ? " *" : ""}`}
                    value={form[`${f.key}En`]}
                    onChange={onEnChange(f.key)}
                    multiline={f.multiline}
                    rows={f.rows}
                    status={statusChip(f.key)}
                    action={{
                      icon: RefreshCw,
                      title: ui.updateFromFa,
                      onClick: () => doTranslate(f.key, { force: true }),
                      busy: !!translating[f.key],
                      disabled: !(form[`${f.key}Fa`] || "").trim(),
                    }}
                  />
                ))}
                {LIST_FIELDS.map((f) => (
                  <BilingualField
                    key={f.key}
                    locale="en"
                    ui={ui}
                    label={label(f.labelKey)}
                    value={form[`${f.key}En`]}
                    onChange={setField(`${f.key}En`)}
                    placeholder={ui.csvHint}
                  />
                ))}
              </>
            )}
          </div>

          {translateWarn && <div className="ifg-form-warn" role="status">{translateWarn}</div>}

          {/* ---- structural / language-neutral fields ---- */}
          <div className="ifg-bi-shared">
            <div className="ifg-field-row">
              <label className="ifg-field">
                <span className="ifg-field-label">{ui.fCategory}</span>
                <input className="ifg-input" value={form.category} onChange={setSel("category")} />
              </label>
              <label className="ifg-field">
                <span className="ifg-field-label">{ui.fType}</span>
                <select className="ifg-input" value={form.type} onChange={setSel("type")}>
                  {TYPE_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </div>

            <label className="ifg-field">
              <span className="ifg-field-label">{ui.fMetadata}</span>
              <textarea className="ifg-input ifg-textarea ifg-mono" rows={3} value={form.metadata}
                onChange={setSel("metadata")} dir="ltr" placeholder='{ "key": "value" }' />
            </label>

            {!isEdit && (
              <div className="ifg-field-row">
                <label className="ifg-field">
                  <span className="ifg-field-label">{ui.fParent}</span>
                  <select className="ifg-input" value={form.parentId} onChange={setSel("parentId")}>
                    <option value="">{ui.noParent}</option>
                    {nodeOptions.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
                  </select>
                </label>
                <label className="ifg-field">
                  <span className="ifg-field-label">{ui.fRelType}</span>
                  <select className="ifg-input" value={form.relType} onChange={setSel("relType")} disabled={!form.parentId}>
                    {REL_OPTIONS.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              </div>
            )}
          </div>

          {(localError || error) && <div className="ifg-form-error" role="alert">{localError || error}</div>}

          <button className="ifg-btn ifg-btn-primary ifg-form-submit" type="submit" disabled={busy}>
            <Save size={14} strokeWidth={1.7} />
            <span>{busy ? ui.saving : ui.save}</span>
          </button>
        </form>
      </div>
    </aside>
  );
}
