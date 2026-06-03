import React from "react";
import { X } from "lucide-react";

/**
 * Active search-filter tokens. Each pinned node (added by selecting a search
 * result) shows as a removable chip; clicking the label re-focuses that node,
 * the ✕ removes it, and "clear all" empties the filter. Pure UI — the parent
 * owns the pinned list and the graph emphasis derived from it.
 *
 * @param items    [{ id, title }] in the order they were added
 * @param onRemove (id) => void
 * @param onClear  () => void
 * @param onFocus  (id) => void   — optional: focus a single pinned node
 */
export default function PinnedFilters({ ui, items, onRemove, onClear, onFocus }) {
  if (!items.length) return null;
  return (
    <div className="ifg-pinned" role="group" aria-label={ui.activeFilters}>
      <span className="ifg-pinned-h">{ui.activeFilters}</span>
      {items.map((it) => (
        <span className="ifg-pinned-chip" key={it.id}>
          <button
            type="button"
            className="ifg-pinned-label"
            onClick={() => onFocus && onFocus(it.id)}
            title={it.title}
          >
            {it.title}
          </button>
          <button
            type="button"
            className="ifg-pinned-x"
            onClick={() => onRemove(it.id)}
            aria-label={`${ui.removeFilter}: ${it.title}`}
          >
            <X size={12} strokeWidth={2} />
          </button>
        </span>
      ))}
      <button type="button" className="ifg-pinned-clear" onClick={onClear}>
        {ui.clearFilters}
      </button>
    </div>
  );
}
