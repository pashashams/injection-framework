/* =========================================================================
   graphUtils — pure, framework-agnostic helpers over the node-map graph data.

   graphData shape (single source of truth, see graph-seed-data.js):
     { [id]: { id, title, category, type, children?: string[] } }

   Every function here is READ-ONLY. They derive ancestors / descendants /
   neighbors / paths and power search + focus + filter UI state without ever
   mutating the graph itself.
   ========================================================================= */

export const ROOT_ID = "framework";

/* The five top-level injection categories used by the filter chips, in the
   order the framework presents them. (Excludes the synthetic "Framework"
   category of the root node.) */
export const CATEGORY_KEYS = [
  "Mindset Injection",
  "Science Injection",
  "Talent Injection",
  "Network Injection",
  "Investor Injection",
];

/** Build a child→parent lookup once; reused by the ancestor/path helpers. */
export function buildParentMap(graphData) {
  const parents = {};
  if (!graphData) return parents;
  Object.keys(graphData).forEach((id) => {
    (graphData[id]?.children || []).forEach((kid) => { parents[kid] = id; });
  });
  return parents;
}

/** Direct child ids (always a fresh array, empty when none). */
export function getChildren(graphData, id) {
  return graphData?.[id]?.children ? [...graphData[id].children] : [];
}

/** Ancestor ids from the immediate parent up to (and including) the root. */
export function getAncestors(graphData, id, parentMap) {
  const parents = parentMap || buildParentMap(graphData);
  const out = [];
  let cur = parents[id];
  while (cur) { out.push(cur); cur = parents[cur]; }
  return out;
}

/** Full path root → … → id (inclusive), ordered from the root. */
export function getPath(graphData, id, parentMap) {
  if (!graphData?.[id]) return [];
  return [...getAncestors(graphData, id, parentMap).reverse(), id];
}

/** Direct neighbors: parent + children (deduplicated). */
export function getNeighbors(graphData, id, parentMap) {
  const parents = parentMap || buildParentMap(graphData);
  const set = new Set(getChildren(graphData, id));
  if (parents[id]) set.add(parents[id]);
  return [...set];
}

/** All descendant ids (depth-first). */
export function getDescendants(graphData, id) {
  const out = [];
  const stack = getChildren(graphData, id);
  while (stack.length) {
    const cur = stack.pop();
    out.push(cur);
    getChildren(graphData, cur).forEach((k) => stack.push(k));
  }
  return out;
}

/* Expandable ancestors that must be opened for `id` to become visible.
   Collapsible branch nodes: "head", "investor", and "cluster" (AI hubs). */
export function getBranchToExpand(graphData, id, parentMap) {
  return getAncestors(graphData, id, parentMap).filter((a) => {
    const t = graphData?.[a]?.type;
    return t === "head" || t === "investor" || t === "cluster";
  });
}

/**
 * Title-substring search. `getTitle(id)` resolves the *localized* title so
 * results match what the user actually sees on screen. Matches earlier in the
 * title (and shorter titles) rank first. Returns at most `limit` results.
 */
export function searchNodes(graphData, query, getTitle, limit = 8) {
  const q = (query || "").trim().toLowerCase();
  if (!graphData || !q) return [];
  const matches = [];
  for (const id of Object.keys(graphData)) {
    const title = getTitle(id) || "";
    const idx = title.toLowerCase().indexOf(q);
    if (idx !== -1) {
      matches.push({ id, title, category: graphData[id]?.category, type: graphData[id]?.type, idx });
    }
  }
  matches.sort((a, b) => a.idx - b.idx || a.title.length - b.title.length);
  return matches.slice(0, limit).map(({ idx, ...rest }) => rest);
}
