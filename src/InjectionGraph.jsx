import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import {
  Compass, Brain, FlaskConical, Users, Share2, Landmark,
  RotateCcw, Maximize2, Minimize2, X, ChevronRight, Quote, Languages,
  Check, ChevronDown, Sun, Moon, Boxes, Network,
  LogIn, LogOut, Pencil, PenSquare, Plus, Minus,
} from "lucide-react";
import { getGraph } from "./api/graphApi.js";
import * as adminApi from "./api/adminApi.js";
import { DATA, HEAD_IDS, HEAD_ANGLES } from "./graph-seed-data.js";
/* Persian overlay — now used ONLY as an offline fallback (when the API fails and
   graphData is null). When Neo4j returns data it is the single source of truth
   and these constants are NOT consulted. Kept until migration is fully verified. */
import { DATA_FA, CATEGORY_FA } from "./graph-fa-data.js";
import {
  buildParentMap, getAncestors, getChildren, getNeighbors, getPath,
  getBranchToExpand, CATEGORY_KEYS,
} from "./graphUtils.js";
import { useGraphFocus } from "./hooks/useGraphFocus.js";
import { useGraphSearch } from "./hooks/useGraphSearch.js";
import { useAuth } from "./auth/AuthContext.jsx";
import GraphSearch from "./components/GraphSearch.jsx";
import GraphFilters from "./components/GraphFilters.jsx";
import GraphBreadcrumb from "./components/GraphBreadcrumb.jsx";
import PinnedFilters from "./components/PinnedFilters.jsx";
import LoginModal from "./auth/LoginModal.jsx";
import AdminToolbar from "./components/admin/AdminToolbar.jsx";
import NodeEditPanel from "./components/admin/NodeEditPanel.jsx";
import RelationshipForm from "./components/admin/RelationshipForm.jsx";

/* =========================================================================
   INJECTION FRAMEWORK GRAPH — "Strategic Intelligence Cartography"
   Self-contained prototype. Custom SVG graph engine + CSS motion.
   ========================================================================= */

const ICONS = { framework: Compass, mindset: Brain, science: FlaskConical, talent: Users, network: Share2, investor: Landmark, "ai-root": Network };
/* Fallback icon by node type when no per-id icon is defined (AI cluster hubs). */
const TYPE_ICONS = { cluster: Boxes };

/* Layout constants (canvas coordinate space) */
const CW = 1820, CH = 1220, CX = CW / 2, CY = CH / 2;
/* Viewport space (px) reserved at the top for the search/filter toolbar so the
   graph's top head nodes never collide with it. */
const TOOLBAR_INSET = 132;
/* Pointer travel (px) past which a background press is a PAN, not a click — so
   dragging the canvas never collapses/deselects a branch. */
const DRAG_THRESHOLD = 5;
const R_HEAD = 300, R_CHILD = 250, R_INV = 165;
const HEAD_ARC = 152, INV_ARC = 118;
/* Lift the whole radial layout up within the canvas, so the lower branches
   (Network → Investor and its children) get more vertical room before the
   bottom edge / detail panel. */
const GRAPH_UP = 90;
/* A child that is itself a sub-branch (has children of its own) is pushed this
   much further out than its leaf siblings, so it visibly sits on a deeper ring
   and reads as a distinct lower layer (e.g. Investor under Network). */
const R_BRANCH_GAP = 85;
const toRad = (d) => (d * Math.PI) / 180;

/* -------------------------------------------------------------------------
   LAYOUT — radial fan, recomputed from expansion state.

   One generic recursive engine positions every level the same way: an expanded
   node fans its children along an arc centered on the direction pointing away
   from its own parent (so the tree radiates outward). There is NO special case
   for any particular branch — sub-branches like "investor" inherit the exact
   same math as a real descendant, so they move/expand/collapse/focus with their
   parent automatically.

   Per-depth ring geometry (radius + arc):
     depth 1  head → children          (R_CHILD, HEAD_ARC)
     depth 2+ sub-branch → grandchildren (R_INV,   INV_ARC)
   A child that is itself a branch sits R_BRANCH_GAP further out than its leaf
   siblings, so deeper layers are visually unmistakable.
   ------------------------------------------------------------------------- */
const RINGS = [
  { radius: R_CHILD, arc: HEAD_ARC }, // depth 1
  { radius: R_INV, arc: INV_ARC },    // depth 2 and deeper
];
/* Minimum center-to-center spacing (px) between adjacent siblings — the
   collision-aware fan step. Sized to clear each node's FULL footprint: the
   marker/chip PLUS its label (clamped to ≤2 lines, including long Persian / mixed
   labels), so adding a child to a branch never drops a node or its label on top of
   a neighbour. The fan first widens its arc (up to MAX_FAN_ARC) to honour this
   spacing; once the arc is maxed, the ring radius grows instead.

   Deterministic & stable: a branch only widens/grows when it is dense enough to
   actually need the room — sparser branches stay at exactly their current
   positions, so adding a node never makes the whole map jump or rearrange. */
const SIBLING_MIN_SPACING = 118;
/* Max fan width (deg) by depth. Depth 1 (head children) keeps the framework's
   wide fan; deeper sub-branches (AI clusters/people, investor children) stay
   tight so a sub-tree can't sweep sideways into a neighbouring head's branch —
   instead its ring radius grows within its own angular wedge. */
const MAX_FAN_ARC_D1 = 160;
const MAX_FAN_ARC_DEEP = 120;

/* Progressive disclosure: when an expanded parent has more than this many
   children, only the first N are shown and the rest collapse into a synthetic
   "+N more" pill (one normal child slot). People/leaf clusters use a tighter cap.
   Tune freely — these are pure display caps; nothing is removed from the data. */
const MAX_VISIBLE_CHILDREN_PER_PARENT = 6;
const MAX_VISIBLE_PEOPLE_PER_PARENT = 5;
const MORE_BADGE_SUFFIX = "::more"; // synthetic, frontend-only id (never persisted)
/* Subtree corridors: how much a child ring may grow to keep a thin corridor's
   nodes spaced, and the angular margin kept clear at each corridor's edges. */
const CORRIDOR_MAX_GROWTH = 2.5; // child ring radius ≤ parentρ + ring.radius×this
                                 // (caps how far a deep/narrow corridor pushes out)
const CORRIDOR_MARGIN = 3;       // deg kept clear inside each child corridor

/* =========================================================================
   BRANCH LANES (hard angular sectors around the root)

   Each major head owns an angular SECTOR around the center. A head's whole
   subtree (its children, their children, … e.g. Network → Investor → …) must
   stay inside that head's sector, so a node added under Mindset can never drift
   into Science's territory. Sectors are derived deterministically from the fixed
   head angles: each head owns from the midpoint with its previous neighbour to
   the midpoint with its next neighbour, minus a margin so children never sit on a
   boundary. Per-side half-widths handle uneven gaps between heads.
   ========================================================================= */
const BRANCH_SECTOR_MARGIN = 8; // deg kept clear on each side of a sector boundary
const normDeg = (d) => ((d + 180) % 360 + 360) % 360 - 180; // → (-180, 180]

function getMajorBranchSectors(marginDeg) {
  const arr = HEAD_IDS
    .map((h) => ({ id: h, ang: ((HEAD_ANGLES[h] % 360) + 360) % 360 }))
    .sort((a, b) => a.ang - b.ang);
  const n = arr.length;
  const out = {};
  for (let i = 0; i < n; i += 1) {
    const cur = arr[i], prev = arr[(i - 1 + n) % n], next = arr[(i + 1) % n];
    const gapBack = (cur.ang - prev.ang + 360) % 360;
    const gapFwd = (next.ang - cur.ang + 360) % 360;
    out[cur.id] = {
      center: cur.ang,
      halfBack: Math.max(4, gapBack / 2 - marginDeg),
      halfFwd: Math.max(4, gapFwd / 2 - marginDeg),
    };
  }
  return out;
}
const BRANCH_SECTORS = getMajorBranchSectors(BRANCH_SECTOR_MARGIN);

/* The head a node belongs to (climb the hierarchy until the child of the root). */
function homeHeadOf(pos, id) {
  let cur = id;
  while (cur && pos[cur] && pos[cur].parent && pos[cur].parent !== "framework") {
    cur = pos[cur].parent;
  }
  return cur; // head id (or the node itself if it IS a head)
}

/* Rotate a point around the center into its branch sector (radius preserved).
   This is the hard lane constraint used by both the first layout pass and the
   collision safety-net. */
function clampPointToSector(x, y, cx, cy, sector) {
  if (!sector) return { x, y };
  const r = Math.hypot(x - cx, y - cy);
  if (r < 0.001) return { x, y };
  const a = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
  let diff = normDeg(a - sector.center);
  if (diff < -sector.halfBack) diff = -sector.halfBack;
  else if (diff > sector.halfFwd) diff = sector.halfFwd;
  const na = ((sector.center + diff) * Math.PI) / 180;
  return { x: cx + r * Math.cos(na), y: cy + r * Math.sin(na) };
}

function computeLayout(expanded, graphData) {
  const src = graphData || DATA;
  const pos = {};
  const OY = CY - GRAPH_UP; // radial origin, lifted up within the canvas
  pos.framework = { x: CX, y: OY, parent: null };

  // Heads sit at fixed angles around the (lifted) center, the framework root.
  // Each head's corridor is its full branch sector.
  HEAD_IDS.forEach((h) => {
    const a = toRad(HEAD_ANGLES[h]);
    const sec = BRANCH_SECTORS[h];
    pos[h] = {
      x: CX + R_HEAD * Math.cos(a), y: OY + R_HEAD * Math.sin(a), parent: "framework",
      cLo: sec ? sec.center - sec.halfBack : HEAD_ANGLES[h] - 45,
      cHi: sec ? sec.center + sec.halfFwd : HEAD_ANGLES[h] + 45,
    };
  });

  // ---- SUBTREE CORRIDORS ----------------------------------------------------
  // Each expanded parent hands every visible child its OWN angular corridor (a
  // slice of the parent's corridor), and the child's whole subtree is laid out
  // INSIDE that slice. Slices are sized by "demand" (visible-subtree weight), so
  // an expanded sub-branch (e.g. Iranian AI Network) gets a wide corridor while a
  // leaf or collapsed sibling (e.g. Investor's leaves) gets a thin one — and they
  // never overlap. Because sibling subtrees occupy disjoint wedges, hierarchy
  // edges from DIFFERENT parents can't cut across each other.
  const demandMemo = {};
  const demand = (id) => {
    if (id in demandMemo) return demandMemo[id];
    const kids = src[id]?.children || [];
    let d;
    if (!expanded.has(id) || !kids.length) d = 1;            // collapsed/leaf → 1 slot
    else d = kids.reduce((s, k) => s + demand(k), 0);        // expanded → its subtree
    demandMemo[id] = d;
    return d;
  };

  // Place id's children across [loDeg, hiDeg] and recurse into each child's slice.
  const placeSubtree = (id, depth, loDeg, hiDeg) => {
    if (!expanded.has(id)) return;
    const kids = src[id]?.children || [];
    if (!kids.length) return;
    const me = pos[id];
    const rhoP = Math.hypot(me.x - CX, me.y - OY) || 1;
    const ring = RINGS[Math.min(depth - 1, RINGS.length - 1)];
    const corridorDeg = hiDeg - loDeg;
    const total = kids.reduce((s, k) => s + demand(k), 0) || 1;

    // shared child ring radius; grow (bounded) so even the THINNEST slice keeps
    // siblings ≥ SIBLING_MIN_SPACING apart instead of stacking
    let rhoBase = rhoP + ring.radius;
    const minSlotRad = (Math.min(...kids.map((k) => demand(k))) / total) * corridorDeg * (Math.PI / 180);
    if (minSlotRad > 1e-4 && minSlotRad * rhoBase < SIBLING_MIN_SPACING) {
      rhoBase = Math.min(SIBLING_MIN_SPACING / minSlotRad, rhoP + ring.radius * CORRIDOR_MAX_GROWTH);
    }

    let cursor = loDeg;
    for (const kid of kids) {
      const w = (demand(kid) / total) * corridorDeg;
      const subLo = cursor, subHi = cursor + w;
      cursor = subHi;
      const ang = (subLo + subHi) / 2; // child sits at the center of its corridor
      const isBranch = (src[kid]?.children?.length || 0) > 0;
      const rho = rhoBase + (isBranch ? R_BRANCH_GAP : 0);
      const a = toRad(ang);
      // store the child's own corridor so the collision pass keeps it in-slice
      pos[kid] = { x: CX + rho * Math.cos(a), y: OY + rho * Math.sin(a), parent: id, cLo: subLo, cHi: subHi };
      const m = Math.min(CORRIDOR_MARGIN, w * 0.18); // keep sub-fans off the slice edge
      placeSubtree(kid, depth + 1, subLo + m, subHi - m);
    }
  };

  HEAD_IDS.forEach((h) => {
    const sec = BRANCH_SECTORS[h];
    if (sec) placeSubtree(h, 1, sec.center - sec.halfBack, sec.center + sec.halfFwd);
  });

  resolveGlobalCollisions(pos, src);   // 2nd pass: fix cross-branch overlaps
  return pos;
}

/* =========================================================================
   GLOBAL COLLISION PASS — branch-aware, topology-preserving, deterministic.

   The radial engine spaces SIBLINGS, but nodes/labels from DIFFERENT branches can
   still overlap (e.g. "Life." vs "Experimental Design"). This second pass nudges
   overlapping nodes apart WITHOUT letting a node drift into another branch's
   territory — so a node added under Science still reads as Science:

     - every node gets a footprint = marker/chip circle ∪ (estimated) label box;
     - pairs are processed in a fixed order (deepest/leaf first, then id) — no
       randomness, so the same data+state always yields the same layout;
     - the separation is biased ALONG each node's own parent→child spoke (radial),
       and the sideways (tangential) component is heavily damped — a crowded node
       moves OUTWARD on its own branch (forming a second ring) instead of sliding
       toward a neighbour. This naturally implements "grow radius / extra ring";
     - movement is split by a type "movability" weight — root pinned, heads barely
       move, clusters/branches move some, leaves move most;
     - each node is clamped to a bounded displacement AND to a small angular
       deviation from its original position around the center, so it can never
       rotate out of its home-branch sector (neighbouring heads are ~84° apart).
   Footprints use the language-neutral base title length, so geometry is identical
   in RTL and LTR. The camera (useGraphFocus) frames the result in the safe area.
   ========================================================================= */
const COLLISION_GAP = 12;        // min clear space between two footprints (px)
const COLLISION_MAX_DISP = 72;   // max a node may drift from its radial position
const COLLISION_ITERS = 6;       // bounded relaxation passes
const COLLISION_TANG_DAMP = 0.3; // keep ≤30% of any sideways push (stay on-spoke)
const LABEL_CHAR_W = 6.6, LABEL_LINE_H = 15, LABEL_VPAD = 6;

/* Estimated label box {w,h} for a title, wrapping to 2 lines past maxW. */
function estimateLabel(title, maxW) {
  const textW = String(title || "").length * LABEL_CHAR_W;
  const w = Math.min(maxW, Math.max(22, textW));
  const lines = textW > maxW ? 2 : 1;
  return { w, h: lines * LABEL_LINE_H + LABEL_VPAD };
}

/* Half-width / half-height of a node's full visual footprint (marker ∪ label). */
function nodeFootprint(d) {
  const type = d?.type;
  if (type === "child") { // leaf chip: the label IS the node
    const { w, h } = estimateLabel(d.title, 144 - 26); // chip text area
    return { hw: (w + 26) / 2, hh: (h + 12) / 2 };      // + chip padding
  }
  const markerD = type === "center" ? 104 : type === "head" ? 78
    : type === "investor" ? 54 : type === "cluster" ? 58 : 44;
  const maxW = type === "center" ? 150 : type === "cluster" ? 140 : 130;
  const { w, h } = estimateLabel(d?.title, maxW);
  return { hw: Math.max(markerD, w) / 2, hh: (markerD + 9 + h) / 2 };
}

/* How freely a node may be moved: root pinned, heads near-pinned, leaves free. */
function nodeMovability(type) {
  if (type === "center") return 0;
  if (type === "head") return 0.15;
  if (type === "investor" || type === "cluster") return 0.5;
  return 1;
}

function nodeDepth(pos, id) {
  let d = 0, cur = pos[id]?.parent;
  while (cur) { d += 1; cur = pos[cur]?.parent; }
  return d;
}

/* In-place: separate overlapping visible nodes while keeping each one inside its
   home-branch territory. Deterministic and bounded. */
function resolveGlobalCollisions(pos, src) {
  const ids = Object.keys(pos);
  if (ids.length < 2) return pos;

  const cx = CX, cy = CY - GRAPH_UP; // radial center (matches computeLayout's OY)
  const fp = {}, mov = {}, depth = {}, orig = {}, dir = {}, home = {};
  for (const id of ids) {
    const d = src[id] || {};
    fp[id] = nodeFootprint(d);
    mov[id] = nodeMovability(d.type);
    depth[id] = nodeDepth(pos, id);
    orig[id] = { x: pos[id].x, y: pos[id].y };
    // clamp target = the node's own subtree corridor (falls back to head lane)
    if (pos[id].cLo != null && pos[id].cHi != null) {
      const c0 = pos[id].cLo, c1 = pos[id].cHi, mid = (c0 + c1) / 2;
      home[id] = { center: mid, halfBack: mid - c0, halfFwd: c1 - mid };
    } else {
      home[id] = BRANCH_SECTORS[homeHeadOf(pos, id)];
    }
    // unit spoke direction parent→node (the branch's outward direction here)
    const par = pos[id].parent && pos[pos[id].parent];
    if (par) {
      const vx = pos[id].x - par.x, vy = pos[id].y - par.y;
      const len = Math.hypot(vx, vy) || 1;
      dir[id] = { x: vx / len, y: vy / len };
    } else {
      dir[id] = null; // root
    }
  }
  // deterministic order: deepest (leaf) first, then by id
  const order = [...ids].sort((a, b) => depth[b] - depth[a] || (a < b ? -1 : 1));

  // Apply a move to a node, but bias it ALONG its parent spoke (radial) and damp
  // the sideways (tangential) part — so it stays on its own branch line.
  const applyMove = (id, mx, my) => {
    const u = dir[id];
    const p = pos[id];
    if (u) {
      const radial = mx * u.x + my * u.y;          // component along the spoke
      const tx = mx - radial * u.x, ty = my - radial * u.y; // tangential remainder
      p.x += radial * u.x + tx * COLLISION_TANG_DAMP;
      p.y += radial * u.y + ty * COLLISION_TANG_DAMP;
    } else {
      p.x += mx; p.y += my;
    }
  };

  // Clamp a node back inside (a) a bounded distance from its radial position and
  // (b) its HARD branch sector around the center → never leaves its branch lane.
  const clampNode = (id) => {
    const o = orig[id], p = pos[id];
    let dx = p.x - o.x, dy = p.y - o.y;
    const dist = Math.hypot(dx, dy);
    if (dist > COLLISION_MAX_DISP) {
      const k = COLLISION_MAX_DISP / dist;
      p.x = o.x + dx * k; p.y = o.y + dy * k;
    }
    if (home[id]) {
      const c = clampPointToSector(p.x, p.y, cx, cy, home[id]);
      p.x = c.x; p.y = c.y;
    }
  };

  for (let iter = 0; iter < COLLISION_ITERS; iter += 1) {
    let moved = false;
    for (let i = 0; i < order.length; i += 1) {
      for (let j = i + 1; j < order.length; j += 1) {
        const A = order[i], B = order[j];
        const wsum = mov[A] + mov[B];
        if (wsum === 0) continue; // both pinned (e.g. two heads) — never collide
        const pa = pos[A], pb = pos[B], a = fp[A], b = fp[B];
        const dx = pb.x - pa.x, dy = pb.y - pa.y;
        const ox = a.hw + b.hw + COLLISION_GAP - Math.abs(dx);
        const oy = a.hh + b.hh + COLLISION_GAP - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue; // no overlap on at least one axis
        moved = true;
        const sa = mov[A] / wsum, sb = mov[B] / wsum;
        let mvx = 0, mvy = 0;
        if (ox < oy) mvx = (dx < 0 ? -1 : 1) * ox;   // least-penetration axis = X
        else mvy = (dy < 0 ? -1 : 1) * oy;           // least-penetration axis = Y
        applyMove(A, -mvx * sa, -mvy * sa);
        applyMove(B, mvx * sb, mvy * sb);
        clampNode(A); clampNode(B);
      }
    }
    // keep every node inside its branch sector after each relaxation pass
    for (const id of order) clampNode(id);
    if (!moved) break;
  }

  if (import.meta.env?.DEV) {
    // A node that hit the displacement cap wanted to move further to clear an
    // overlap but was held inside its branch territory — the branch likely needs
    // more radius/arc/rings rather than letting the node escape.
    const capped = order.filter(
      (id) => Math.hypot(pos[id].x - orig[id].x, pos[id].y - orig[id].y) > COLLISION_MAX_DISP - 0.5
    );
    if (capped.length) {
      // eslint-disable-next-line no-console
      console.warn(`[graph] ${capped.length} node(s) held at max in-branch displacement:`, capped.slice(0, 12));
    }
  }
  return pos;
}

