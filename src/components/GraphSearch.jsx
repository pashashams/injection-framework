import React, { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";

/**
 * Node search input with a live results dropdown. Stateless w.r.t. the graph:
 * the query value and the matching results are owned by the parent (via the
 * useGraphSearch hook); this component only renders them and reports intent
 * (onQuery / onSelect / onClear).
 */
export default function GraphSearch({ ui, query, onQuery, results, onSelect, onClear, catLabel }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  /* Open the dropdown whenever there is a query, close it on outside click. */
  useEffect(() => { setOpen(query.trim().length > 0); }, [query]);
  useEffect(() => {
    const onDoc = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const pick = (id) => { onSelect(id); setOpen(false); };
  const clear = () => { onClear(); setOpen(false); };

  return (
    <div className="ifg-search" ref={wrapRef}>
      <div className="ifg-search-box">
        <Search size={15} strokeWidth={1.7} className="ifg-search-ic" aria-hidden />
        <input
          className="ifg-search-input"
          type="text"
          value={query}
          placeholder={ui.searchPh}
          aria-label={ui.searchPh}
          onChange={(e) => onQuery(e.target.value)}
          onFocus={() => setOpen(query.trim().length > 0)}
          onKeyDown={(e) => {
            if (e.key === "Escape") clear();
            else if (e.key === "Enter" && results.length) pick(results[0].id);
          }}
        />
        {query && (
          <button className="ifg-search-clear" onClick={clear} aria-label={ui.searchClear}>
            <X size={14} strokeWidth={1.8} />
          </button>
        )}
      </div>

      {open && (
        <ul className="ifg-search-menu" role="listbox" aria-label={ui.searchPh}>
          {results.length === 0 ? (
            <li className="ifg-search-empty">{ui.searchNone}</li>
          ) : (
            results.map((r) => (
              <li key={r.id} role="option" aria-selected={false}>
                <button className="ifg-search-item" onClick={() => pick(r.id)}>
                  <span className="ifg-search-title">{r.title}</span>
                  <span className="ifg-search-cat">{catLabel ? catLabel(r.category) : r.category}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
