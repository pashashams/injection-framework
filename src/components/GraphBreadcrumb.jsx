import React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Root → … → node breadcrumb. Each crumb (except the current node) is a button
 * that re-focuses that ancestor. Separators flip direction under RTL.
 *
 * @param path     [{ id, title }] ordered from the root to the selected node
 * @param onCrumb  (id) => void
 * @param rtl      boolean — flip the chevron direction for Persian
 */
export default function GraphBreadcrumb({ path, onCrumb, rtl }) {
  if (!path || path.length === 0) return null;
  const Sep = rtl ? ChevronLeft : ChevronRight;

  return (
    <nav className="ifg-crumb" aria-label="breadcrumb">
      {path.map((c, i) => {
        const isCurrent = i === path.length - 1;
        return (
          <span className="ifg-crumb-seg" key={c.id}>
            <button
              type="button"
              className={`ifg-crumb-link ${isCurrent ? "is-current" : ""}`}
              onClick={() => !isCurrent && onCrumb(c.id)}
              disabled={isCurrent}
              aria-current={isCurrent ? "page" : undefined}
            >
              {c.title}
            </button>
            {!isCurrent && <Sep size={12} strokeWidth={2} className="ifg-crumb-sep" aria-hidden />}
          </span>
        );
      })}
    </nav>
  );
}
