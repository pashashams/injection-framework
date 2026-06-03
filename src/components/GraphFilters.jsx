import React from "react";

/**
 * Category filter chips ("All" + one per injection category). Selecting a chip
 * is a pure highlight/fade state in the parent — it never removes nodes.
 *
 * @param items   [{ key, label }] — `key` is "all" or a category key
 * @param active  currently selected key
 * @param onChange (key) => void
 */
export default function GraphFilters({ ui, items, active, onChange }) {
  return (
    <div className="ifg-filters" role="group" aria-label={ui.filters}>
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          className={`ifg-chip ${active === it.key ? "is-active" : ""}`}
          aria-pressed={active === it.key}
          onClick={() => onChange(it.key)}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
