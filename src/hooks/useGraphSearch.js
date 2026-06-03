import { useState, useMemo, useCallback } from "react";
import { searchNodes } from "../graphUtils.js";

/**
 * Search-as-you-type over node titles. Pure UI state — it derives matches from
 * the graph data but never mutates it.
 *
 * @param graphData  the node map
 * @param getTitle   stable (id) => localized title resolver, so results match
 *                   the language currently shown on screen
 */
export function useGraphSearch(graphData, getTitle) {
  const [query, setQuery] = useState("");

  const results = useMemo(
    () => searchNodes(graphData, query, getTitle),
    [graphData, query, getTitle]
  );

  const clear = useCallback(() => setQuery(""), []);

  return { query, setQuery, results, clear };
}