/* Dev-only: report any visible footprint overlaps left after the collision pass,
   so regressions (like "Life." vs "Experimental Design") are easy to catch. */
function validateNoVisibleCollisions(pos, src) {
  const ids = Object.keys(pos);
  const fp = {};
  ids.forEach((id) => { fp[id] = nodeFootprint(src[id] || {}); });
  const hits = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const A = ids[i], B = ids[j], a = fp[A], b = fp[B];
      const ox = a.hw + b.hw - Math.abs(pos[B].x - pos[A].x);
      const oy = a.hh + b.hh - Math.abs(pos[B].y - pos[A].y);
      if (ox > 0 && oy > 0) hits.push({ a: A, b: B, overlap: Math.round(Math.min(ox, oy)) });
    }
  }
  if (hits.length) {
    // eslint-disable-next-line no-console
    console.warn(`[graph] ${hits.length} residual node/label collision(s):`, hits.slice(0, 12));
  }
}

/* Dev-only: verify every node sits inside its home branch lane — catches any
   descendant of one head that strayed toward a neighbouring head's sector. */
function validateBranchOwnership(pos) {
  const cx = CX, cy = CY - GRAPH_UP;
  const escaped = [];
  for (const id of Object.keys(pos)) {
    if (id === "framework") continue;
    const sector = BRANCH_SECTORS[homeHeadOf(pos, id)];
    if (!sector) continue;
    const a = (Math.atan2(pos[id].y - cy, pos[id].x - cx) * 180) / Math.PI;
    const diff = normDeg(a - sector.center);
    if (diff < -sector.halfBack - 0.5 || diff > sector.halfFwd + 0.5) {
      escaped.push({ id, home: homeHeadOf(pos, id), angle: Math.round(a), allowed: [Math.round(sector.center - sector.halfBack), Math.round(sector.center + sector.halfFwd)] });
    }
  }
  if (escaped.length) {
    // eslint-disable-next-line no-console
    console.warn(`[graph] ${escaped.length} node(s) outside their branch lane:`, escaped.slice(0, 12));
  }
}

/* ---- edge routing (obstacle-aware, deterministic, layout-preserving) -------
   Edges are TRIMMED to start/end at the node boundaries (not center-to-center)
   and CURVED around unrelated node/label footprints. We keep the original
   outward "bow" look, but if the curve would cross an unrelated obstacle we add a
   deterministic perpendicular offset to the control point (trying a fixed list of
   offsets) until it clears — no randomness, so the same graph yields the same
   paths. Edges render behind nodes (SVG order), so nodes/labels stay readable. */
const EDGE_OBSTACLE_PAD = 4;
const EDGE_OFFSETS = [0, 16, -16, 34, -34, 58, -58, 90, -90, 130, -130];

function nodeMarkerRadius(type) {
  switch (type) {
    case "center": return 54;
    case "head": return 41;
    case "investor": return 29;
    case "cluster": return 31;
    case "child": return 16;
    case "more": return 14;
    default: return 22;
  }
}

function quadAt(ax, ay, bx, by, cx2, cy2, t) {
  const u = 1 - t;
  return { x: u * u * ax + 2 * u * t * bx + t * t * cx2, y: u * u * ay + 2 * u * t * by + t * t * cy2 };
}

/* Does the quadratic p0→ctrl→c0 pass through any obstacle (excluding its own
   endpoints)? Sampled along the curve interior. */
function quadClear(p0, ctrl, c0, obstacles, srcId, tgtId) {
  for (let i = 1; i <= 7; i += 1) {
    const t = i / 8;
    const q = quadAt(p0.x, p0.y, ctrl.x, ctrl.y, c0.x, c0.y, t);
    for (const o of obstacles) {
      if (o.id === srcId || o.id === tgtId) continue;
      if (Math.abs(q.x - o.x) <= o.hw + EDGE_OBSTACLE_PAD && Math.abs(q.y - o.y) <= o.hh + EDGE_OBSTACLE_PAD) {
        return false;
      }
    }
  }
  return true;
}

