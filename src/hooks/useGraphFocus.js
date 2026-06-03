import { useState, useCallback } from "react";

/**
 * Camera (pan/zoom) controller for the fixed-size SVG stage.
 *
 * The canvas is a fixed `canvasW × canvasH` coordinate space that gets
 * transformed into the viewport via `translate(x, y) scale(scale)`. This hook
 * owns that transform and exposes two operations using the stage's existing
 * camera math (no external graph/zoom library involved):
 *
 *   - fit()             → overview: scale the whole canvas to fit the viewport
 *   - focusOn(cx,cy,f)  → center canvas point (cx,cy) and zoom in by factor f
 *
 * `view` = { scale, x, y, fitted }. `fitted` flips true once a real size has
 * been measured, so the stage can stay hidden until the first layout pass.
 */
/* Fixed UI overlays the graph must not be framed behind (desktop):
   - the bottom-center Edit toolbar (only while editing)
   - the bottom-corner Legend (wide screens) */
const EDIT_TOOLBAR_INSET = 96;  // bottom — edit-mode admin toolbar
const LEGEND_INSET = 152;       // bottom — legend box (wide screens only)
const MIN_ZOOM = 0.25, MAX_ZOOM = 3; // manual zoom bounds

export function useGraphFocus(stageRef, canvasW, canvasH, topInset = 0) {
  const [view, setView] = useState({ scale: 1, x: 0, y: 0, fitted: false });

  /* Reserve vertical space at the top (for the search/filter toolbar) only on
     wide layouts — below the mobile breakpoint the toolbar sits at the bottom,
     so the graph gets the full height. */
  const insetFor = useCallback((w) => (w > 740 ? topInset : 0), [topInset]);

  /* Scale at which the whole canvas fits the *usable* area (height minus inset). */
  const baseScale = useCallback(
    (w, h, inset) => Math.min(w / canvasW, (h - inset) / canvasH) * 0.96,
    [canvasW, canvasH]
  );

  /* Detail-panel footprint (mirrors the panel CSS breakpoints). Used by both the
     focus framing and the overview fit so the graph is never centered behind it. */
  const panelInsets = useCallback((w, h) => {
    if (w <= 740) return { right: 0, bottom: Math.round(h * 0.62) }; // bottom sheet
    return { right: w <= 980 ? 340 : 380, bottom: 0 };               // right drawer
  }, []);

  /* The SAFE rectangle (in viewport px) the graph may occupy, excluding fixed UI:
     top search/filter toolbar, the right detail panel (when `panel`), the bottom
     edit toolbar (when `editMode`) and the bottom legend (when `legend`). All
     viewport-dependent so it adapts to RTL/LTR (the panel is right-anchored in
     both) and the mobile layout. Deterministic — same flags + size ⇒ same rect. */
  const safeInsets = useCallback((w, h, flags = {}) => {
    const mobile = w <= 740;
    const p = flags.panel ? panelInsets(w, h) : { right: 0, bottom: 0 };
    const editBottom = (flags.editMode && !mobile) ? EDIT_TOOLBAR_INSET : 0;
    const legendBottom = (flags.legend && !mobile) ? LEGEND_INSET : 0;
    return {
      top: insetFor(w),
      right: p.right,
      left: 0,
      bottom: Math.max(p.bottom, editBottom, legendBottom),
    };
  }, [insetFor, panelInsets]);

  /* Overview fit. Frames the UNION of the fixed canvas box and the actual
     bounding box of the currently-visible nodes (passed as `content`) INSIDE the
     safe rectangle, so a deeply-expanded sub-tree still fits fully on screen and
     never lands behind the toolbar / panel / edit toolbar / legend.
     `opts`: { pad, panel, editMode, legend } — the flags pick which overlays to
     reserve space for (see safeInsets). */
  const fit = useCallback((content, opts = {}) => {
    const el = stageRef.current;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    const pad = opts.pad ?? 56; // a little extra so node LABELS stay on-screen too
    const ins = safeInsets(w, h, opts);
    let minX = 0, minY = 0, maxX = canvasW, maxY = canvasH;
    if (content && Number.isFinite(content.minX)) {
      minX = Math.min(minX, content.minX - pad); minY = Math.min(minY, content.minY - pad);
      maxX = Math.max(maxX, content.maxX + pad); maxY = Math.max(maxY, content.maxY + pad);
    }
    const bw = maxX - minX, bh = maxY - minY;
    const usableW = Math.max(80, w - ins.left - ins.right);
    const usableH = Math.max(80, h - ins.top - ins.bottom);
    const scale = Math.min(usableW / bw, usableH / bh) * 0.96;
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    setView({
      scale,
      x: ins.left + usableW / 2 - cx * scale,
      y: ins.top + usableH / 2 - cy * scale,
      fitted: true,
    });
  }, [stageRef, canvasW, canvasH, safeInsets]);

  const focusOn = useCallback((cx, cy, factor = 1.7) => {
    const el = stageRef.current;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    const inset = insetFor(w);
    const scale = baseScale(w, h, inset) * factor;
    setView({
      scale,
      x: w / 2 - cx * scale,
      y: inset + (h - inset) / 2 - cy * scale, // center within the usable area
      fitted: true,
    });
  }, [stageRef, baseScale, insetFor]);

  /* Frame a whole region (a node + its children) so it sits fully on screen,
     inside the area left clear by the toolbar (top) and the open detail panel
     (right on desktop / bottom on mobile). Scale is clamped between the overview
     scale (never zoom out past it) and maxFactor × overview (so a single leaf
     node still zooms in nicely). This is what keeps an expanded sub-branch —
     e.g. Investor's children — fully on screen and never hidden by the panel. */
  const focusRegion = useCallback((box, { maxFactor = 1.7, pad = 120 } = {}) => {
    const el = stageRef.current;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    const inset = insetFor(w);
    const panel = panelInsets(w, h);
    const usableW = w - panel.right;
    const usableH = h - inset - panel.bottom;
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    const bw = (box.maxX - box.minX) + pad * 2;
    const bh = (box.maxY - box.minY) + pad * 2;
    const base = baseScale(w, h, inset);
    const fitScale = Math.min(usableW / bw, usableH / bh);
    const scale = Math.max(base, Math.min(fitScale, base * maxFactor));
    setView({
      scale,
      x: usableW / 2 - cx * scale,            // center within the clear (left) area
      y: inset + usableH / 2 - cy * scale,    // center within the clear (upper) area
      fitted: true,
    });
  }, [stageRef, baseScale, insetFor, panelInsets]);

  /* ---- manual zoom / pan (user camera controls) ---- */
  /* Zoom by `factor`, keeping the canvas point under (clientX, clientY) fixed —
     so wheel/buttons zoom toward the cursor, not just the screen center. Bounded
     to [MIN_ZOOM, MAX_ZOOM]. */
  const zoomAt = useCallback((factor, clientX, clientY) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sx = clientX - rect.left, sy = clientY - rect.top;
    setView((v) => {
      const ns = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.scale * factor));
      if (ns === v.scale) return v;
      const canvasX = (sx - v.x) / v.scale, canvasY = (sy - v.y) / v.scale;
      return { ...v, scale: ns, x: sx - canvasX * ns, y: sy - canvasY * ns, fitted: true };
    });
  }, [stageRef]);

  /* Zoom around the viewport center (used by the +/- buttons). */
  const zoomByCenter = useCallback((factor) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }, [stageRef, zoomAt]);

  /* Translate the viewport (drag-to-pan). */
  const panBy = useCallback((dx, dy) => {
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  }, []);

  return { view, setView, fit, focusOn, focusRegion, zoomAt, zoomByCenter, panBy, MIN_ZOOM, MAX_ZOOM };
}