/* Build a trimmed, obstacle-avoiding path. Returns { d, clear }. */
function routeEdge(p, c, rP, rC, obstacles, srcId, tgtId) {
  const dx = c.x - p.x, dy = c.y - p.y;
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L;
  const p0 = { x: p.x + ux * rP, y: p.y + uy * rP }; // start at parent boundary
  const c0 = { x: c.x - ux * rC, y: c.y - uy * rC }; // end at child boundary
  const mx = (p0.x + c0.x) / 2, my = (p0.y + c0.y) / 2;
  const dirx = mx - CX, diry = my - (CY - GRAPH_UP);
  const dl = Math.hypot(dirx, diry) || 1;
  const bow = Math.hypot(c0.x - p0.x, c0.y - p0.y) * 0.16;
  const bx = mx + (dirx / dl) * bow, by = my + (diry / dl) * bow; // base outward bow
  const perpx = -uy, perpy = ux;
  let chosen = { x: bx, y: by };
  let clear = false;
  for (const off of EDGE_OFFSETS) {
    const ctrl = { x: bx + perpx * off, y: by + perpy * off };
    if (quadClear(p0, ctrl, c0, obstacles, srcId, tgtId)) { chosen = ctrl; clear = true; break; }
  }
  const d = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${chosen.x.toFixed(1)} ${chosen.y.toFixed(1)} ${c0.x.toFixed(1)} ${c0.y.toFixed(1)}`;
  return { d, clear };
}

/* Dev-only: report hierarchy edges whose final route still crosses an unrelated
   node/label (i.e. no offset could clear it). */
function validateEdgeIntersections(pos, src, obstacles) {
  const hits = [];
  for (const id of Object.keys(pos)) {
    if (id === "framework") continue;
    const c = pos[id], p = pos[c.parent];
    if (!p) continue;
    const childType = src[id] ? src[id].type : "more";
    const parentType = src[c.parent]?.type;
    const { pts } = routeHierarchyEdge(p, c, nodeMarkerRadius(parentType), nodeMarkerRadius(childType));
    // sample the fan path interior against unrelated obstacles
    let bad = false;
    for (let k = 2; k < pts.length - 1 && !bad; k += 1) {
      for (const o of obstacles) {
        if (o.id === id || o.id === c.parent) continue;
        if (Math.abs(pts[k].x - o.x) <= o.hw + EDGE_OBSTACLE_PAD && Math.abs(pts[k].y - o.y) <= o.hh + EDGE_OBSTACLE_PAD) { bad = true; break; }
      }
    }
    if (bad) hits.push({ from: c.parent, to: id });
  }
  if (hits.length) {
    // eslint-disable-next-line no-console
    console.warn(`[graph] ${hits.length} hierarchy edge(s) cross a node/label:`, hits.slice(0, 12));
  }
}

/* ---- non-crossing hierarchy fan -------------------------------------------
   Every child edge of a parent passes through ONE shared junction on the
   parent's outward spoke, then curves to the child. Edges that share a single
   start point, with controls ordered by child angle, cannot cross each other —
   so a parent's children always leave as a clean ordered fan (a short shared
   trunk, then branches). Deterministic; node positions are untouched. */
const EDGE_TRUNK = 22;
function routeHierarchyEdge(p, c, rP, rC) {
  const cx = CX, cy = CY - GRAPH_UP;
  const pvx = p.x - cx, pvy = p.y - cy;
  const pl = Math.hypot(pvx, pvy);
  // parent at the center (framework → head): plain trimmed bow, heads never cross
  if (pl < 1) {
    const dx = c.x - p.x, dy = c.y - p.y, L = Math.hypot(dx, dy) || 1;
    const ux = dx / L, uy = dy / L;
    const p0 = { x: p.x + ux * rP, y: p.y + uy * rP };
    const c0 = { x: c.x - ux * rC, y: c.y - uy * rC };
    const mx = (p0.x + c0.x) / 2, my = (p0.y + c0.y) / 2;
    const ovx = mx - cx, ovy = my - cy, ol = Math.hypot(ovx, ovy) || 1;
    const bow = L * 0.14;
    const ctrl = { x: mx + (ovx / ol) * bow, y: my + (ovy / ol) * bow };
    const pts = [];
    for (let i = 0; i <= 8; i += 1) pts.push(quadAt(p0.x, p0.y, ctrl.x, ctrl.y, c0.x, c0.y, i / 8));
    return { d: `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${c0.x.toFixed(1)} ${c0.y.toFixed(1)}`, pts };
  }
  const sx = pvx / pl, sy = pvy / pl;                 // outward spoke (shared by siblings)
  const p0 = { x: p.x + sx * rP, y: p.y + sy * rP };
  const J = { x: p.x + sx * (rP + EDGE_TRUNK), y: p.y + sy * (rP + EDGE_TRUNK) }; // shared junction
  const dxc = c.x - J.x, dyc = c.y - J.y, Lc = Math.hypot(dxc, dyc) || 1;
  const c0 = { x: c.x - (dxc / Lc) * rC, y: c.y - (dyc / Lc) * rC };
  const mx = (J.x + c0.x) / 2, my = (J.y + c0.y) / 2;
  const ovx = mx - cx, ovy = my - cy, ol = Math.hypot(ovx, ovy) || 1;
  const bow = Lc * 0.12;                              // small outward bow keeps order
  const ctrl = { x: mx + (ovx / ol) * bow, y: my + (ovy / ol) * bow };
  const pts = [p0];
  for (let i = 0; i <= 8; i += 1) pts.push(quadAt(J.x, J.y, ctrl.x, ctrl.y, c0.x, c0.y, i / 8));
  return { d: `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} L ${J.x.toFixed(1)} ${J.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${c0.x.toFixed(1)} ${c0.y.toFixed(1)}`, pts };
}

function segmentsCross(a, b, c, d) {
  const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  const d1 = o(c.x, c.y, d.x, d.y, a.x, a.y), d2 = o(c.x, c.y, d.x, d.y, b.x, b.y);
  const d3 = o(a.x, a.y, b.x, b.y, c.x, c.y), d4 = o(a.x, a.y, b.x, b.y, d.x, d.y);
  return d1 !== d2 && d3 !== d4;
}
function polylinesCross(A, B, skip) {
  for (let i = skip; i < A.length - 1; i += 1) {
    for (let j = skip; j < B.length - 1; j += 1) {
      if (segmentsCross(A[i], A[i + 1], B[j], B[j + 1])) return true;
    }
  }
  return false;
}

/* Dev-only: warn about ANY two visible hierarchy edges that cross — across
   different parents and neighbouring subtrees, not just same-parent siblings.
   Edges that meet at a shared node (siblings at the junction, or a parent→child→
   grandchild chain) are not crossings and are ignored. */
function validateAllVisibleEdgeCrossings(pos, src) {
  const edges = [];
  for (const id of Object.keys(pos)) {
    const par = pos[id]?.parent;
    if (!par || id === "framework") continue;
    const childType = src[id] ? src[id].type : "more";
    const parentType = src[par]?.type;
    const { pts } = routeHierarchyEdge(pos[par], pos[id], nodeMarkerRadius(parentType), nodeMarkerRadius(childType));
    edges.push({ src: par, tgt: id, pts });
  }
  const hits = [];
  for (let i = 0; i < edges.length; i += 1) {
    for (let j = i + 1; j < edges.length; j += 1) {
      const A = edges[i], B = edges[j];
      const shareSrc = A.src === B.src;
      const shareNode = shareSrc || A.src === B.tgt || A.tgt === B.src || A.tgt === B.tgt;
      if (shareNode && !shareSrc) continue;     // adjacent edges meet at a node, not a crossing
      const skip = shareSrc ? 2 : 0;            // siblings share the trunk near the junction
      if (polylinesCross(A.pts, B.pts, skip)) hits.push({ a: `${A.src}->${A.tgt}`, b: `${B.src}->${B.tgt}` });
    }
  }
  if (hits.length) {
    // eslint-disable-next-line no-console
    console.warn(`[graph] ${hits.length} hierarchy edge crossing(s) (cross-parent included):`, hits.slice(0, 16));
  }
}

const isInvestorBranch = (id, graphData) => {
  const src = graphData || DATA;
  return id === "investor" || src[id]?.category === "Investor Injection";
};

/* -------------------------------------------------------------------------
   I18N — interface strings (en / fa)
   ------------------------------------------------------------------------- */
const UI = {
  en: {
    dir: "ltr",
    overline: "How capability is injected into an organization · Map",
    title: "Injection Framework",
    sub: "How capability is injected into an organization · MAP // v1.0",
    reset: "Reset", expandAll: "Expand all", collapseAll: "Collapse all",
    legend: "LEGEND", legHead: "Head node", legSub: "Sub-node", legActive: "Active path", legInv: "Investor branch",
    examples: "Example use cases", why: "Why it matters",
    typeCenter: "Framework root", typeHead: "Primary injection head", typeInvestor: "Investor sub-branch", typeChild: "Sub-node",
    expanded: "expanded", collapsed: "collapsed",
    switchTo: "فارسی", closeLabel: "Close detail panel",
    ffOverline: "FINAL STATE", ffTitle: "Complete the Injection Map",
    ffSubtitle: "Your map is complete. Submit your organization or project context to finalize the framework.",
    ffName: "Full name", ffNamePh: "Jane Doe",
    ffOrg: "Organization / project", ffOrgPh: "Company or project name",
    ffEmail: "Email", ffEmailPh: "name@example.com",
    ffMessage: "Strategic need", ffMessagePh: "Describe what you want to inject…",
    ffSubmit: "Submit Framework", ffBack: "Back to Graph", ffReset: "Reset Graph",
    ffSuccessTitle: "Framework submitted",
    ffSuccessText: "Your context has been captured. You can return to the map or reset it.",
    closeForm: "Close form",
    themeLight: "Light", themeDark: "Dark", themeToggle: "Toggle theme",
    loading: "Loading the injection map…",
    errorTitle: "Couldn't load the graph",
    retry: "Retry",
    searchPh: "Search nodes…", searchClear: "Clear search", searchNone: "No matching nodes",
    filters: "Filter by category", filterAll: "All",
    activeFilters: "Filters", clearFilters: "Clear all", removeFilter: "Remove filter",
    overview: "Back to overview",
    breadcrumb: "Path", connected: "Connected nodes", subNodes: "Sub-nodes", noData: "—",
    profileAffiliation: "Affiliation", profileStatus: "Status", profileExpertise: "Expertise",
    statusInside: "Inside Iran", statusBridge: "Outside Iran / international bridge",
    typePerson: "Person", typeCompany: "Company", typeCluster: "Cluster",
    /* ---- admin / auth ---- */
    signIn: "Sign in", signOut: "Sign out", signingIn: "Signing in…",
    email: "Email", password: "Password",
    loginInvalid: "Invalid email or password", loginFailed: "Sign in failed",
    editMode: "Edit mode", editModeOn: "EDIT MODE", exitEdit: "Exit edit",
    adminToolbar: "Admin tools",
    addNode: "Add node", addBranch: "Add branch", editSelected: "Edit selected",
    deleteSelected: "Delete selected", refresh: "Refresh", refreshHint: "Reload graph from database",
    auditLog: "Audit log", selectNodeFirst: "Select a node first",
    editNode: "Edit node", edit: "Edit",
    fTitle: "Title", fSubtitle: "Subtitle", fCategory: "Category", fType: "Type",
    fDescription: "Short description", fContent: "Full popover content", fWhy: "Why it matters",
    fTags: "Tags", fSources: "Sources / notes", fMetadata: "Metadata (JSON)",
    fParent: "Parent node", fRelType: "Relationship", noParent: "— none (orphan) —",
    fSource: "Source node", fTarget: "Target node", fLabel: "Label",
    fRelDescription: "Relationship description",
    fDirection: "Direction", fWeight: "Weight", dirOut: "Source → Target", dirBoth: "Bidirectional",
    choose: "Choose…", csvHint: "comma, separated, values",
    save: "Save", saving: "Saving…",
    errTitleRequired: "Title is required", errBadMetadata: "Metadata must be valid JSON",
    errSourceTarget: "Pick a source and a target node", errSameNode: "Source and target must differ",
    confirmDelete: "Delete this node? It will be hidden from all users (soft delete).",
    confirmDeleteRels: "This node has {n} relationship(s). Delete the node and its links?",
    saveError: "Could not save. Please try again.",
    // bilingual editing
    tabFa: "فارسی", tabEn: "English", langTabsLabel: "Editing language",
    updateFromFa: "Update English from Persian", translateWarn: "Auto-translation unavailable — you can edit English manually.",
    translateWarnLocalDown: "Local translation model is not running. English can be edited manually.",
    badgeAuto: "auto", badgeManual: "edited",
    // voice input (Speech-to-Text)
    micDictate: "Voice input", micStop: "Stop recording", micTranscribing: "Transcribing…",
    micDenied: "Microphone access denied", sttUnsupported: "Voice input is not supported in this browser",
    morePill: "+{n} more", moreTitle: "Show all in this branch",
    zoomLabel: "Zoom controls", zoomIn: "Zoom in", zoomOut: "Zoom out", fitAll: "Fit all",
  },
  fa: {
    dir: "rtl",
    overline: "چگونه قابلیت به سازمان تزریق می‌شود · نقشه",
    title: "چارچوب تزریق",
    sub: "چگونه قابلیت به سازمان تزریق می‌شود · نقشه // نسخهٔ ۱.۰",
    reset: "بازنشانی", expandAll: "گسترش همه", collapseAll: "بستن همه",
    legend: "راهنما", legHead: "گرهٔ اصلی", legSub: "زیرگره", legActive: "مسیر فعال", legInv: "شاخهٔ سرمایه‌گذار",
    examples: "نمونه کاربردها", why: "چرا اهمیت دارد",
    typeCenter: "ریشهٔ چارچوب", typeHead: "سرِ تزریق اصلی", typeInvestor: "زیرشاخهٔ سرمایه‌گذار", typeChild: "زیرگره",
    expanded: "گسترده", collapsed: "بسته",
    switchTo: "English", closeLabel: "بستن پنل جزئیات",
    ffOverline: "حالت نهایی", ffTitle: "تکمیل نقشهٔ تزریق",
    ffSubtitle: "نقشهٔ شما کامل شد. اکنون زمینهٔ سازمان یا پروژهٔ خود را ثبت کنید تا چارچوب نهایی شود.",
    ffName: "نام کامل", ffNamePh: "نام و نام خانوادگی",
    ffOrg: "سازمان / پروژه", ffOrgPh: "نام سازمان یا پروژه",
    ffEmail: "ایمیل", ffEmailPh: "name@example.com",
    ffMessage: "نیاز راهبردی", ffMessagePh: "آنچه می‌خواهید تزریق کنید را شرح دهید…",
    ffSubmit: "ثبت چارچوب", ffBack: "بازگشت به گراف", ffReset: "بازنشانی گراف",
    ffSuccessTitle: "چارچوب ثبت شد",
    ffSuccessText: "زمینهٔ شما دریافت شد. می‌توانید به نقشه بازگردید یا آن را بازنشانی کنید.",
    closeForm: "بستن فرم",
    themeLight: "روشن", themeDark: "تیره", themeToggle: "تغییر تم",
    loading: "در حال بارگذاری نقشهٔ تزریق…",
    errorTitle: "بارگذاری گراف ممکن نشد",
    retry: "تلاش دوباره",
    searchPh: "جستجوی گره‌ها…", searchClear: "پاک‌کردن جستجو", searchNone: "گرهی یافت نشد",
    filters: "فیلتر بر اساس دسته", filterAll: "همه",
    activeFilters: "فیلترها", clearFilters: "پاک‌کردن همه", removeFilter: "حذف فیلتر",
    overview: "بازگشت به نمای کلی",
    breadcrumb: "مسیر", connected: "گره‌های متصل", subNodes: "زیرگره‌ها", noData: "—",
    profileAffiliation: "وابستگی", profileStatus: "وضعیت", profileExpertise: "حوزه‌های تخصص",
    statusInside: "داخل ایران", statusBridge: "خارج از ایران / پل بین‌المللی",
    typePerson: "فرد", typeCompany: "شرکت", typeCluster: "هسته",
    /* ---- admin / auth ---- */
    signIn: "ورود", signOut: "خروج", signingIn: "در حال ورود…",
    email: "ایمیل", password: "گذرواژه",
    loginInvalid: "ایمیل یا گذرواژه نادرست است", loginFailed: "ورود ناموفق بود",
    editMode: "حالت ویرایش", editModeOn: "حالت ویرایش", exitEdit: "خروج از ویرایش",
    adminToolbar: "ابزارهای مدیریت",
    addNode: "افزودن گره", addBranch: "افزودن شاخه", editSelected: "ویرایش انتخاب‌شده",
    deleteSelected: "حذف انتخاب‌شده", refresh: "بازخوانی", refreshHint: "بارگذاری مجدد گراف از پایگاه‌داده",
    auditLog: "گزارش تغییرات", selectNodeFirst: "ابتدا یک گره انتخاب کنید",
    editNode: "ویرایش گره", edit: "ویرایش",
    fTitle: "عنوان", fSubtitle: "زیرعنوان", fCategory: "دسته", fType: "نوع",
    fDescription: "توضیح کوتاه", fContent: "محتوای کامل پاپ‌اوور", fWhy: "چرا اهمیت دارد",
    fTags: "برچسب‌ها", fSources: "منابع / یادداشت‌ها", fMetadata: "متادیتا (JSON)",
    fParent: "گره والد", fRelType: "نوع رابطه", noParent: "— بدون والد —",
    fSource: "گره مبدأ", fTarget: "گره مقصد", fLabel: "برچسب رابطه",
    fRelDescription: "توضیح رابطه",
    fDirection: "جهت", fWeight: "وزن", dirOut: "مبدأ ← مقصد", dirBoth: "دوطرفه",
    choose: "انتخاب کنید…", csvHint: "با کاما جدا کنید",
    save: "ذخیره", saving: "در حال ذخیره…",
    errTitleRequired: "عنوان الزامی است", errBadMetadata: "متادیتا باید JSON معتبر باشد",
    errSourceTarget: "گره مبدأ و مقصد را انتخاب کنید", errSameNode: "مبدأ و مقصد باید متفاوت باشند",
    confirmDelete: "این گره حذف شود؟ برای همهٔ کاربران پنهان می‌شود (حذف نرم).",
    confirmDeleteRels: "این گره {n} رابطه دارد. گره و روابط آن حذف شوند؟",
    saveError: "ذخیره ممکن نشد. دوباره تلاش کنید.",
    // ویرایش دوزبانه
    tabFa: "فارسی", tabEn: "English", langTabsLabel: "زبان ویرایش",
    updateFromFa: "به‌روزرسانی انگلیسی از فارسی", translateWarn: "ترجمهٔ خودکار در دسترس نیست — می‌توانید انگلیسی را دستی ویرایش کنید.",
    translateWarnLocalDown: "مدل ترجمهٔ محلی در حال اجرا نیست. انگلیسی را می‌توانید دستی ویرایش کنید.",
    badgeAuto: "خودکار", badgeManual: "ویرایش‌شده",
    // ورودی صوتی (گفتار به متن)
    micDictate: "ورودی صوتی", micStop: "توقف ضبط", micTranscribing: "در حال تبدیل…",
    micDenied: "دسترسی به میکروفون رد شد", sttUnsupported: "ورودی صوتی در این مرورگر پشتیبانی نمی‌شود",
    morePill: "+{n} مورد دیگر", moreTitle: "نمایش همه در این شاخه",
    zoomLabel: "کنترل بزرگ‌نمایی", zoomIn: "بزرگ‌نمایی", zoomOut: "کوچک‌نمایی", fitAll: "نمایش کامل",
  },
};

/* Available languages for the dropdown menu (extend with new keys in UI). */
const LANGS = [
  { code: "en", label: "English", short: "EN" },
  { code: "fa", label: "فارسی", short: "FA" },
];

/* Persist the chosen language across visits (no-ops safely in sandboxes). */
const LANG_KEY = "ifg-lang";
function readStoredLang() {
  try {
    const v = window.localStorage.getItem(LANG_KEY);
    if (v && UI[v]) return v;
  } catch (e) { /* storage unavailable (private mode / sandbox) */ }
  return "en";
}
function writeStoredLang(code) {
  try { window.localStorage.setItem(LANG_KEY, code); } catch (e) { /* ignore */ }
}

/* Persist the chosen theme ("dark" | "light") across visits. */
const THEME_KEY = "ifg-theme";
function readStoredTheme() {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark") return v;
  } catch (e) { /* storage unavailable */ }
  return "light"; // institutional light surface is the primary, premium look
}
function writeStoredTheme(t) {
  try { window.localStorage.setItem(THEME_KEY, t); } catch (e) { /* ignore */ }
}

/* ---- localized display resolver ----------------------------------------
   Neo4j is the SOURCE OF TRUTH. When graphData is present (API succeeded) we
   read each display string from the node's bilingual (*Fa / *En) fields for the
   active language, falling back across locales and finally to the legacy single
   field so nothing renders blank. The static DATA / DATA_FA / CATEGORY_FA
   constants are consulted ONLY as an offline fallback when the API failed and
   graphData is null — never to override persisted Neo4j data. */
function pickStr(node, lang, faKey, enKey, legacyKey) {
  const fa = node[faKey] || "";
  const en = node[enKey] || "";
  const legacy = legacyKey ? (node[legacyKey] || "") : "";
  return lang === "fa" ? (fa || en || legacy) : (en || fa || legacy);
}
function pickArr(node, lang, faKey, enKey, legacyKey) {
  const fa = Array.isArray(node[faKey]) ? node[faKey] : [];
  const en = Array.isArray(node[enKey]) ? node[enKey] : [];
  const legacy = legacyKey && Array.isArray(node[legacyKey]) ? node[legacyKey] : [];
  return lang === "fa" ? (fa.length ? fa : (en.length ? en : legacy))
                       : (en.length ? en : (fa.length ? fa : legacy));
}

/* Return a node with display fields resolved for the active language. */
function loc(id, lang, graphData) {
  // Offline fallback ONLY (API failed -> no graphData): static English DATA with
  // the Persian DATA_FA overlay, preserving the previous offline behavior.
  if (!graphData) {
    const base = DATA[id];
    if (!base) return base;
    if (lang === "en") return base;
    const fa = DATA_FA[id] || {};
    return {
      ...base,
      title: fa.title || base.title,
      description: fa.description || base.description,
      whyItMatters: fa.whyItMatters || base.whyItMatters,
      examples: fa.examples || base.examples,
      category: CATEGORY_FA[base.category] || base.category,
    };
  }

  // Neo4j path: read bilingual fields off the persisted node.
  const base = graphData[id];
  if (!base) return base;
  return {
    ...base,
    title: pickStr(base, lang, "titleFa", "titleEn", "title"),
    subtitle: pickStr(base, lang, "subtitleFa", "subtitleEn", "subtitle"),
    description: pickStr(base, lang, "descriptionFa", "descriptionEn", "description"),
    whyItMatters: pickStr(base, lang, "whyItMattersFa", "whyItMattersEn", "whyItMatters"),
    content: pickStr(base, lang, "contentFa", "contentEn", "content"),
    examples: pickArr(base, lang, "examplesFa", "examplesEn", "examples"),
    tags: pickArr(base, lang, "tagsFa", "tagsEn", "tags"),
    sources: pickArr(base, lang, "sourcesFa", "sourcesEn", "sources"),
    // category stays an enum-like key; localized for display via CATEGORY_FA.
    category: lang === "fa" ? (CATEGORY_FA[base.category] || base.category) : base.category,
  };
}

/* =========================================================================
   COMPONENT
   ========================================================================= */
export default function InjectionGraph() {
  const [expanded, setExpanded] = useState(() => new Set());
  // Dense parents the user has explicitly fully revealed (clicked their "+N more"
  // pill, or focused/searched into them). Per-parent — never global.
  const [revealed, setRevealed] = useState(() => new Set());
  const [selected, setSelected] = useState(null);
  const [hovered, setHovered] = useState(null);
  const [allOpen, setAllOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [lang, setLang] = useState(() => readStoredLang());
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const ui = UI[lang];

  /* ---- auth + admin editing state ---- */
  const auth = useAuth();
  const [showLogin, setShowLogin] = useState(false);
  const [editMode, setEditMode] = useState(false);
  // editPanel: { mode: 'add' | 'edit', nodeId?: string } | null
  const [editPanel, setEditPanel] = useState(null);
  const [showRelForm, setShowRelForm] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState(null);
  // If the user signs out while editing, drop all admin UI immediately.
  useEffect(() => {
    if (!auth.canEdit) { setEditMode(false); setEditPanel(null); setShowRelForm(false); }
  }, [auth.canEdit]);

  const [theme, setTheme] = useState(() => readStoredTheme());
  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === "dark" ? "light" : "dark";
      writeStoredTheme(next);
      return next;
    });
  }, []);

  const chooseLang = useCallback((code) => {
    setLang(code);
    writeStoredLang(code);
    setLangMenuOpen(false);
  }, []);

  /* ---- graph data from backend (with static DATA as offline fallback) ---- */
  const [graphData, setGraphData] = useState(null);
  const [links, setLinks] = useState([]);
  const [graphLoading, setGraphLoading] = useState(true);
  const [graphError, setGraphError] = useState(null);

  const loadGraph = useCallback(async () => {
    try {
      setGraphLoading(true);
      setGraphError(null);
      const result = await getGraph();
      setGraphData(result.data);
      setLinks(Array.isArray(result.links) ? result.links : []);
    } catch (error) {
      setGraphError(error.message || "Failed to load graph");
    } finally {
      setGraphLoading(false);
    }
  }, []);

  useEffect(() => { loadGraph(); }, [loadGraph]);

  const stageRef = useRef(null);
  /* camera (pan/zoom) — overview fit + focus-on-node, see useGraphFocus.
     The 4th arg reserves top space (desktop) so the graph never slides under
     the search/filter toolbar. */
  const { view, setView, fit, focusRegion, zoomAt, zoomByCenter, panBy } = useGraphFocus(stageRef, CW, CH, TOOLBAR_INSET);
  /* enable the smooth transform transition only AFTER the first fit, so the
     initial layout snaps into place instead of sliding in from the origin */
  const [camAnim, setCamAnim] = useState(false);
  /* manual camera interaction (drag-pan + wheel-zoom). While interacting we turn
     OFF the transform transition so it tracks the cursor 1:1; buttons/fit/focus
     still animate. */
  const [panning, setPanning] = useState(false);
  const panRef = useRef(null);            // in-progress drag bookkeeping
  const suppressClickRef = useRef(false); // a finished drag must not also "click"
  const wheelTimerRef = useRef(null);

  /* category filter ("all" or a category key) — highlight/fade only */
  const [filter, setFilter] = useState("all");

  /* search-driven filter: an ordered list of pinned node ids. Selecting a
     search result adds the node here; the graph then highlights every pinned
     node (and its path) and fades the rest. UI state only — never mutates data. */
  const [pinned, setPinned] = useState([]);

  /* parent lookup + localized-title resolver (stable refs for the search hook) */
  const parentMap = useMemo(() => buildParentMap(graphData), [graphData]);
  const getTitle = useCallback(
    (id) => (loc(id, lang, graphData)?.title) || id,
    [lang, graphData]
  );
  const { query: searchQuery, setQuery: setSearchQuery, results: searchResults, clear: clearSearch } =
    useGraphSearch(graphData, getTitle);

  const catLabel = useCallback(
    (cat) => (lang === "fa" ? (CATEGORY_FA[cat] || cat) : cat),
    [lang]
  );
  /* Compact chip label: drop the repeated "Injection" / "تزریق" so all chips
     fit on a single row and never wrap under each other. */
  const catShort = useCallback(
    (cat) => (lang === "fa"
      ? (CATEGORY_FA[cat] || cat).replace(/^تزریق\s+/, "")
      : cat.replace(/\s+Injection$/i, "")),
    [lang]
  );
  const filterItems = useMemo(
    () => [{ key: "all", label: ui.filterAll }, ...CATEGORY_KEYS.map((k) => ({ key: k, label: catShort(k) }))],
    [ui, catShort]
  );

  /* Load editorial + technical fonts */
  useEffect(() => {
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href =
      "https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,500;0,9..144,600;1,9..144,400&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@300;400;500;600&family=Vazirmatn:wght@300;400;500;600&display=swap";
    document.head.appendChild(l);
    const t = setTimeout(() => setMounted(true), 40);
    return () => { clearTimeout(t); };
  }, []);

  /* Turn on the camera transform transition shortly after the first fit so the
     opening layout doesn't visibly slide in from the canvas origin. */
  useEffect(() => {
    if (view.fitted && !camAnim) {
      const t = setTimeout(() => setCamAnim(true), 80);
      return () => clearTimeout(t);
    }
  }, [view.fitted, camAnim]);

  // Re-fit whenever the stage actually appears in the DOM. The stage is gated
  // behind the loading/error states, so on first render stageRef is null and a
  // one-time fit() would never see it — we depend on the gating flags so this
  // runs again once the graph is rendered.
  const stageVisible = !graphLoading && !graphError && !!graphData;
  useEffect(() => {
    if (!stageVisible) {
      // stage not mounted (loading/error) → next mount must re-fit
      setView((v) => (v.fitted ? { ...v, fitted: false } : v));
      return;
    }
    // wait one frame so layout has measured the stage element; always frame the
    // current visible-content bounds (via ref) so an expanded tree stays on screen
    const refit = () => fit(boundsRef.current);
    const raf = requestAnimationFrame(refit);
    const el = stageRef.current;
    const ro = new ResizeObserver(refit);
    if (el) ro.observe(el);
    window.addEventListener("resize", refit);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", refit);
    };
  }, [fit, stageVisible]);

  /* Progressive-disclosure overlay: a DISPLAY-ONLY copy of the graph where each
     expanded, dense, not-yet-revealed parent has its child list capped to N and a
     synthetic "+N more" node appended in the last child slot. The real `graphData`
     is never mutated — search, edit forms, parent selects, the detail panel and
     all API calls keep using it, so the badge never leaks into data/mutations. */
  const { displayData, badges } = useMemo(() => {
    if (!graphData) return { displayData: graphData, badges: {} };
    const dd = { ...graphData };
    const badgeMap = {};
    let changed = false;
    for (const pid of expanded) {
      if (revealed.has(pid)) continue;
      const node = graphData[pid];
      const kids = node?.children;
      if (!kids || !kids.length) continue;
      const isPeople = kids.some((cid) => graphData[cid]?.role === "person");
      const cap = isPeople ? MAX_VISIBLE_PEOPLE_PER_PARENT : MAX_VISIBLE_CHILDREN_PER_PARENT;
      if (kids.length <= cap) continue; // not dense → unchanged
      const badgeId = `${pid}${MORE_BADGE_SUFFIX}`;
      dd[pid] = { ...node, children: [...kids.slice(0, cap), badgeId] };
      dd[badgeId] = { id: badgeId, type: "more", children: [] }; // synthetic, frontend-only
      badgeMap[badgeId] = { parentId: pid, hidden: kids.length - cap };
      changed = true;
    }
    return { displayData: changed ? dd : graphData, badges: badgeMap };
  }, [graphData, expanded, revealed]);

  const pos = useMemo(() => {
    if (!displayData) return {};
    const next = computeLayout(expanded, displayData); // engine untouched; sees capped lists + badge
    if (import.meta.env?.DEV) { validateNoVisibleCollisions(next, displayData); validateBranchOwnership(next); }
    return next;
  }, [expanded, displayData]);
  const visibleIds = useMemo(() => Object.keys(pos), [pos]);

  /* Obstacle boxes (node circle ∪ label footprint) for every visible item, used
     by the edge router so hierarchy/cross-link edges curve around unrelated
     nodes/labels. Language-neutral (base title), matching the layout. */
  const edgeObstacles = useMemo(() => {
    if (!graphData) return [];
    return visibleIds.map((id) => {
      const fp = nodeFootprint(badges[id] ? { type: "more" } : (graphData[id] || {}));
      return { id, x: pos[id].x, y: pos[id].y, hw: fp.hw, hh: fp.hh };
    });
  }, [pos, visibleIds, graphData, badges]);
  useEffect(() => {
    if (import.meta.env?.DEV && graphData) {
      validateEdgeIntersections(pos, graphData, edgeObstacles);
      validateAllVisibleEdgeCrossings(pos, graphData);
    }
  }, [pos, graphData, edgeObstacles]);

  /* Bounding box of all currently-visible nodes — drives the overview fit so a
     deeply-expanded sub-tree never gets clipped off the edges of the screen. */
  const contentBounds = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of visibleIds) {
      const p = pos[id];
      if (minX > p.x) minX = p.x; if (maxX < p.x) maxX = p.x;
      if (minY > p.y) minY = p.y; if (maxY < p.y) maxY = p.y;
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }, [pos, visibleIds]);
  // keep latest bounds in a ref so the (stable) resize/auto-fit effect can use
  // them without re-running every time the expansion changes
  const boundsRef = useRef(null);
  boundsRef.current = contentBounds;

  /* Active path: chain of ancestors from the selected node up to (not incl.) center */
  const activeChildIds = useMemo(() => {
    const s = new Set();
    let cur = selected;
    while (cur && cur !== "framework") { s.add(cur); cur = pos[cur]?.parent; }
    return s;
  }, [selected, pos]);

  /* Hover halo: hovered node's own edge + edges to its visible children */
  const hoverChildIds = useMemo(() => {
    const s = new Set();
    if (!hovered) return s;
    if (hovered !== "framework") s.add(hovered);
    visibleIds.forEach((id) => { if (pos[id].parent === hovered) s.add(id); });
    return s;
  }, [hovered, pos, visibleIds]);

  /* -----------------------------------------------------------------------
     Emphasis model. Each source produces a Set of ids to keep fully visible;
     everything else fades. Precedence: hover (transient) > selected (focus) >
     category filter (browse). When nothing is active, `activeSet` is null and
     no node is dimmed — the clean overview. Hovering out simply drops back to
     the selected/filter set, so the previous state is restored automatically.
     ----------------------------------------------------------------------- */
  const focusSet = useMemo(() => {
    if (!selected || !graphData) return null;
    const s = new Set([selected]);
    getAncestors(graphData, selected, parentMap).forEach((a) => s.add(a)); // root → node path
    getNeighbors(graphData, selected, parentMap).forEach((n) => s.add(n)); // direct neighbors
    return s;
  }, [selected, graphData, parentMap]);

  const categorySet = useMemo(() => {
    if (filter === "all" || !graphData) return null;
    const s = new Set();
    Object.keys(graphData).forEach((id) => {
      if (graphData[id].category === filter) {
        s.add(id);
        getAncestors(graphData, id, parentMap).forEach((a) => s.add(a)); // keep the path visible
      }
    });
    return s;
  }, [filter, graphData, parentMap]);

  const hoverSet = useMemo(() => {
    if (!hovered || !graphData) return null;
    const s = new Set([hovered]);
    getNeighbors(graphData, hovered, parentMap).forEach((n) => s.add(n));
    return s;
  }, [hovered, graphData, parentMap]);

  /* search-driven filter set: all pinned nodes + their root paths kept visible */
  const pinnedSet = useMemo(() => {
    if (!pinned.length || !graphData) return null;
    const s = new Set();
    pinned.forEach((id) => {
      s.add(id);
      getAncestors(graphData, id, parentMap).forEach((a) => s.add(a));
    });
    return s;
  }, [pinned, graphData, parentMap]);

  // Precedence: transient hover → clicked-node focus → search filter → category.
  const activeSet = hoverSet || focusSet || pinnedSet || categorySet; // null ⇒ overview

  /* ---- interactions ---- */
  const toggle = useCallback((id) => {
    const removed = [];
    setExpanded((prev) => {
      const src = graphData || DATA;
      const n = new Set(prev);
      if (n.has(id)) {
        n.delete(id); removed.push(id);
        if (id === "network" && n.has("investor")) { n.delete("investor"); removed.push("investor"); }
      } else {
        n.add(id);
        // Accordion for AI cluster hubs: opening one cluster collapses its
        // sibling clusters, so only one people-fan is shown at a time and the
        // dense leaf chips never collide between branches.
        if (src[id]?.type === "cluster") {
          const p = parentMap[id];
          (src[p]?.children || []).forEach((sib) => {
            if (sib !== id && src[sib]?.type === "cluster" && n.has(sib)) { n.delete(sib); removed.push(sib); }
          });
        }
      }
      return n;
    });
    // Collapsing a parent resets its "fully revealed" state (spec).
    if (removed.length) {
      setRevealed((r) => {
        if (!removed.some((rid) => r.has(rid))) return r;
        const nr = new Set(r); removed.forEach((rid) => nr.delete(rid)); return nr;
      });
    }
  }, [graphData, parentMap]);

  /* Reveal ALL children of one dense parent (its "+N more" pill was clicked).
     Per-parent only — never reveals other dense branches. */
  const revealDenseParent = useCallback((pid) => {
    setRevealed((r) => (r.has(pid) ? r : new Set(r).add(pid)));
  }, []);

  /* Direct click on a node: preserves the original expand/collapse-on-click
     behavior for branch nodes, then selects it (the focus effect below recenters
     the camera). */
  const handleNode = useCallback((id) => {
    const node = (graphData || DATA)[id];
    const t = node?.type;
    const hasChildren = (node?.children?.length || 0) > 0;
    if (t === "center") { // center toggles all heads open/closed
      setExpanded((prev) => prev.size ? new Set() : new Set(HEAD_IDS));
      setRevealed(new Set()); // collapsing everything resets all reveal state
    } else if (t === "head" || t === "investor" || hasChildren) {
      // any branch node (heads, investor, AI clusters/hubs) toggles open/closed
      toggle(id);
    }
    setSelected(id);
  }, [toggle, graphData]);

  /* Programmatic focus (search result, breadcrumb, connected-node chip): reveal
     ONLY the path to the node. We set `expanded` to exactly the node's branch
     ancestors, which collapses every branch that isn't on that path. This matches
     the manual accordion (one dense fan open at a time), so jumping here from the
     search bar never leaves a previously opened sub-branch expanded to overlap the
     new one. The camera-focus effect then recenters on the selected node. */
  const focusNode = useCallback((id) => {
    if (!graphData || !graphData[id]) return;
    setExpanded(new Set(getBranchToExpand(graphData, id, parentMap)));
    // Reveal the dense parents ON THE PATH so a hidden (capped) target is shown;
    // other dense branches stay compact.
    setRevealed(new Set(getAncestors(graphData, id, parentMap)));
    setSelected(id);
  }, [graphData, parentMap]);

  /* ---- search-driven filtering ---- */
  // Add a searched node to the filter set: reveal its branch, drop single-node
  // focus (so the whole pinned set drives the highlight), and clear the query.
  const addPinned = useCallback((id) => {
    if (!graphData || !graphData[id]) return;
    const next = pinned.includes(id) ? pinned : [...pinned, id];
    // Expand EXACTLY the branches needed to reveal every pinned node — and nothing
    // else — so any previously opened, now-unrelated sub-branch closes (no overlap)
    // while all active search filters stay visible.
    const open = new Set();
    const rev = new Set();
    next.forEach((pid) => {
      getBranchToExpand(graphData, pid, parentMap).forEach((x) => open.add(x));
      getAncestors(graphData, pid, parentMap).forEach((x) => rev.add(x)); // reveal path so a hidden pin shows
    });
    setExpanded(open);
    setRevealed(rev);
    setPinned(next);
    setSelected(null);
    setHovered(null);
    clearSearch();
  }, [graphData, parentMap, pinned, clearSearch]);

  // Choosing a search result: a LEAF node (no children — a terminal node, e.g.
  // a person) pops open its profile panel; a BRANCH node is added to the filters.
  const onSearchSelect = useCallback((id) => {
    const src = graphData || DATA;
    const isLeaf = !(src[id]?.children?.length);
    if (isLeaf) { focusNode(id); clearSearch(); }
    else addPinned(id);
  }, [graphData, focusNode, addPinned, clearSearch]);

  const removePinned = useCallback((id) => {
    setPinned((prev) => prev.filter((x) => x !== id));
  }, []);

  const clearPinned = useCallback(() => {
    setPinned([]);
    fit(boundsRef.current, { editMode: editMode && auth.canEdit, legend: true, panel: !!selected });
  }, [fit, editMode, auth.canEdit, selected]);

  /* Re-frame the camera. While a node is selected, frame it + its visible
     children (so expanding a branch like Investor never pushes children off
     screen). Otherwise, if a search filter is active, frame all pinned nodes so
     the user sees everything they filtered. Keyed on selected/pinned/expanded —
     these update together in one batch, so `pos` is already current here. */
  useEffect(() => {
    if (!view.fitted) return;
    let ids = [];
    if (selected && pos[selected]) {
      ids = [selected, ...visibleIds.filter((id) => pos[id]?.parent === selected)];
    } else if (pinned.length) {
      ids = pinned.filter((id) => pos[id]);
    }
    if (!ids.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    ids.forEach((id) => {
      const p = pos[id];
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    focusRegion({ minX, minY, maxX, maxY });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, pinned, expanded]);

  /* Choosing a category is a browse action: clear any focused node, open the
     branches that contain matching nodes so the highlight is visible, and
     return the camera to the overview. */
  const onFilter = useCallback((key) => {
    setFilter(key);
    setSelected(null);
    setHovered(null);
    if (key !== "all" && graphData) {
      setExpanded((prev) => {
        const n = new Set(prev);
        Object.keys(graphData).forEach((id) => {
          if (graphData[id].category === key) {
            getBranchToExpand(graphData, id, parentMap).forEach((x) => n.add(x));
          }
        });
        return n;
      });
    }
    fit(null, { editMode: editMode && auth.canEdit, legend: true });
  }, [graphData, parentMap, fit, editMode, auth.canEdit]);

  const expandAll = useCallback(() => {
    setExpanded(new Set([...HEAD_IDS, "investor"]));
    setAllOpen(true);
  }, []);
  const collapseAll = useCallback(() => {
    setExpanded(new Set());
    setRevealed(new Set());
    setAllOpen(false);
  }, []);

  /* Exit focus mode without losing the rest of the view (keeps expanded
     branches + active filter) — just deselect and return to the overview. */
  const exitFocus = useCallback(() => {
    setSelected(null);
    setHovered(null);
    // frame all currently-visible nodes inside the safe area (clear of the
    // toolbar, legend and — in edit mode — the bottom edit toolbar)
    fit(boundsRef.current, { editMode: editMode && auth.canEdit, legend: true });
  }, [fit, editMode, auth.canEdit]);

  /* Full reset: clear selection, hover, search, category + search filters,
     expansion, and camera. */
  const reset = useCallback(() => {
    setExpanded(new Set());
    setRevealed(new Set());
    setSelected(null);
    setHovered(null);
    setAllOpen(false);
    setFilter("all");
    setPinned([]);
    clearSearch();
    fit(null, { editMode: editMode && auth.canEdit, legend: true });
  }, [fit, clearSearch, editMode, auth.canEdit]);

  /* Click on empty stage background = soft exit from focus mode. */
  const onStageBackground = useCallback((e) => {
    // a drag just ended → swallow the synthetic click so panning never collapses
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    if (e.target.closest && e.target.closest(".ifg-node")) return; // node handles its own click
    if (selected) exitFocus();
  }, [selected, exitFocus]);

  /* Elements that own their own pointer behavior — a press starting on these
     must NOT begin a canvas pan. */
  const PAN_BLOCK = ".ifg-node, .ifg-zoom, .ifg-overview-btn, .ifg-panel, .ifg-topbar," +
    " .ifg-controls, .ifg-admin-toolbar, .ifg-legend, button, input, a, select, textarea";

  /* ---- drag-to-pan (pointer events; mouse + touch) ---- */
  const onStagePointerDown = useCallback((e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return; // left button only
    if (e.target.closest && e.target.closest(PAN_BLOCK)) return; // started on a control/node
    panRef.current = { lastX: e.clientX, lastY: e.clientY, total: 0 };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* no-op */ }
  }, []);

  const onStagePointerMove = useCallback((e) => {
    const p = panRef.current;
    if (!p) return;
    const dx = e.clientX - p.lastX, dy = e.clientY - p.lastY;
    p.lastX = e.clientX; p.lastY = e.clientY;
    p.total += Math.abs(dx) + Math.abs(dy);
    if (p.total > DRAG_THRESHOLD) {
      if (!panning) setPanning(true);
      panBy(dx, dy);
    }
  }, [panning, panBy]);

  const endStagePan = useCallback((e) => {
    const p = panRef.current;
    if (p && p.total > DRAG_THRESHOLD) suppressClickRef.current = true; // it was a drag
    panRef.current = null;
    if (panning) setPanning(false);
    try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* no-op */ }
  }, [panning]);

  /* ---- wheel zoom (native, non-passive so we can preventDefault) ---- */
  const stageVisibleForCam = !graphLoading && !graphError && !!graphData;
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault(); // stop the page from scrolling over the canvas
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomAt(factor, e.clientX, e.clientY);
      setPanning(true); // immediate (no transition) while zooming
      clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = setTimeout(() => setPanning(false), 180);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); clearTimeout(wheelTimerRef.current); };
  }, [zoomAt, stageVisibleForCam]);

  /* -----------------------------------------------------------------------
     ADMIN EDITING handlers. All writes go through adminApi (cookie + CSRF) and
     are authorized server-side. After every successful write we refetch the
     graph from Neo4j (loadGraph) so the canvas reflects the persisted truth and
     all users see the same data — nothing lives only in React state.
     ----------------------------------------------------------------------- */
  // {id,title} options for parent/source/target selects (English titles for IDs).
  const nodeOptions = useMemo(() => {
    if (!graphData) return [];
    return Object.keys(graphData)
      .map((id) => ({ id, title: `${graphData[id]?.title || id} (${id})` }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [graphData]);

  const handleSignOut = useCallback(async () => { await auth.logout(); }, [auth]);

  const openAddNode = useCallback(() => { setAdminError(null); setEditPanel({ mode: "add" }); setShowRelForm(false); }, []);
  const openAddBranch = useCallback(() => { setAdminError(null); setShowRelForm(true); setEditPanel(null); }, []);
  const openEditSelected = useCallback(() => {
    if (!selected) return;
    setAdminError(null);
    setEditPanel({ mode: "edit", nodeId: selected });
    setShowRelForm(false);
  }, [selected]);
  const closeAdminPanels = useCallback(() => { setEditPanel(null); setShowRelForm(false); setAdminError(null); }, []);

  const handleSaveNode = useCallback(async (payload) => {
    setAdminBusy(true);
    setAdminError(null);
    try {
      if (editPanel?.mode === "edit") {
        await adminApi.updateNode(editPanel.nodeId, payload);
        await loadGraph();
      } else {
        const res = await adminApi.createNode(payload);
        if (payload.parentId) {
          // reveal the new node by opening its parent branch …
          setExpanded((prev) => new Set(prev).add(payload.parentId));
          // … and locally fully-reveal THAT parent only, so a node added under a
          // dense (+N more) branch is immediately visible instead of being hidden
          // behind the badge. Other dense branches stay compact; collapsing the
          // parent still resets this.
          revealDenseParent(payload.parentId);
        }
        await loadGraph();
        if (res?.node?.id) setSelected(res.node.id);
      }
      setEditPanel(null);
    } catch (err) {
      setAdminError(err.message || ui.saveError);
    } finally {
      setAdminBusy(false);
    }
  }, [editPanel, loadGraph, ui, revealDenseParent]);

  const handleSaveRel = useCallback(async (payload) => {
    setAdminBusy(true);
    setAdminError(null);
    try {
      await adminApi.createRelationship(payload);
      // tree links (HAS_*) change children; open the source so the edge shows.
      if (payload.type === "HAS_BRANCH" || payload.type === "HAS_HEAD") {
        setExpanded((prev) => new Set(prev).add(payload.sourceId));
      }
      await loadGraph();
      setShowRelForm(false);
    } catch (err) {
      setAdminError(err.message || ui.saveError);
    } finally {
      setAdminBusy(false);
    }
  }, [loadGraph, ui]);

  const handleDeleteSelected = useCallback(async () => {
    if (!selected) return;
    if (!window.confirm(ui.confirmDelete)) return;
    setAdminBusy(true);
    setAdminError(null);
    try {
      try {
        await adminApi.deleteNode(selected);
      } catch (err) {
        if (err.status === 409) {
          const n = err.data?.relationshipCount ?? "";
          if (!window.confirm(ui.confirmDeleteRels.replace("{n}", n))) { setAdminBusy(false); return; }
          await adminApi.deleteNode(selected, { confirm: true });
        } else {
          throw err;
        }
      }
      setSelected(null);
      setEditPanel(null);
      await loadGraph();
    } catch (err) {
      setAdminError(err.message || ui.saveError);
      window.alert(err.message || ui.saveError);
    } finally {
      setAdminBusy(false);
    }
  }, [selected, loadGraph, ui]);

  const toggleEditMode = useCallback(() => {
    setEditMode((on) => {
      if (on) { setEditPanel(null); setShowRelForm(false); }
      return !on;
    });
  }, []);

  const node = selected ? loc(selected, lang, graphData) : null;

  /* Panel relationship data (localized, with safe fallbacks). */
  const breadcrumb = useMemo(
    () => (selected && graphData ? getPath(graphData, selected, parentMap).map((id) => ({ id, title: getTitle(id) })) : []),
    [selected, graphData, parentMap, getTitle]
  );
  const connectedNodes = useMemo(
    () => (selected && graphData ? getNeighbors(graphData, selected, parentMap).map((id) => ({ id, title: getTitle(id) })) : []),
    [selected, graphData, parentMap, getTitle]
  );
  const childNodes = useMemo(
    () => (selected && graphData ? getChildren(graphData, selected).map((id) => ({ id, title: getTitle(id) })) : []),
    [selected, graphData, getTitle]
  );
  /* Profile block for person/company nodes (affiliation, status, expertise).
     Read from local DATA: the backend API only returns the base node fields, so
     the structural extras (role/org/status/fields) always come from the seed. */
  const profile = useMemo(() => {
    const base = selected ? DATA[selected] : null;
    if (!base || (base.role !== "person" && base.role !== "company")) return null;
    const status = base.status === "Inside Iran" ? ui.statusInside
      : (base.status && base.status.startsWith("Outside")) ? ui.statusBridge
      : base.status;
    return { role: base.role, org: base.org, status, fields: Array.isArray(base.fields) ? base.fields : [] };
  }, [selected, ui]);

  return (
    <div className={`ifg-root ${lang === "fa" ? "is-rtl" : ""} ${theme === "light" ? "is-light" : ""}`} dir={ui.dir} lang={lang}>
      <style>{CSS}</style>

      {/* atmospheric layers */}
      <div className="ifg-grid" />
      <div className="ifg-noise" />
      <div className="ifg-vignette" />

      {/* corner ticks / HUD flourish */}
      <Ticks />

      {/* header */}
      {/* top bar: title · search/filters · controls — a single flex row so the
          centered search can never overlap the side controls (see .ifg-topbar) */}
      <div className="ifg-topbar">
        <header className="ifg-header">
          <div className="ifg-overline">{ui.overline}</div>
          <h1 className="ifg-title">{ui.title}</h1>
        </header>

        {/* search + category filters + active search filters */}
        {!graphLoading && !graphError && graphData && (
          <div className="ifg-toolbar">
            <GraphSearch
              ui={ui}
              query={searchQuery}
              onQuery={setSearchQuery}
              results={searchResults}
              onSelect={onSearchSelect}
              onClear={clearSearch}
              catLabel={catLabel}
            />
            <GraphFilters ui={ui} items={filterItems} active={filter} onChange={onFilter} />
            {pinned.length > 0 && (
              <PinnedFilters
                ui={ui}
                items={pinned.map((id) => ({ id, title: getTitle(id) }))}
                onRemove={removePinned}
                onClear={clearPinned}
                onFocus={focusNode}
              />
            )}
          </div>
        )}

        {/* controls (language switcher, theme, edit, sign-in) */}
        <GraphControls
          ui={ui}
          lang={lang}
          langMenuOpen={langMenuOpen}
          onToggleLangMenu={() => setLangMenuOpen((o) => !o)}
          onChooseLang={chooseLang}
          theme={theme}
          onToggleTheme={toggleTheme}
          allOpen={allOpen}
          onReset={reset}
          onExpandAll={expandAll}
          onCollapseAll={collapseAll}
          isAuthenticated={auth.isAuthenticated}
          canEdit={auth.canEdit}
          userName={auth.user?.name}
          editMode={editMode}
          onToggleEditMode={toggleEditMode}
          onSignIn={() => setShowLogin(true)}
          onSignOut={handleSignOut}
        />
      </div>

      {/* sign-in modal */}
      {showLogin && <LoginModal ui={ui} onClose={() => setShowLogin(false)} />}

      {/* admin toolbar — only in edit mode, admins only */}
      {editMode && auth.canEdit && !graphLoading && !graphError && (
        <AdminToolbar
          ui={ui}
          selectedTitle={selected ? getTitle(selected) : null}
          onAddNode={openAddNode}
          onAddBranch={openAddBranch}
          onEditSelected={openEditSelected}
          onDeleteSelected={handleDeleteSelected}
          onRefresh={loadGraph}
          busy={adminBusy}
        />
      )}

      {/* legend */}
      <GraphLegend ui={ui} />

      {/* loading / error states (graph is not rendered until data is loaded) */}
      {graphLoading && (
        <div className="ifg-status" role="status" aria-live="polite">
          <span className="ifg-spinner" aria-hidden />
          <p className="ifg-status-text">{ui.loading}</p>
        </div>
      )}
      {!graphLoading && graphError && (
        <div className="ifg-status" role="alert">
          <p className="ifg-status-title">{ui.errorTitle}</p>
          <p className="ifg-status-text">{graphError}</p>
          <button className="ifg-btn ifg-retry" onClick={loadGraph}>
            <RotateCcw size={14} strokeWidth={1.7} /> <span>{ui.retry}</span>
          </button>
        </div>
      )}

      {/* graph stage (kept LTR so the map geometry is identical in both languages) */}
      {!graphLoading && !graphError && graphData && (
      <div
        className={`ifg-stage ${panning ? "is-panning" : ""}`}
        ref={stageRef}
        dir="ltr"
        onClick={onStageBackground}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={endStagePan}
        onPointerCancel={endStagePan}
      >
        <div
          className={`ifg-canvas ${mounted ? "is-in" : ""}`}
          style={{
            width: CW, height: CH,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            transition: (camAnim && !panning) ? "transform .7s cubic-bezier(.22,.61,.36,1)" : "none",
            visibility: view.fitted ? "visible" : "hidden",
          }}
        >
          {/* edges */}
          <svg className="ifg-edges" width={CW} height={CH} viewBox={`0 0 ${CW} ${CH}`}>
            <defs>
              <filter id="ifg-glow" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="3.4" result="b" />
                <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
              </filter>
            </defs>
            {visibleIds.map((id) => {
              if (id === "framework") return null;
              const c = pos[id], p = pos[c.parent];
              if (!p) return null;
              const active = activeChildIds.has(id);
              const hover = hoverChildIds.has(id);
              // Whole Investor sub-branch (Network→Investor + Investor→children).
              const investorEdge = isInvestorBranch(id, graphData);
              // The Network → Investor link is a permanent emphasized "trunk".
              const trunk = id === "investor";
              // Investor-branch edges stay permanently visible (never dim) once
              // shown; the Investor→children edges otherwise look exactly like
              // every other edge (same stroke + thickness — no special gold).
              const dim = !investorEdge && !!activeSet && !(activeSet.has(id) && activeSet.has(c.parent));
              const cls = ["ifg-edge", active && "is-active", hover && "is-hover", trunk && "is-trunk", dim && "is-dim"].filter(Boolean).join(" ");
              const childType = badges[id] ? "more" : (graphData?.[id]?.type);
              const parentType = graphData?.[c.parent]?.type;
              // shared-junction fan → siblings never cross
              const { d } = routeHierarchyEdge(p, c, nodeMarkerRadius(parentType), nodeMarkerRadius(childType));
              return (
                <path key={id} d={d} className={cls}
                  filter={(active || hover) ? "url(#ifg-glow)" : undefined} />
              );
            })}

            {/* semantic cross-links (RELATED_TO etc.) — drawn as soft dashed
                connectors, but only when BOTH endpoints are currently on screen */}
            {links.map((lnk) => {
              const s = pos[lnk.source], t = pos[lnk.target];
              if (!s || !t) return null;
              // Cross-links are secondary connectors — emphasize one only when an
              // endpoint is selected/active, otherwise keep it faint so it never
              // reads like a hierarchy (branch-ownership) edge.
              const linkActive = selected === lnk.source || selected === lnk.target
                || hovered === lnk.source || hovered === lnk.target;
              // Cross-links are hidden in the overview so they never compete with
              // hierarchy edges; shown (routed around obstacles) only when one of
              // their endpoints is selected/hovered.
              if (!linkActive) return null;
              const { d } = routeEdge(s, t, nodeMarkerRadius(graphData?.[lnk.source]?.type),
                nodeMarkerRadius(graphData?.[lnk.target]?.type), edgeObstacles, lnk.source, lnk.target);
              const mx = (s.x + t.x) / 2, my = (s.y + t.y) / 2;
              return (
                <g key={`link-${lnk.id}`} className="ifg-xlink-g is-active">
                  <path d={d} className="ifg-xlink" />
                  {lnk.label && (
                    <text x={mx} y={my} className="ifg-xlink-label" textAnchor="middle">{lnk.label}</text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* nodes */}
          {visibleIds.map((id) => {
            // synthetic "+N more" pill — not a real node: not selectable/editable,
            // never in graphData/API. Clicking it reveals that parent's hidden kids.
            const badge = badges[id];
            if (badge) {
              return (
                <MoreBadge
                  key={id}
                  ui={ui}
                  count={badge.hidden}
                  x={pos[id].x}
                  y={pos[id].y}
                  dim={!!activeSet}
                  onReveal={() => revealDenseParent(badge.parentId)}
                />
              );
            }
            const parent = pos[id].parent;
            const order = id === "framework" ? 0
              : parent === "framework" ? HEAD_IDS.indexOf(id)
              : (graphData || DATA)[parent]?.children?.indexOf(id) ?? 0;
            return (
              <GraphNode
                key={id}
                id={id}
                data={loc(id, lang, graphData)}
                ui={ui}
                graphData={graphData}
                x={pos[id].x}
                y={pos[id].y}
                delay={`${order * 0.045}s`}
                expanded={expanded.has(id)}
                selected={selected === id}
                hovered={hovered === id}
                dim={!!activeSet && !activeSet.has(id)}
                onActivate={() => handleNode(id)}
                onHover={(v) => setHovered(v ? id : (prev) => (prev === id ? null : prev))}
                editMode={editMode && auth.canEdit}
                onEditNode={() => { setSelected(id); setAdminError(null); setEditPanel({ mode: "edit", nodeId: id }); setShowRelForm(false); }}
              />
            );
          })}
        </div>
      </div>
      )}

      {/* back to overview — only while a node is focused */}
      {selected && !graphLoading && !graphError && (
        <button className="ifg-overview-btn" onClick={exitFocus}>
          <RotateCcw size={13} strokeWidth={1.7} /> <span>{ui.overview}</span>
        </button>
      )}

      {/* zoom / fit controls — floating, left-middle (clear of search, controls,
          legend, edit toolbar and the right detail panel in both LTR and RTL) */}
      {!graphLoading && !graphError && graphData && (
        <div className="ifg-zoom" role="group" aria-label={ui.zoomLabel}>
          <button className="ifg-zoom-btn" onClick={() => zoomByCenter(1.2)} title={ui.zoomIn} aria-label={ui.zoomIn}>
            <Plus size={16} strokeWidth={1.8} />
          </button>
          <button className="ifg-zoom-btn" onClick={() => zoomByCenter(1 / 1.2)} title={ui.zoomOut} aria-label={ui.zoomOut}>
            <Minus size={16} strokeWidth={1.8} />
          </button>
          <button
            className="ifg-zoom-btn"
            onClick={() => fit(boundsRef.current, { editMode: editMode && auth.canEdit, legend: true, panel: !!selected })}
            title={ui.fitAll}
            aria-label={ui.fitAll}
          >
            <Maximize2 size={15} strokeWidth={1.7} />
          </button>
        </div>
      )}

      {/* right drawer: admin add/edit panel and branch form take precedence over
          the read-only detail panel when open */}
      {editPanel ? (
        <NodeEditPanel
          ui={ui}
          mode={editPanel.mode}
          node={editPanel.mode === "edit" ? graphData?.[editPanel.nodeId] : null}
          nodeOptions={nodeOptions}
          defaultParentId={selected || ""}
          onSave={handleSaveNode}
          onClose={closeAdminPanels}
          busy={adminBusy}
          error={adminError}
        />
      ) : showRelForm ? (
        <RelationshipForm
          ui={ui}
          nodeOptions={nodeOptions}
          defaultSourceId={selected || ""}
          onSave={handleSaveRel}
          onClose={closeAdminPanels}
          busy={adminBusy}
          error={adminError}
        />
      ) : (
        <NodeDetailPanel
          node={node}
          ui={ui}
          breadcrumb={breadcrumb}
          connectedNodes={connectedNodes}
          childNodes={childNodes}
          profile={profile}
          rtl={lang === "fa"}
          onNavigate={focusNode}
          onClose={exitFocus}
          canEdit={editMode && auth.canEdit}
          onEdit={openEditSelected}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------
   NODE
   ------------------------------------------------------------------------- */

/* Single, reusable graph-node label renderer (used by every node type).

   Separation of concerns:
   - The FULL name (`data.title`, already localized by loc()) is always what we
     keep for data, search, the details panel, accessibility (aria-label on the
     node wrapper) and the hover tooltip (native `title`).
   - The CANVAS shows a COMPACT label: if the node data carries an explicit
     `shortLabel`/`displayLabel` we use it, otherwise we show the full title and
     let CSS clamp it to 2 lines (see `.ifg-label` / `.ifg-chipnode`). No text is
     abbreviated in JS, so Persian/English/mixed labels stay readable and the
     stored name is never altered. */
function NodeLabel({ data, className }) {
  const full = data.title || "";
  const display = data.shortLabel || data.displayLabel || full;
  return (
    <span className={className} title={full}>
      {display}
    </span>
  );
}

/* Synthetic "+N more" pill (progressive disclosure). NOT a real graph node: it
   carries no data, can't be selected/edited/deleted, and never reaches the API —
   clicking it just reveals its parent's hidden children. Occupies one ordinary
   child slot in the radial layout. */
function MoreBadge({ ui, count, x, y, dim, onReveal }) {
  const reveal = (e) => { e.stopPropagation(); onReveal(); };
  return (
    <div
      className={`ifg-node ifg-more ${dim ? "is-dim" : ""}`}
      style={{ left: x, top: y }}
      role="button"
      tabIndex={0}
      aria-label={(ui.morePill || "+{n} more").replace("{n}", count)}
      title={ui.moreTitle || "Show all"}
      onClick={reveal}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); reveal(e); } }}
    >
      <span className="ifg-more-pill">{(ui.morePill || "+{n} more").replace("{n}", count)}</span>
    </div>
  );
}

function GraphNode({ id, data, ui, graphData, x, y, delay, expanded, selected, hovered, dim, onActivate, onHover, editMode, onEditNode }) {
  const type = data.type;
  const Icon = ICONS[id] || TYPE_ICONS[type];
  const gold = isInvestorBranch(id, graphData);
  // any branch node (heads, investor, AI clusters/hubs) is expandable
  const expandable = type !== "center" && (data.children?.length || 0) > 0;
  const cls = [
    "ifg-node",
    `t-${type}`,
    gold && type !== "investor" && "is-goldchild",
    expanded && "is-expanded",
    selected && "is-selected",
    hovered && "is-hovered",
    dim && "is-dim",
  ].filter(Boolean).join(" ");

  const onKey = (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onActivate(); }
  };

  // Shared wrapper props — interaction logic is identical for every node type,
  // only the inner presentation differs (marker+label vs. inline chip).
  const wrapProps = {
    className: cls,
    style: { left: x, top: y, animationDelay: delay },
    tabIndex: 0,
    role: "button",
    "aria-pressed": selected,
    "aria-label": `${data.title}${expandable ? `, ${expanded ? ui.expanded : ui.collapsed}` : ""}`,
    onClick: onActivate,
    onKeyDown: onKey,
    onMouseEnter: () => onHover(true),
    onMouseLeave: () => onHover(false),
    onFocus: () => onHover(true),
    onBlur: () => onHover(false),
  };

  // Edit affordance: a small pencil button shown (on hover, via CSS) when an
  // admin is in Edit Mode. Stops propagation so clicking it opens the editor
  // instead of expanding/collapsing the node.
  const editBtn = editMode ? (
    <button
      type="button"
      className="ifg-node-edit"
      onClick={(e) => { e.stopPropagation(); onEditNode?.(); }}
      onMouseDown={(e) => e.stopPropagation()}
      aria-label={ui.edit}
      title={ui.edit}
      tabIndex={-1}
    >
      <Pencil size={11} strokeWidth={2} />
    </button>
  ) : null;

  // Leaf / output nodes: a compact chip with the label inside (terminal,
  // lightest-emphasis presentation). Structure & interactions are unchanged.
  if (type === "child") {
    return (
      <div {...wrapProps}>
        <NodeLabel data={data} className="ifg-chipnode" />
        {editBtn}
      </div>
    );
  }

  // Root / head / investor nodes: original marker + external label.
  return (
    <div {...wrapProps}>
      <span className="ifg-marker">
        <span className="ifg-radar" aria-hidden />
        {Icon ? <Icon className="ifg-ic" strokeWidth={1.4} aria-hidden /> : <span className="ifg-dot" aria-hidden />}
        {expandable && (
          <span className="ifg-pip" aria-hidden>{expanded ? "–" : "+"}</span>
        )}
      </span>
      <NodeLabel data={data} className="ifg-label" />
      {editBtn}
    </div>
  );
}

/* -------------------------------------------------------------------------
   CONTROLS
   ------------------------------------------------------------------------- */
function GraphControls({ ui, lang, langMenuOpen, onToggleLangMenu, onChooseLang, theme, onToggleTheme, allOpen, onReset, onExpandAll, onCollapseAll, isAuthenticated, canEdit, userName, editMode, onToggleEditMode, onSignIn, onSignOut }) {
  const wrapRef = useRef(null);

  /* close the menu on outside click or Escape */
  useEffect(() => {
    if (!langMenuOpen) return;
    const onDoc = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) onToggleLangMenu(); };
    const onKey = (e) => { if (e.key === "Escape") onToggleLangMenu(); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [langMenuOpen, onToggleLangMenu]);

  const current = LANGS.find((l) => l.code === lang) || LANGS[0];

  return (
    <div className="ifg-controls">
      <div className="ifg-lang-wrap" ref={wrapRef}>
        <button
          className="ifg-btn ifg-btn-lang"
          onClick={onToggleLangMenu}
          aria-haspopup="listbox"
          aria-expanded={langMenuOpen}
          aria-label="Select language / انتخاب زبان"
        >
          <Languages size={14} strokeWidth={1.6} />
          <span>{current.label}</span>
          <ChevronDown size={13} strokeWidth={1.8} className={`ifg-caret ${langMenuOpen ? "is-open" : ""}`} />
        </button>
        {langMenuOpen && (
          <ul className="ifg-lang-menu" role="listbox" aria-label="Language">
            {LANGS.map((l) => (
              <li key={l.code} role="option" aria-selected={l.code === lang}>
                <button
                  className={`ifg-lang-item ${l.code === lang ? "is-active" : ""}`}
                  onClick={() => onChooseLang(l.code)}
                  lang={l.code}
                >
                  <span className="ifg-lang-short">{l.short}</span>
                  <span className="ifg-lang-label">{l.label}</span>
                  {l.code === lang && <Check size={14} strokeWidth={2} className="ifg-lang-check" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button
        className="ifg-btn ifg-btn-theme"
        onClick={onToggleTheme}
        aria-label={ui.themeToggle}
        title={theme === "dark" ? ui.themeLight : ui.themeDark}
      >
        {theme === "dark"
          ? <Sun size={14} strokeWidth={1.7} />
          : <Moon size={14} strokeWidth={1.7} />}
        <span>{theme === "dark" ? ui.themeLight : ui.themeDark}</span>
      </button>
      <span className="ifg-divider" aria-hidden />
      <button className="ifg-btn" onClick={onReset}>
        <RotateCcw size={14} strokeWidth={1.6} /> <span>{ui.reset}</span>
      </button>
      {allOpen ? (
        <button className="ifg-btn" onClick={onCollapseAll}>
          <Minimize2 size={14} strokeWidth={1.6} /> <span>{ui.collapseAll}</span>
        </button>
      ) : (
        <button className="ifg-btn" onClick={onExpandAll}>
          <Maximize2 size={14} strokeWidth={1.6} /> <span>{ui.expandAll}</span>
        </button>
      )}

      {/* ---- admin: edit-mode toggle + sign in/out ---- */}
      {(canEdit || isAuthenticated) && <span className="ifg-divider" aria-hidden />}
      {canEdit && (
        <button
          className={`ifg-btn ifg-btn-edit ${editMode ? "is-on" : ""}`}
          onClick={onToggleEditMode}
          aria-pressed={editMode}
          title={ui.editMode}
        >
          <PenSquare size={14} strokeWidth={1.7} />
          <span>{editMode ? ui.exitEdit : ui.editMode}</span>
        </button>
      )}
      {isAuthenticated ? (
        <button className="ifg-btn" onClick={onSignOut} title={userName || ui.signOut}>
          <LogOut size={14} strokeWidth={1.7} /> <span>{ui.signOut}</span>
        </button>
      ) : (
        <button className="ifg-btn" onClick={onSignIn}>
          <LogIn size={14} strokeWidth={1.7} /> <span>{ui.signIn}</span>
        </button>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------
   LEGEND
   ------------------------------------------------------------------------- */
function GraphLegend({ ui }) {
  const items = [
    { c: "lg-head", t: ui.legHead },
    { c: "lg-sub", t: ui.legSub },
    { c: "lg-active", t: ui.legActive },
    { c: "lg-inv", t: ui.legInv },
  ];
  return (
    <div className="ifg-legend">
      <div className="ifg-legend-h">{ui.legend}</div>
      {items.map((i) => (
        <div className="ifg-legend-row" key={i.t}>
          <span className={`ifg-sw ${i.c}`} />
          <span>{i.t}</span>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------
   DETAIL PANEL
   ------------------------------------------------------------------------- */
function NodeDetailPanel({ node, ui, breadcrumb = [], connectedNodes = [], childNodes = [], profile = null, rtl, onNavigate, onClose, canEdit = false, onEdit }) {
  // safe fallbacks — tolerate partial node data from the backend
  const examples = Array.isArray(node?.examples) ? node.examples : [];
  const tags = Array.isArray(node?.tags) ? node.tags : [];
  const sources = Array.isArray(node?.sources) ? node.sources : [];
  const childIds = new Set(childNodes.map((c) => c.id));
  // "Connected" excludes children (those get their own section) to avoid repeats
  const connected = connectedNodes.filter((c) => !childIds.has(c.id));
  const typeLabel = node && (
    profile?.role === "person" ? ui.typePerson
      : profile?.role === "company" ? ui.typeCompany
      : node.type === "cluster" ? ui.typeCluster
      : node.type === "center" ? ui.typeCenter
      : node.type === "head" ? ui.typeHead
      : node.type === "investor" ? ui.typeInvestor
      : ui.typeChild
  );

  return (
    <aside className={`ifg-panel ${node ? "is-open" : ""}`} aria-hidden={!node}>
      {node && (
        <div className="ifg-panel-inner" key={node.id}>
          <div className="ifg-panel-top">
            <span className="ifg-cat">{node.category || ui.noData}</span>
            <div className="ifg-panel-actions">
              {canEdit && (
                <button className="ifg-btn ifg-panel-edit" onClick={onEdit} aria-label={ui.edit} title={ui.edit}>
                  <Pencil size={13} strokeWidth={1.8} /> <span>{ui.edit}</span>
                </button>
              )}
              <button className="ifg-close" onClick={onClose} aria-label={ui.closeLabel}>
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
          </div>

          {breadcrumb.length > 1 && (
            <GraphBreadcrumb path={breadcrumb} onCrumb={onNavigate} rtl={rtl} />
          )}

          <h2 className="ifg-panel-title">{node.title}</h2>
          {node.subtitle && <div className="ifg-panel-subtitle">{node.subtitle}</div>}
          <div className="ifg-panel-type">{typeLabel}</div>

          {profile && (
            <div className="ifg-profile">
              {profile.org && (
                <div className="ifg-profile-row">
                  <span className="ifg-profile-k">{ui.profileAffiliation}</span>
                  <span className="ifg-profile-v" dir="ltr">{profile.org}</span>
                </div>
              )}
              {profile.status && (
                <div className="ifg-profile-row">
                  <span className="ifg-profile-k">{ui.profileStatus}</span>
                  <span className="ifg-profile-v">{profile.status}</span>
                </div>
              )}
            </div>
          )}

          <div className="ifg-rule" />

          <p className="ifg-desc">{node.description || ui.noData}</p>

          {node.content && (
            <section className="ifg-sec ifg-content">
              {node.content.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}
            </section>
          )}

          {profile && profile.fields.length > 0 && (
            <section className="ifg-sec">
              <h3 className="ifg-sec-h">{ui.profileExpertise}</h3>
              <div className="ifg-tags">
                {profile.fields.map((f, i) => (
                  <span className="ifg-tag" key={i} dir="ltr">{f}</span>
                ))}
              </div>
            </section>
          )}

          {examples.length > 0 && (
            <section className="ifg-sec">
              <h3 className="ifg-sec-h">{ui.examples}</h3>
              <ul className="ifg-list">
                {examples.map((e, i) => (
                  <li key={i}><ChevronRight size={13} strokeWidth={2} /> <span>{e}</span></li>
                ))}
              </ul>
            </section>
          )}

          {node.whyItMatters && (
            <section className="ifg-sec ifg-why">
              <h3 className="ifg-sec-h"><Quote size={13} strokeWidth={1.8} /> {ui.why}</h3>
              <p>{node.whyItMatters}</p>
            </section>
          )}

          {tags.length > 0 && (
            <section className="ifg-sec">
              <h3 className="ifg-sec-h">{ui.fTags}</h3>
              <div className="ifg-tags">
                {tags.map((t, i) => <span className="ifg-tag" key={i}>{t}</span>)}
              </div>
            </section>
          )}

          {sources.length > 0 && (
            <section className="ifg-sec">
              <h3 className="ifg-sec-h">{ui.fSources}</h3>
              <ul className="ifg-list">
                {sources.map((s, i) => <li key={i}><ChevronRight size={13} strokeWidth={2} /> <span>{s}</span></li>)}
              </ul>
            </section>
          )}

          {childNodes.length > 0 && (
            <section className="ifg-sec">
              <h3 className="ifg-sec-h">{ui.subNodes}</h3>
              <div className="ifg-chips">
                {childNodes.map((c) => (
                  <button key={c.id} className="ifg-nodechip" onClick={() => onNavigate(c.id)}>
                    {c.title}
                  </button>
                ))}
              </div>
            </section>
          )}

          {connected.length > 0 && (
            <section className="ifg-sec">
              <h3 className="ifg-sec-h">{ui.connected}</h3>
              <div className="ifg-chips">
                {connected.map((c) => (
                  <button key={c.id} className="ifg-nodechip" onClick={() => onNavigate(c.id)}>
                    {c.title}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </aside>
  );
}

/* corner HUD brackets */
function Ticks() {
  return (
    <div className="ifg-ticks" aria-hidden>
      <span className="tk tk-tl" /><span className="tk tk-tr" />
      <span className="tk tk-bl" /><span className="tk tk-br" />
    </div>
  );
}

/* =========================================================================
   STYLES
   ========================================================================= */
const CSS = `
.ifg-root{
  /* ---- DARK THEME TOKENS (base) — tuned for clear, production-grade contrast.
     Surfaces are near-solid zinc panels (not faint glass) so controls separate
     cleanly from the canvas; borders/edges/text all sit comfortably above the
     background. Light mode (.is-light) overrides every one of these below, so
     these values are dark-only. ---- */
  --bg:#09090b; --bg2:#060607; --bg3:#18181b;
  --ivory:#f4f4f5; --ivory-dim:#b2b2b8; --ivory-faint:#83838b; --muted-ivory:#c6c6cb;
  --bronze:#d6d6da; --bronze-soft:rgba(228,228,231,.62); --bronze-faint:rgba(228,228,231,.20);
  --gold:#ffffff; --gold-soft:rgba(255,255,255,.72);
  --line:rgba(255,255,255,.08);
  --edge:rgba(228,228,231,.32);
  /* ---- shared design tokens (consistent across every surface) ---- */
  --radius:10px; --radius-sm:7px; --radius-pill:999px;
  --surface:rgba(24,24,27,.86); --surface-2:rgba(34,34,38,.92); --surface-hover:rgba(44,44,50,.96);
  --border:rgba(255,255,255,.14); --border-strong:rgba(255,255,255,.26);
  --shadow-1:0 1px 2px rgba(0,0,0,.5); --shadow-2:0 14px 38px rgba(0,0,0,.6);
  --control-h:34px;
  /* leaf/output chip surface (secondary, but clearly readable — dark theme) */
  --chip-bg:rgba(32,32,36,.9); --chip-border:rgba(255,255,255,.20);
  --chip-text:#c2c2c8; --chip-shadow:none;
  --chip-bg-hover:rgba(48,48,54,.96); --chip-text-strong:var(--ivory);
  --display:'Fraunces',Georgia,serif; --body:'IBM Plex Sans',sans-serif; --mono:'IBM Plex Mono',monospace;
  position:relative; width:100%; height:100vh; min-height:620px; overflow:hidden;
  background:
    radial-gradient(120% 90% at 50% 38%, #1a1a1c 0%, var(--bg) 46%, var(--bg2) 100%);
  color:var(--ivory); font-family:var(--body);
  -webkit-font-smoothing:antialiased;
}
.ifg-root *{box-sizing:border-box;}

/* ---- RTL / Persian ---- */
.ifg-root.is-rtl{ --display:'Vazirmatn',Tahoma,serif; --body:'Vazirmatn',Tahoma,sans-serif; --mono:'Vazirmatn','IBM Plex Mono',monospace; }
.is-rtl .ifg-overline,.is-rtl .ifg-sub,.is-rtl .ifg-title,.is-rtl .ifg-cat,.is-rtl .ifg-sec-h,
.is-rtl .ifg-legend-h,.is-rtl .ifg-btn,.is-rtl .ifg-label,.is-rtl .ifg-panel-type{letter-spacing:normal;}
/* In RTL the .ifg-topbar flex row mirrors automatically (title → right,
   controls → left); only the title's text alignment needs setting. */
.is-rtl .ifg-header{text-align:right;}
.is-rtl .ifg-legend{left:auto;right:30px;}
.is-rtl .ifg-why{border-left:none;border-right:2px solid var(--bronze-soft);padding:4px 16px 4px 0;}
.is-rtl .ifg-why p{font-style:normal;}

/* ---- LIGHT MODE (primary institutional surface) ---- */
.ifg-root.is-light{
  --bg:#fbfbfc; --bg2:#f2f3f5; --bg3:#ffffff;
  --ivory:#15151a; --ivory-dim:#5d5d66; --ivory-faint:#9a9aa2; --muted-ivory:#5d5d66;
  --bronze:#3a3a40; --bronze-soft:rgba(40,40,46,.45); --bronze-faint:rgba(20,20,28,.1);
  --gold:#15151a; --gold-soft:rgba(21,21,26,.4);
  --line:rgba(20,20,30,.05);
  --edge:rgba(40,40,50,.2);
  /* shared tokens — light */
  --surface:#ffffff; --surface-2:#fafafb; --surface-hover:#ffffff;
  --border:rgba(20,20,30,.1); --border-strong:rgba(20,20,30,.22);
  --shadow-1:0 1px 2px rgba(20,20,40,.05); --shadow-2:0 12px 30px rgba(20,20,40,.1);
  /* leaf/output chip surface (near-white, hairline gray border — light) */
  --chip-bg:#ffffff; --chip-border:rgba(20,20,30,.12);
  --chip-text:#44444c; --chip-shadow:0 1px 2px rgba(20,20,40,.05);
  --chip-bg-hover:#ffffff; --chip-text-strong:#15151a;
  background:radial-gradient(130% 120% at 50% 22%, #ffffff 0%, var(--bg) 55%, var(--bg2) 100%);
  color:var(--ivory);
}
/* atmosphere tuned for light — keep it nearly flat & clean */
.is-light .ifg-noise{display:none;}
.is-light .ifg-vignette{background:radial-gradient(120% 90% at 50% 45%,transparent 70%,rgba(20,20,40,.05) 100%);}
.is-light .ifg-ticks{display:none;}
/* lang dropdown + menu hover use shared tokens; only the hover tint differs */
.is-light .ifg-lang-item:hover{background:rgba(20,20,30,.05);}
/* nodes: flat white shells with a hairline ring + soft elevation (no glow) */
.is-light .t-center .ifg-marker{background:#ffffff;
  box-shadow:0 0 0 1px var(--border),0 6px 18px rgba(20,20,40,.1);}
.is-light .t-head .ifg-marker{background:#ffffff;
  box-shadow:0 0 0 1px var(--border),0 3px 12px rgba(20,20,40,.08);}
.is-light .t-head.is-expanded .ifg-marker,.is-light .t-head.is-selected .ifg-marker{
  box-shadow:0 0 0 1.5px var(--ivory),0 4px 16px rgba(20,20,40,.12);}
.is-light .t-investor .ifg-marker{background:#ffffff;
  box-shadow:0 0 0 1px var(--border),0 3px 12px rgba(20,20,40,.08);}
.is-light .t-investor.is-expanded .ifg-marker,.is-light .t-investor.is-selected .ifg-marker{
  box-shadow:0 0 0 1.5px var(--ivory),0 4px 16px rgba(20,20,40,.12);}
.is-light .ifg-pip{background:#ffffff;}
.is-light .ifg-label{text-shadow:none;}
/* calm, institutional: no idle pulsing/spinning rings in light — static hairlines */
.is-light .ifg-radar{animation:none;}
.is-light .t-center .ifg-radar,.is-light .t-head.is-expanded .ifg-radar,.is-light .t-head.is-selected .ifg-radar{
  box-shadow:0 0 0 1px var(--border);}
.is-light .t-investor .ifg-radar{border-color:var(--border-strong);}
/* detail panel */
.is-light .ifg-panel{background:#ffffff;box-shadow:-24px 0 60px rgba(20,20,40,.1);}
.is-light .ifg-desc{color:#2a2a2e;}
.is-light .ifg-list li{color:#3a3a3e;}
.is-light .ifg-why p{color:#101012;}
@keyframes ifgPulseLight{0%{box-shadow:0 0 0 1px var(--bronze-soft);}70%{box-shadow:0 0 0 26px rgba(0,0,0,0);}100%{box-shadow:0 0 0 26px rgba(0,0,0,0);}}
.is-light .t-center .ifg-radar,
.is-light .t-head.is-expanded .ifg-radar,.is-light .t-head.is-selected .ifg-radar{animation-name:ifgPulseLight;}
.ifg-btn-theme svg{color:var(--bronze);}
.is-light .ifg-btn-theme svg{color:#b8893f;}

/* atmosphere */
.ifg-grid{position:absolute;inset:-2px;pointer-events:none;z-index:0;
  background-image:radial-gradient(var(--line) 1.3px,transparent 1.8px);
  background-size:44px 44px; animation:ifgDrift 60s linear infinite; opacity:.8;
  /* soft radial fade so the dots dissolve toward the edges (premium canvas) */
  -webkit-mask-image:radial-gradient(120% 100% at 50% 42%,#000 35%,transparent 88%);
  mask-image:radial-gradient(120% 100% at 50% 42%,#000 35%,transparent 88%);}
@keyframes ifgDrift{to{background-position:44px 44px;}}
.ifg-noise{position:absolute;inset:0;pointer-events:none;z-index:1;opacity:.05;mix-blend-mode:overlay;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");}
.ifg-vignette{position:absolute;inset:0;pointer-events:none;z-index:1;
  background:radial-gradient(120% 90% at 50% 45%,transparent 68%,rgba(0,0,0,.26) 100%);}
.ifg-ticks{position:absolute;inset:16px;pointer-events:none;z-index:2;}
.ifg-ticks .tk{position:absolute;width:22px;height:22px;border:1px solid var(--bronze-soft);opacity:.45;}
.tk-tl{top:0;left:0;border-right:none;border-bottom:none;}
.tk-tr{top:0;right:0;border-left:none;border-bottom:none;}
.tk-bl{bottom:0;left:0;border-right:none;border-top:none;}
.tk-br{bottom:0;right:0;border-left:none;border-top:none;}

/* top bar: title (start) · search/filters (center, flexes) · controls (end).
   ONE flex row — the centered search can never overlap the side controls (incl.
   the language switcher): the toolbar flexes and may shrink (min-width:0) while
   the controls keep their size (flex:none); a clean gap separates them; and the
   row wraps on small screens. Direction follows the document dir attribute, so
   the RTL (Persian) view mirrors it automatically — no absolute RTL offsets. */
.ifg-topbar{position:absolute;top:22px;left:0;right:0;z-index:7;display:flex;
  align-items:flex-start;gap:16px;padding:0 30px;pointer-events:none;}
.ifg-topbar>*{pointer-events:auto;}

/* header */
.ifg-header{flex:0 1 auto;min-width:0;max-width:42%;}
.ifg-overline{font-family:var(--mono);font-size:10px;letter-spacing:.32em;color:var(--ivory-faint);text-transform:uppercase;}
.ifg-title{font-family:var(--display);font-weight:600;font-size:34px;line-height:1.05;margin:8px 0 6px;letter-spacing:-.01em;
  font-optical-sizing:auto;color:var(--ivory);}
.ifg-sub{font-family:var(--body);font-size:12px;letter-spacing:.01em;color:var(--ivory-dim);}

/* controls — keep their intrinsic size (never shrink) at the row's end */
.ifg-controls{flex:none;display:flex;align-items:center;gap:8px;}
.ifg-btn{display:inline-flex;align-items:center;gap:7px;height:var(--control-h);font-family:var(--mono);font-size:10.5px;
  letter-spacing:.07em;text-transform:uppercase;color:var(--ivory);background:var(--surface);
  border:1px solid var(--border);border-radius:var(--radius-sm);padding:0 13px;cursor:pointer;box-shadow:var(--shadow-1);
  transition:border-color .2s,color .2s,background .2s,box-shadow .2s;}
.ifg-btn:hover{border-color:var(--border-strong);background:var(--surface-hover);box-shadow:var(--shadow-2);}
.ifg-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.ifg-btn svg{color:var(--bronze);}
.ifg-btn-lang{background:var(--surface-2);}
.ifg-btn-lang svg{color:var(--ivory);}
.ifg-caret{transition:transform .2s;margin-inline-start:-1px;}
.ifg-caret.is-open{transform:rotate(180deg);}
.ifg-divider{width:1px;height:20px;background:var(--border);}

/* language dropdown */
.ifg-lang-wrap{position:relative;}
.ifg-lang-menu{position:absolute;top:calc(100% + 7px);left:0;z-index:9;list-style:none;margin:0;padding:5px;
  min-width:164px;background:var(--surface);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);
  border:1px solid var(--border);border-radius:var(--radius-sm);box-shadow:var(--shadow-2);
  animation:ifgMenuIn .18s ease both;}
.is-rtl .ifg-lang-menu{left:auto;right:0;}
@keyframes ifgMenuIn{from{opacity:0;transform:translateY(-6px);}to{opacity:1;transform:translateY(0);}}
.ifg-lang-menu li{margin:0;}
.ifg-lang-item{display:flex;align-items:center;gap:10px;width:100%;text-align:start;cursor:pointer;
  background:transparent;border:none;border-radius:4px;padding:8px 10px;color:var(--ivory-dim);
  font-family:var(--body);font-size:13px;transition:background .18s,color .18s;}
.ifg-lang-item:hover{background:rgba(255,255,255,.06);color:var(--ivory);}
.ifg-lang-item.is-active{color:var(--ivory);}
.ifg-lang-item:focus-visible{outline:2px solid var(--gold);outline-offset:-2px;}
.ifg-lang-short{font-family:var(--mono);font-size:9.5px;letter-spacing:.12em;color:var(--bronze);
  border:1px solid var(--bronze-faint);border-radius:3px;padding:2px 5px;min-width:30px;text-align:center;}
.is-rtl .ifg-lang-short{letter-spacing:normal;}
.ifg-lang-label{flex:1;}
.ifg-lang-check{color:var(--ivory);}

/* legend — polished card, symbols mirror the real node/edge styles */
.ifg-legend{position:absolute;left:30px;bottom:28px;z-index:6;background:var(--surface);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow-2);
  padding:14px 16px;min-width:170px;}
.ifg-legend-h{font-family:var(--mono);font-size:9px;letter-spacing:.24em;color:var(--ivory-faint);
  text-transform:uppercase;margin-bottom:11px;}
.is-rtl .ifg-legend-h{letter-spacing:.04em;}
.ifg-legend-row{display:flex;align-items:center;gap:11px;font-family:var(--body);font-size:12px;
  color:var(--ivory-dim);margin:9px 0;}
.ifg-sw{width:18px;height:18px;flex:none;position:relative;display:flex;align-items:center;justify-content:center;}
.lg-head{width:16px;height:16px;border-radius:50%;background:var(--surface);
  box-shadow:0 0 0 1px var(--border-strong),0 1px 3px rgba(20,20,40,.12);}
.lg-sub{width:18px;height:11px;border-radius:4px;background:var(--chip-bg);border:1px solid var(--chip-border);
  box-shadow:var(--chip-shadow);}
.lg-active{width:18px;height:2px;border-radius:2px;background:var(--ivory);}
.lg-inv{width:13px;height:13px;border-radius:50%;background:var(--surface);
  box-shadow:0 0 0 1px var(--border-strong);}

/* stage */
.ifg-stage{position:absolute;inset:0;z-index:3;cursor:grab;touch-action:none;
  -webkit-user-select:none;user-select:none;}
.ifg-stage.is-panning{cursor:grabbing;}
.ifg-canvas{position:absolute;left:0;top:0;transform-origin:0 0;opacity:0;}

/* zoom / fit floating control — left-middle, monochrome institutional buttons */
.ifg-zoom{position:absolute;left:30px;top:50%;transform:translateY(-50%);z-index:7;
  display:flex;flex-direction:column;gap:6px;}
.ifg-zoom-btn{display:inline-flex;align-items:center;justify-content:center;width:var(--control-h);height:var(--control-h);
  color:var(--ivory);background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-sm);
  box-shadow:var(--shadow-1);cursor:pointer;transition:border-color .2s,background .2s,box-shadow .2s;}
.ifg-zoom-btn:hover{border-color:var(--border-strong);background:var(--surface-hover);box-shadow:var(--shadow-2);}
.ifg-zoom-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.ifg-zoom-btn svg{color:var(--bronze);}
@media (max-width:740px){ .ifg-zoom{top:auto;bottom:96px;} }
.ifg-canvas.is-in{opacity:1;transition:opacity 1.1s ease;animation:ifgZoom 1.4s cubic-bezier(.2,.7,.2,1) both;}
@keyframes ifgZoom{from{filter:blur(6px);}to{filter:blur(0);}}

/* edges */
.ifg-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none;}
.ifg-edge{fill:none;stroke:var(--edge);stroke-width:1.4;transition:stroke .3s,stroke-width .3s,opacity .3s;
  animation:ifgEdgeIn .7s ease both;}
.ifg-edge.is-dim{opacity:.38;}
@keyframes ifgEdgeIn{from{opacity:0;}to{opacity:1;}}
/* permanent Network → Investor trunk: solid + theme-aware (visible in light
   and dark), always full opacity even while other edges dim */
.ifg-edge.is-trunk{stroke:var(--bronze);stroke-width:2.2;opacity:1;}
.ifg-edge.is-hover{stroke:var(--bronze-soft);stroke-width:2;}
.ifg-edge.is-active{stroke:var(--bronze);stroke-width:2.2;stroke-dasharray:6 7;animation:ifgFlow 1.1s linear infinite;}
@keyframes ifgFlow{to{stroke-dashoffset:-26;}}

/* node base */
.ifg-node{position:absolute;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;
  gap:9px;cursor:pointer;outline:none;animation:ifgNodeIn .5s cubic-bezier(.2,.8,.25,1) both;
  transition:opacity .35s ease;}
.ifg-node.is-dim{opacity:.32;}
.ifg-node.is-dim .ifg-label{opacity:.6;}
@keyframes ifgNodeIn{from{opacity:0;transform:translate(-50%,-50%) scale(.6);}to{opacity:1;transform:translate(-50%,-50%) scale(1);}}
.ifg-marker{position:relative;display:flex;align-items:center;justify-content:center;border-radius:50%;
  transition:transform .28s cubic-bezier(.2,.8,.25,1),box-shadow .28s,border-color .28s,background .28s;}
.ifg-ic{color:var(--ivory);}
.ifg-radar{position:absolute;inset:0;border-radius:50%;pointer-events:none;opacity:0;transition:opacity .35s;}
.ifg-label{font-size:11px;font-weight:500;letter-spacing:.01em;color:var(--ivory-dim);text-align:center;pointer-events:none;
  max-width:130px;line-height:1.25;transition:color .25s,background .2s,border-color .2s,box-shadow .2s;
  text-shadow:0 1px 6px rgba(0,0,0,.85),0 0 2px rgba(0,0,0,.6);unicode-bidi:plaintext;
  /* clamp long names to 2 lines so the graph never grows tall multi-line blocks;
     the full name stays in the tooltip (title), aria-label and details panel */
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;
  border:1px solid transparent;border-radius:var(--radius-sm);}
.ifg-pip{position:absolute;right:-3px;top:-3px;width:18px;height:18px;border-radius:50%;background:var(--bg3);
  border:1px solid var(--bronze-soft);color:var(--bronze);font-family:var(--mono);font-size:12px;line-height:16px;
  display:flex;align-items:center;justify-content:center;font-weight:500;}

/* center */
.t-center .ifg-marker{width:104px;height:104px;background:radial-gradient(circle at 50% 40%,#27272b,#0e0e10);
  border:none;box-shadow:0 0 0 1.5px rgba(255,255,255,.24),0 0 0 7px rgba(255,255,255,.05),0 0 40px rgba(255,255,255,.16),inset 0 0 26px rgba(0,0,0,.6);}
.t-center .ifg-ic{width:38px;height:38px;}
.t-center .ifg-label{font-family:var(--display);font-size:15px;font-weight:500;letter-spacing:.02em;color:var(--ivory);max-width:150px;}
.t-center .ifg-radar{opacity:1;box-shadow:0 0 0 1px var(--bronze-faint);animation:ifgPulse 3.4s ease-out infinite;}

/* heads */
.t-head .ifg-marker{width:78px;height:78px;background:radial-gradient(circle at 50% 38%,#27272b,#141416);
  border:none;box-shadow:0 0 0 1.5px rgba(255,255,255,.20),0 0 0 6px rgba(255,255,255,.05),inset 0 0 20px rgba(0,0,0,.55);}
.t-head .ifg-ic{width:27px;height:27px;color:var(--bronze);}
.t-head .ifg-label{font-family:var(--display);font-size:13.5px;font-weight:500;color:var(--ivory);}
.t-head.is-expanded .ifg-marker,.t-head.is-selected .ifg-marker{border-color:var(--bronze);
  box-shadow:0 0 0 2px rgba(255,255,255,.48),0 0 0 6px rgba(255,255,255,.08),0 0 30px rgba(255,255,255,.30),inset 0 0 18px rgba(0,0,0,.5);}
.t-head.is-expanded .ifg-radar,.t-head.is-selected .ifg-radar{opacity:1;
  box-shadow:0 0 0 1px var(--bronze-soft);animation:ifgPulse 2.8s ease-out infinite;}
.t-head.is-expanded .ifg-ic,.t-head.is-selected .ifg-ic{color:var(--gold);}

/* investor sub-branch — distinct: brightest white + dashed orbit */
.t-investor .ifg-marker{width:54px;height:54px;background:radial-gradient(circle at 50% 38%,#2a2a2e,#0e0e10);
  border:1.4px solid var(--gold-soft);box-shadow:0 0 0 5px rgba(255,255,255,.08),inset 0 0 16px rgba(0,0,0,.55);}
.t-investor .ifg-ic{width:20px;height:20px;color:var(--gold);}
.t-investor .ifg-label{font-family:var(--display);font-size:12.5px;font-weight:500;color:var(--ivory);}
.t-investor .ifg-radar{opacity:1;border:1px dashed var(--gold-soft);border-radius:50%;inset:-10px;animation:ifgSpin 18s linear infinite;}
.t-investor.is-expanded .ifg-marker,.t-investor.is-selected .ifg-marker{border-color:var(--gold);
  box-shadow:0 0 0 5px rgba(255,255,255,.1),0 0 32px rgba(255,255,255,.34),inset 0 0 14px rgba(0,0,0,.5);}
.t-investor .ifg-pip{border-color:var(--gold-soft);color:var(--gold);}

/* AI cluster hubs — medium circular nodes between heads and leaves */
.t-cluster .ifg-marker{width:58px;height:58px;background:var(--bg3);
  box-shadow:0 0 0 1px var(--border-strong),0 3px 12px rgba(20,20,40,.08);}
.t-cluster .ifg-ic{width:22px;height:22px;color:var(--bronze);}
.t-cluster .ifg-label{font-family:var(--display);font-size:12px;font-weight:600;color:var(--ivory);max-width:140px;}
.t-cluster.is-expanded .ifg-marker,.t-cluster.is-selected .ifg-marker{
  box-shadow:0 0 0 1.5px var(--ivory),0 4px 16px rgba(20,20,40,.12);}
.t-cluster.is-expanded .ifg-ic,.t-cluster.is-selected .ifg-ic{color:var(--ivory);}
.t-cluster .ifg-pip{background:var(--surface);border-color:var(--border-strong);color:var(--ivory-dim);}

/* leaf / output nodes — compact inline-label "chip" (terminal, lightest emphasis) */
.t-child .ifg-chipnode{
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;
  max-width:144px;padding:6px 13px;border-radius:13px;
  background:var(--chip-bg);border:1px solid var(--chip-border);box-shadow:var(--chip-shadow);
  color:var(--chip-text);font-family:var(--body);font-size:11px;font-weight:400;line-height:1.32;
  letter-spacing:.01em;text-align:center;white-space:normal;unicode-bidi:plaintext;overflow:hidden;
  -webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);
  transition:background .22s,border-color .22s,color .22s,box-shadow .22s,transform .22s,max-width .22s;}
/* investor's leaf children keep a faint gold accent to preserve branch identity */
.t-child.is-goldchild .ifg-chipnode{border-color:var(--gold-soft);color:var(--chip-text-strong);}
/* selected leaf */
.t-child.is-selected .ifg-chipnode{background:var(--chip-bg-hover);color:var(--chip-text-strong);
  border-color:var(--bronze);box-shadow:0 0 0 2px var(--bronze-soft);}
.t-child.is-selected.is-goldchild .ifg-chipnode{border-color:var(--gold);box-shadow:0 0 0 2px var(--gold-soft);}

/* "+N more" progressive-disclosure pill — lighter than a real node: small, faint,
   compact mono text; clearly a control, not a data node. */
.ifg-more-pill{display:inline-flex;align-items:center;gap:5px;padding:4px 11px;border-radius:var(--radius-pill);
  background:var(--surface-2);border:1px dashed var(--border-strong);box-shadow:var(--shadow-1);
  color:var(--ivory-dim);font-family:var(--mono);font-size:10px;letter-spacing:.06em;white-space:nowrap;
  -webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);
  transition:background .2s,border-color .2s,color .2s,box-shadow .2s,transform .2s;}
.is-rtl .ifg-more-pill{letter-spacing:normal;}
.ifg-node.ifg-more:hover .ifg-more-pill,.ifg-node.ifg-more:focus-visible .ifg-more-pill{
  background:var(--surface);border-color:var(--bronze-soft);color:var(--ivory);transform:translateY(-1px);}
.ifg-node.ifg-more:focus-visible{outline:none;}
.ifg-node.ifg-more:focus-visible .ifg-more-pill{box-shadow:0 0 0 2px var(--gold);}

/* hover / focus on any node — subtle lift, no aggressive scaling */
.ifg-node:hover .ifg-marker,.ifg-node:focus-visible .ifg-marker{transform:scale(1.05);}
.ifg-node:hover .ifg-label,.ifg-node:focus-visible .ifg-label{color:var(--ivory);}
.ifg-node:focus-visible{outline:none;}
.ifg-node:focus-visible .ifg-marker{box-shadow:0 0 0 2px var(--gold),0 4px 16px rgba(20,20,40,.14);}
/* leaf chip hover / focus */
.ifg-node:hover .ifg-chipnode,.ifg-node:focus-visible .ifg-chipnode{
  background:var(--chip-bg-hover);color:var(--chip-text-strong);border-color:var(--bronze-soft);transform:translateY(-1px);}
.ifg-node:focus-visible .ifg-chipnode{box-shadow:0 0 0 2px var(--gold);}

/* ---- full-name reveal (hover / keyboard-focus / selected) ----
   The hovered/focused node floats above its neighbours (z-index is scoped to the
   stage's own stacking context, so it never covers the toolbar or detail panel),
   and its label un-clamps into a clean, elevated, fully readable label. The
   native title-attribute tooltip provides the same full name as a fallback. */
.ifg-node:hover,.ifg-node:focus-visible,.ifg-node.is-hovered,.ifg-node.is-selected{z-index:20;}
.ifg-node:hover .ifg-label,.ifg-node:focus-visible .ifg-label,
.ifg-node.is-hovered .ifg-label,.ifg-node.is-selected .ifg-label{
  -webkit-line-clamp:unset;overflow:visible;max-width:200px;
  background:var(--surface);border-color:var(--border);box-shadow:var(--shadow-1);
  padding:3px 9px;text-shadow:none;color:var(--ivory);}
.ifg-node:hover .ifg-chipnode,.ifg-node:focus-visible .ifg-chipnode,
.ifg-node.is-hovered .ifg-chipnode,.ifg-node.is-selected .ifg-chipnode{
  -webkit-line-clamp:unset;overflow:visible;max-width:240px;}

@keyframes ifgPulse{0%{box-shadow:0 0 0 1px var(--bronze-soft);}70%{box-shadow:0 0 0 26px rgba(255,255,255,0);}100%{box-shadow:0 0 0 26px rgba(255,255,255,0);}}
@keyframes ifgSpin{to{transform:rotate(360deg);}}

/* detail panel */
.ifg-panel{position:absolute;top:0;right:0;height:100%;width:380px;max-width:90vw;z-index:8;
  background:var(--bg3);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);
  border-left:1px solid var(--border);box-shadow:-24px 0 60px rgba(0,0,0,.3);
  transform:translateX(102%);transition:transform .5s cubic-bezier(.16,.84,.27,1);overflow-y:auto;}
.ifg-panel.is-open{transform:translateX(0);}
.ifg-panel-inner{padding:30px 28px 40px;animation:ifgFade .5s ease both;}
@keyframes ifgFade{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:translateY(0);}}
.ifg-panel-top{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;margin-bottom:18px;}
.ifg-cat{font-family:var(--mono);font-size:9.5px;letter-spacing:.16em;text-transform:uppercase;color:var(--ivory-dim);
  border:1px solid var(--border);border-radius:var(--radius-sm);padding:5px 10px;}
.is-rtl .ifg-cat{letter-spacing:.02em;}
.ifg-close{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-sm);color:var(--ivory-dim);
  width:32px;height:32px;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none;transition:all .2s;}
.ifg-close:hover{color:var(--ivory);border-color:var(--border-strong);background:var(--surface-2);}
.ifg-close:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.ifg-panel-title{font-family:var(--display);font-weight:600;font-size:28px;line-height:1.12;margin:0 0 6px;
  letter-spacing:-.01em;color:var(--ivory);}
.ifg-panel-type{font-family:var(--mono);font-size:10px;letter-spacing:.06em;color:var(--ivory-faint);text-transform:uppercase;}
.is-rtl .ifg-panel-type{letter-spacing:normal;}
.ifg-rule{height:1px;background:var(--border);margin:20px 0;}
.ifg-desc{font-size:14.5px;line-height:1.65;color:var(--ivory-dim);font-weight:400;margin:0 0 26px;}
.ifg-sec{margin-bottom:24px;}
.ifg-sec-h{font-family:var(--mono);font-size:10.5px;letter-spacing:.2em;text-transform:uppercase;color:var(--bronze);
  margin:0 0 12px;display:flex;align-items:center;gap:6px;}
.ifg-list{list-style:none;margin:0;padding:0;}
.ifg-list li{display:flex;align-items:flex-start;gap:8px;font-size:13.5px;line-height:1.5;color:#c9c9c7;margin:9px 0;}
.ifg-list li svg{color:var(--bronze);margin-top:3px;flex:none;}
.ifg-why{border-left:2px solid var(--bronze-soft);padding:4px 0 4px 16px;}
.ifg-why p{font-family:var(--display);font-style:italic;font-size:15.5px;line-height:1.55;color:var(--ivory);margin:0;}
.ifg-why .ifg-sec-h svg{color:var(--bronze);}

/* ---- toolbar: search + filters (center of the top bar) ---- */
/* Flexes to fill the space between title and controls; min-width:0 lets it (and
   the search box) shrink instead of pushing into / under the controls. */
.ifg-toolbar{flex:1 1 0;min-width:0;
  display:flex;flex-direction:column;align-items:center;gap:10px;pointer-events:none;}
.ifg-toolbar>*{pointer-events:auto;}

.ifg-search{position:relative;width:min(440px,100%);}
.ifg-search-box{display:flex;align-items:center;gap:9px;height:var(--control-h);background:var(--surface);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  border:1px solid var(--border);border-radius:var(--radius-sm);padding:0 13px;box-shadow:var(--shadow-1);
  transition:border-color .2s,box-shadow .2s;}
.ifg-search-box:focus-within{border-color:var(--border-strong);box-shadow:var(--shadow-2);}
.ifg-search-ic{color:var(--ivory-faint);flex:none;}
.ifg-search-input{flex:1;min-width:0;background:transparent;border:none;outline:none;color:var(--ivory);
  font-family:var(--body);font-size:13px;}
.ifg-search-input::placeholder{color:var(--ivory-faint);}
.ifg-search-clear{flex:none;background:transparent;border:none;color:var(--ivory-faint);cursor:pointer;
  display:flex;align-items:center;padding:2px;border-radius:50%;transition:color .2s,background .2s;}
.ifg-search-clear:hover{color:var(--ivory);background:var(--surface-2);}
.ifg-search-clear:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.ifg-search-menu{position:absolute;top:calc(100% + 8px);left:0;right:0;z-index:9;list-style:none;margin:0;padding:6px;
  background:var(--surface);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);
  border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow-2);
  max-height:320px;overflow-y:auto;animation:ifgMenuIn .16s ease both;}
.ifg-search-menu li{margin:0;}
.ifg-search-item{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;text-align:start;
  background:transparent;border:none;border-radius:var(--radius-sm);padding:8px 11px;cursor:pointer;transition:background .16s;}
.ifg-search-item:hover{background:var(--surface-2);}
.ifg-search-item:focus-visible{outline:2px solid var(--gold);outline-offset:-2px;}
.ifg-search-title{color:var(--ivory);font-family:var(--body);font-size:13px;}
.ifg-search-cat{color:var(--ivory-faint);font-family:var(--mono);font-size:9px;letter-spacing:.14em;text-transform:uppercase;}
.is-rtl .ifg-search-cat{letter-spacing:normal;}
.ifg-search-empty{padding:11px;color:var(--ivory-faint);font-family:var(--body);font-size:12.5px;text-align:center;}

/* ---- filter chips ---- */
.ifg-filters{display:flex;flex-wrap:wrap;justify-content:center;gap:7px;max-width:min(92vw,720px);}
.ifg-chip{display:inline-flex;align-items:center;height:28px;font-family:var(--mono);font-size:10px;letter-spacing:.07em;
  text-transform:uppercase;color:var(--ivory-dim);background:var(--surface);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  border:1px solid var(--border);border-radius:var(--radius-pill);padding:0 13px;cursor:pointer;white-space:nowrap;
  box-shadow:var(--shadow-1);transition:color .2s,border-color .2s,background .2s,box-shadow .2s;}
.is-rtl .ifg-chip{letter-spacing:normal;}
.ifg-chip:hover{color:var(--ivory);border-color:var(--border-strong);}
.ifg-chip.is-active{color:var(--bg);background:var(--ivory);border-color:var(--ivory);box-shadow:var(--shadow-2);}
.ifg-chip:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}

/* ---- active search-filter tokens ---- */
.ifg-pinned{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:7px;max-width:min(92vw,720px);}
.ifg-pinned-h{font-family:var(--mono);font-size:9px;letter-spacing:.2em;text-transform:uppercase;color:var(--bronze);
  opacity:.85;align-self:center;}
.is-rtl .ifg-pinned-h{letter-spacing:normal;}
.ifg-pinned-chip{display:inline-flex;align-items:center;gap:2px;background:var(--surface);
  border:1px solid var(--border-strong);border-radius:var(--radius-pill);padding:3px 4px 3px 10px;
  box-shadow:var(--shadow-1);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);}
.is-rtl .ifg-pinned-chip{padding:3px 10px 3px 4px;}
.ifg-pinned-label{background:transparent;border:none;cursor:pointer;color:var(--chip-text-strong);
  font-family:var(--body);font-size:11.5px;max-width:150px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  unicode-bidi:plaintext;transition:color .2s;}
.ifg-pinned-label:hover{color:var(--gold);}
.ifg-pinned-x{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none;
  background:transparent;border:none;border-radius:50%;cursor:pointer;color:var(--ivory-faint);transition:color .2s,background .2s;}
.ifg-pinned-x:hover{color:var(--ivory);background:var(--surface-2);}
.ifg-pinned-x:focus-visible,.ifg-pinned-label:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.ifg-pinned-clear{background:transparent;border:none;cursor:pointer;font-family:var(--mono);font-size:9.5px;
  letter-spacing:.12em;text-transform:uppercase;color:var(--ivory-faint);text-decoration:underline;
  text-underline-offset:3px;transition:color .2s;}
.is-rtl .ifg-pinned-clear{letter-spacing:normal;}
.ifg-pinned-clear:hover{color:var(--ivory);}

/* ---- back to overview (focus mode) ---- */
.ifg-overview-btn{position:absolute;bottom:28px;left:50%;transform:translateX(-50%);z-index:7;
  display:inline-flex;align-items:center;gap:8px;height:var(--control-h);font-family:var(--mono);font-size:10.5px;
  letter-spacing:.08em;text-transform:uppercase;color:var(--ivory);background:var(--surface);
  -webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);
  border:1px solid var(--border-strong);border-radius:var(--radius-pill);padding:0 18px;cursor:pointer;
  box-shadow:var(--shadow-2);transition:border-color .2s,box-shadow .2s,color .2s,background .2s;
  animation:ifgFade .3s ease both;}
.is-rtl .ifg-overview-btn{letter-spacing:normal;}
.ifg-overview-btn:hover{border-color:var(--ivory);background:var(--surface-hover);}
.ifg-overview-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.ifg-overview-btn svg{color:var(--bronze);}

/* ---- breadcrumb (panel) ---- */
.ifg-crumb{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-bottom:14px;}
.ifg-crumb-seg{display:inline-flex;align-items:center;gap:4px;}
.ifg-crumb-link{background:transparent;border:none;padding:0;cursor:pointer;font-family:var(--mono);
  font-size:10.5px;letter-spacing:.05em;color:var(--bronze);transition:color .2s;}
.is-rtl .ifg-crumb-link{letter-spacing:normal;}
.ifg-crumb-link:hover:not(:disabled){color:var(--ivory);}
.ifg-crumb-link.is-current{color:var(--ivory);}
.ifg-crumb-link:disabled{cursor:default;}
.ifg-crumb-link:focus-visible{outline:2px solid var(--gold);outline-offset:2px;border-radius:2px;}
.ifg-crumb-sep{color:var(--ivory-faint);flex:none;}

/* ---- connected / sub-node chips (panel) ---- */
.ifg-chips{display:flex;flex-wrap:wrap;gap:7px;}
.ifg-nodechip{display:inline-flex;align-items:center;gap:6px;background:var(--surface-2);
  border:1px solid var(--border);border-radius:var(--radius-pill);padding:6px 12px;cursor:pointer;color:var(--ivory-dim);
  font-family:var(--body);font-size:12.5px;transition:color .2s,border-color .2s,background .2s;unicode-bidi:plaintext;}
.ifg-nodechip:hover{color:var(--ivory);border-color:var(--border-strong);background:var(--surface-hover);}
.ifg-nodechip:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}

/* ---- person / company profile (panel) ---- */
.ifg-profile{display:flex;flex-direction:column;gap:8px;margin-top:14px;}
.ifg-profile-row{display:flex;gap:10px;align-items:baseline;font-family:var(--body);font-size:13px;}
.ifg-profile-k{flex:none;min-width:64px;color:var(--ivory-faint);font-family:var(--mono);font-size:10px;
  letter-spacing:.06em;text-transform:uppercase;}
.is-rtl .ifg-profile-k{letter-spacing:normal;}
.ifg-profile-v{color:var(--ivory);line-height:1.5;unicode-bidi:plaintext;}
.ifg-tags{display:flex;flex-wrap:wrap;gap:6px;}
.ifg-tag{display:inline-flex;align-items:center;background:var(--surface-2);border:1px solid var(--border);
  border-radius:var(--radius-pill);padding:4px 10px;color:var(--ivory-dim);font-family:var(--body);font-size:11.5px;}

/* responsive */
@media (max-width:980px){
  .ifg-title{font-size:30px;}
  .ifg-panel{width:340px;}
}
/* When the title + search + controls no longer fit on one line, wrap the search
   onto its own full-width line below (title + controls stay on the first line).
   Nothing overlaps — items reflow. */
@media (max-width:860px){
  .ifg-topbar{flex-wrap:wrap;}
  .ifg-header{max-width:none;}
  .ifg-toolbar{order:3;flex-basis:100%;margin-top:10px;}
}
@media (max-width:740px){
  .ifg-legend{display:none;}
  .ifg-panel{width:100%;height:62%;top:auto;bottom:0;border-left:none;border-top:1px solid var(--bronze-faint);
    transform:translateY(102%);box-shadow:0 -30px 60px rgba(0,0,0,.5);}
  .ifg-panel.is-open{transform:translateY(0);}
}

/* ---- loading / error states ---- */
.ifg-status{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:16px;text-align:center;padding:32px;}
.ifg-spinner{width:38px;height:38px;border-radius:50%;border:2px solid var(--bronze-faint);
  border-top-color:var(--bronze);animation:ifgSpin 0.9s linear infinite;}
.ifg-status-title{font-family:var(--display);font-size:22px;color:var(--ivory);margin:0;}
.ifg-status-text{font-family:var(--mono);font-size:12px;letter-spacing:.04em;color:var(--ivory-dim);margin:0;max-width:380px;}
.is-rtl .ifg-status-text{letter-spacing:normal;}
.ifg-retry{margin-top:6px;}

/* =========================================================================
   ADMIN / AUTH  (all additive — only renders for admins in Edit Mode)
   ========================================================================= */
.ifg-root{ --admin-accent:#c79a3a; --admin-accent-soft:rgba(199,154,58,.16); --admin-danger:#d9534f; --admin-danger-soft:rgba(217,83,79,.14); }

/* edit-mode toggle + primary buttons */
.ifg-btn-edit.is-on{border-color:var(--admin-accent);color:var(--admin-accent);background:var(--admin-accent-soft);}
.ifg-btn-edit.is-on svg{color:var(--admin-accent);}
.ifg-btn-primary{background:var(--admin-accent);border-color:var(--admin-accent);color:#fff;}
.ifg-btn-primary svg{color:#fff;}
.ifg-btn-primary:hover{filter:brightness(1.06);background:var(--admin-accent);}
.ifg-btn-primary:disabled{opacity:.55;cursor:default;}

/* floating admin toolbar (bottom-center) */
.ifg-admin-toolbar{position:absolute;bottom:24px;left:50%;transform:translateX(-50%);z-index:8;
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;max-width:94vw;
  padding:9px 12px;background:var(--surface);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);
  border:1px solid var(--admin-accent);border-radius:var(--radius);box-shadow:var(--shadow-2);}
.ifg-admin-badge{font-family:var(--mono);font-size:9px;letter-spacing:.16em;text-transform:uppercase;
  color:var(--admin-accent);border:1px solid var(--admin-accent);border-radius:var(--radius-pill);padding:3px 9px;}
.is-rtl .ifg-admin-badge{letter-spacing:.04em;}
.ifg-admin-btn{height:30px;}
.ifg-admin-danger:hover{border-color:var(--admin-danger);color:var(--admin-danger);}
.ifg-admin-danger:hover svg{color:var(--admin-danger);}
/* lift the overview button so it doesn't sit under the admin toolbar */
.ifg-root:has(.ifg-admin-toolbar) .ifg-overview-btn{bottom:78px;}

/* per-node hover edit affordance */
.ifg-node-edit{position:absolute;top:-9px;right:-9px;z-index:4;width:22px;height:22px;display:flex;
  align-items:center;justify-content:center;border-radius:50%;cursor:pointer;padding:0;
  background:var(--admin-accent);border:1px solid var(--admin-accent);color:#fff;box-shadow:var(--shadow-1);
  opacity:0;transform:scale(.7);transition:opacity .16s,transform .16s;pointer-events:none;}
.ifg-node-edit svg{color:#fff;}
.ifg-node:hover .ifg-node-edit,.ifg-node.is-hovered .ifg-node-edit,.ifg-node:focus-within .ifg-node-edit{
  opacity:1;transform:scale(1);pointer-events:auto;}
.is-rtl .ifg-node-edit{right:auto;left:-9px;}

/* detail-panel edit button + subtitle + content + cross-link bits */
.ifg-panel-actions{display:flex;align-items:center;gap:8px;}
.ifg-panel-edit{height:28px;padding:0 10px;border-color:var(--admin-accent);color:var(--admin-accent);background:var(--admin-accent-soft);}
.ifg-panel-edit svg{color:var(--admin-accent);}
.ifg-panel-subtitle{font-family:var(--body);font-size:13px;color:var(--ivory-dim);margin:-2px 0 6px;}
.ifg-content p{font-family:var(--body);font-size:13.5px;line-height:1.7;color:var(--ivory);margin:0 0 10px;}
/* cross-links are SECONDARY: faint dashed by default so they never read as a
   hierarchy/branch-ownership edge; emphasized only when an endpoint is active. */
.ifg-xlink{fill:none;stroke:var(--admin-accent);stroke-width:1.2;stroke-dasharray:3 6;opacity:.22;
  transition:opacity .2s,stroke-width .2s;}
.ifg-xlink-g.is-active .ifg-xlink{opacity:.85;stroke-width:1.6;}
.ifg-xlink-label{font-family:var(--mono);font-size:9px;fill:var(--admin-accent);opacity:.9;}

/* edit drawer reuses .ifg-panel; widen slightly for forms */
.ifg-edit-panel{width:420px;}
.ifg-edit-panel .ifg-panel-inner{padding-bottom:40px;}

/* forms (login modal + edit panels) */
.ifg-form{display:flex;flex-direction:column;gap:13px;}
.ifg-field{display:flex;flex-direction:column;gap:5px;flex:1;}
.ifg-field-row{display:flex;gap:11px;}
.ifg-field-label{font-family:var(--mono);font-size:9.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--ivory-dim);}
.is-rtl .ifg-field-label{letter-spacing:.02em;}
.ifg-input{width:100%;box-sizing:border-box;font-family:var(--body);font-size:13px;color:var(--ivory);
  background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius-sm);padding:8px 10px;
  transition:border-color .18s,box-shadow .18s;}
.ifg-input:focus{outline:none;border-color:var(--admin-accent);box-shadow:0 0 0 2px var(--admin-accent-soft);}
.ifg-textarea{resize:vertical;line-height:1.55;}
.ifg-mono{font-family:var(--mono);font-size:11.5px;}
.ifg-form-error{font-family:var(--mono);font-size:11px;color:var(--admin-danger);background:var(--admin-danger-soft);
  border:1px solid var(--admin-danger);border-radius:var(--radius-sm);padding:8px 10px;}
.ifg-form-submit{justify-content:center;height:var(--control-h);margin-top:4px;}

/* ---- bilingual editor: language tabs ---- */
.ifg-bi-tabs{display:flex;gap:4px;padding:3px;background:var(--surface-2);border:1px solid var(--border);
  border-radius:var(--radius-sm);margin-bottom:2px;}
.ifg-bi-tab{flex:1;font-family:var(--mono);font-size:11px;letter-spacing:.04em;color:var(--ivory-dim);
  background:transparent;border:0;border-radius:calc(var(--radius-sm) - 2px);padding:6px 8px;cursor:pointer;
  transition:background .16s,color .16s;}
.ifg-bi-tab:hover{color:var(--ivory);}
.ifg-bi-tab.is-active{background:var(--admin-accent-soft);color:var(--ivory);}
.ifg-bi-pane{display:flex;flex-direction:column;gap:12px;}
.ifg-bi-pane.is-rtl-pane{text-align:right;}
.ifg-bi-pane.is-ltr-pane{text-align:left;}
.ifg-bi-shared{display:flex;flex-direction:column;gap:12px;margin-top:6px;
  padding-top:12px;border-top:1px dashed var(--border);}

/* field label row carries the mic + translate tools on the trailing edge */
.ifg-bi-field .ifg-field-label{display:flex;align-items:center;justify-content:space-between;gap:8px;}
.ifg-bi-label-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ifg-bi-tools{display:inline-flex;align-items:center;gap:4px;flex:none;}

/* subtle inline icon buttons (mic + update-from-fa), matching the design system */
.ifg-mic,.ifg-bi-action{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;
  padding:0;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-2);
  color:var(--ivory-dim);cursor:pointer;transition:color .16s,border-color .16s,background .16s;}
.ifg-mic:hover,.ifg-bi-action:hover{color:var(--ivory);border-color:var(--admin-accent);}
.ifg-mic:disabled,.ifg-bi-action:disabled{opacity:.4;cursor:not-allowed;}
.ifg-mic.is-active{color:#fff;background:var(--admin-danger,#c0392b);border-color:var(--admin-danger,#c0392b);
  animation:ifg-mic-pulse 1.3s ease-in-out infinite;}
.ifg-mic.state-success{color:var(--admin-accent);border-color:var(--admin-accent);}
.ifg-mic.state-denied,.ifg-mic.state-error{color:var(--admin-danger,#c0392b);border-color:var(--admin-danger,#c0392b);}
@keyframes ifg-mic-pulse{0%,100%{box-shadow:0 0 0 0 var(--admin-danger-soft,rgba(192,57,43,.4));}50%{box-shadow:0 0 0 4px transparent;}}
.ifg-spin{animation:ifg-spin 1s linear infinite;}
@keyframes ifg-spin{to{transform:rotate(360deg);}}

/* auto / edited status chip on English fields */
.ifg-bi-chip{font-family:var(--mono);font-size:8.5px;letter-spacing:.08em;text-transform:uppercase;
  padding:2px 5px;border-radius:999px;border:1px solid var(--border);color:var(--ivory-dim);}
.ifg-bi-chip.is-auto{color:var(--admin-accent);border-color:var(--admin-accent);background:var(--admin-accent-soft);}
.ifg-bi-chip.is-manual{color:var(--ivory-dim);}

/* non-blocking translation warning (distinct from hard errors) */
.ifg-form-warn{font-family:var(--mono);font-size:11px;color:var(--ivory);background:var(--surface-2);
  border:1px solid var(--border-strong);border-radius:var(--radius-sm);padding:8px 10px;}

/* sign-in modal */
.ifg-modal-overlay{position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;
  background:rgba(0,0,0,.55);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);padding:20px;}
.ifg-modal{width:360px;max-width:100%;background:var(--surface);border:1px solid var(--border-strong);
  border-radius:var(--radius);box-shadow:var(--shadow-2);padding:22px;}
.ifg-modal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;}
.ifg-modal-title{font-family:var(--display);font-size:20px;color:var(--ivory);margin:0;}

@media (max-width:740px){
  .ifg-admin-toolbar{bottom:auto;top:auto;}
  .ifg-edit-panel{width:100%;}
}

`;
