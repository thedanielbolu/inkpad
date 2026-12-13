/**
 * Pure geometry for Fill & Sign objects (no DOM, no pdf-lib).
 *
 * All values are page display coordinates at scale 1 (points, origin top-left, y down), see core/types.ts.
 *
 * Content rotation (`rot`): when the user has rotated a page (Page.rotate), new fill & sign content is
 * created counter-rotated so it looks upright on screen. `rot` is the clockwise rotation of the content
 * inside page display space (0, 90, 180 or 270). An object's x/y/w/h is always the axis-aligned box the
 * rotated content covers, so the generic move/select/hit-test logic of the viewer keeps working.
 */

export type Rot = 0 | 90 | 180 | 270;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Pt {
  x: number;
  y: number;
}

const COS: Record<Rot, number> = { 0: 1, 90: 0, 180: -1, 270: 0 };
const SIN: Record<Rot, number> = { 0: 0, 90: 1, 180: 0, 270: -1 };

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Any angle (degrees, possibly negative or a string) → nearest quarter turn in 0..270. */
export function normRot(r: unknown): Rot {
  const n = Number(r);
  if (!Number.isFinite(n)) return 0;
  return ((((Math.round(n / 90) * 90) % 360) + 360) % 360) as Rot;
}

/** Content rotation that makes new content appear upright on a page the user rotated clockwise by `pageRotate`. */
export function uprightRot(pageRotate: number): Rot {
  return normRot(360 - normRot(pageRotate));
}

/** Rotate a vector clockwise (as seen on screen, y down) by a quarter-turn multiple. Exact (no float drift). */
export function rotateVec(rot: Rot, u: number, v: number): Pt {
  const c = COS[rot] ?? 1;
  const s = SIN[rot] ?? 0;
  return { x: u * c - v * s + 0, y: u * s + v * c + 0 };
}

/** Unrotated content size for a box (width and height swap for quarter turns). */
export function contentSize(box: { w: number; h: number }, rot: Rot): { w: number; h: number } {
  return rot % 180 ? { w: box.h, h: box.w } : { w: box.w, h: box.h };
}

/** Box size covering content of size cw × ch rotated by `rot`. */
export function boxSize(cw: number, ch: number, rot: Rot): { w: number; h: number } {
  return rot % 180 ? { w: ch, h: cw } : { w: cw, h: ch };
}

/**
 * A point of the unrotated content (u,v from the content's own top-left, y down) → display point,
 * for content rotated by `rot` about the centre of `box`.
 */
export function contentToDisplay(box: Box, rot: Rot, u: number, v: number): Pt {
  const c = contentSize(box, rot);
  const d = rotateVec(rot, u - c.w / 2, v - c.h / 2);
  return { x: box.x + box.w / 2 + d.x, y: box.y + box.h / 2 + d.y };
}

/** A content point (u,v) → display point, for content whose origin (its own top-left) sits at `anchor`. */
export function anchorToDisplay(anchor: Pt, rot: Rot, u: number, v: number): Pt {
  const d = rotateVec(rot, u, v);
  return { x: anchor.x + d.x, y: anchor.y + d.y };
}

/** Axis-aligned box covered by content of size cw × ch whose origin sits at `anchor`. */
export function boxForAnchor(anchor: Pt, rot: Rot, cw: number, ch: number): Box {
  const pts = [anchorToDisplay(anchor, rot, 0, 0), anchorToDisplay(anchor, rot, cw, 0), anchorToDisplay(anchor, rot, 0, ch), anchorToDisplay(anchor, rot, cw, ch)];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Where the content origin of a box lies on the page. */
export function anchorOfBox(box: Box, rot: Rot): Pt {
  return contentToDisplay(box, rot, 0, 0);
}

export function centeredBox(cx: number, cy: number, w: number, h: number): Box {
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** Move a box so it lies inside the page (centred when it is larger than the page). */
export function clampBox(b: Box, pageW: number, pageH: number): Box {
  const x = b.w >= pageW ? (pageW - b.w) / 2 : clamp(b.x, 0, pageW - b.w);
  const y = b.h >= pageH ? (pageH - b.h) / 2 : clamp(b.y, 0, pageH - b.h);
  return { x, y, w: b.w, h: b.h };
}

/**
 * Default size (unrotated) for a placed signature or initials image with the given aspect (w/h).
 * Signatures default to ~150 pt wide, initials ~64 pt; very tall images are capped in height.
 * `limitW/limitH` (content orientation) keep it within the page.
 */
export function defaultSigSize(aspect: number, kind: 'signature' | 'initials', limitW = Infinity, limitH = Infinity): { w: number; h: number } {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 3;
  const maxW = kind === 'initials' ? 64 : 150;
  const maxH = kind === 'initials' ? 40 : 60;
  let w = maxW;
  let h = w / a;
  if (h > maxH) {
    h = maxH;
    w = h * a;
  }
  const k = Math.min(1, (limitW * 0.9) / w, (limitH * 0.9) / h);
  return { w: w * k, h: h * k };
}

/** Rectangle dragged from (x0,y0) to (x1,y1) with a fixed aspect (w/h), growing in the drag direction. */
export function dragAspectBox(x0: number, y0: number, x1: number, y1: number, aspect: number): Box {
  let w = Math.abs(x1 - x0);
  let h = Math.abs(y1 - y0);
  if (w / Math.max(h, 1e-9) > aspect) h = w / aspect;
  else w = h * aspect;
  return { x: x1 < x0 ? x0 - w : x0, y: y1 < y0 ? y0 - h : y0, w, h };
}

/** Free rectangle dragged between two points. */
export function dragBox(x0: number, y0: number, x1: number, y1: number): Box {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

/** Resize a box by one of its corners; the opposite corner stays fixed. */
export function resizeCorner(box: Box, handle: string, x: number, y: number, keepAspect: boolean, min = 4): Box {
  const west = handle.includes('w');
  const north = handle.includes('n');
  const ax = west ? box.x + box.w : box.x;
  const ay = north ? box.y + box.h : box.y;
  let w = Math.max(min, west ? ax - x : x - ax);
  let h = Math.max(min, north ? ay - y : y - ay);
  if (keepAspect && box.w > 0 && box.h > 0) {
    const r = box.w / box.h;
    if (w / h > r) h = w / r;
    else w = h * r;
  }
  return { x: west ? ax - w : ax, y: north ? ay - h : ay, w, h };
}

/** Resize a box along one axis by an edge handle (n, s, e or w); the opposite edge stays fixed. */
export function resizeEdge(box: Box, handle: 'n' | 's' | 'e' | 'w', x: number, y: number, min = 4): Box {
  switch (handle) {
    case 'e':
      return { ...box, w: Math.max(min, x - box.x) };
    case 'w': {
      const r = box.x + box.w;
      const w = Math.max(min, r - x);
      return { ...box, x: r - w, w };
    }
    case 's':
      return { ...box, h: Math.max(min, y - box.y) };
    case 'n': {
      const b = box.y + box.h;
      const h = Math.max(min, b - y);
      return { ...box, y: b - h, h };
    }
  }
}

// ------------------------------------------------------------------ text sizes

export const SIZE_STEPS = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 60, 72];

/** Next font size up (dir 1) or down (dir -1) on the standard ladder. */
export function stepSize(cur: number, dir: 1 | -1): number {
  const c = Number.isFinite(cur) ? cur : 12;
  if (dir > 0) return SIZE_STEPS.find((s) => s > c + 0.01) ?? Math.min(144, Math.round(c * 1.2));
  for (let i = SIZE_STEPS.length - 1; i >= 0; i--) if (SIZE_STEPS[i] < c - 0.01) return SIZE_STEPS[i];
  return Math.max(4, Math.round(c * 0.8 * 10) / 10);
}

// ------------------------------------------------------------------ marks

export type MarkKind = 'check' | 'cross' | 'dot' | 'circle' | 'line';
export const MARK_KINDS: MarkKind[] = ['check', 'cross', 'circle', 'line', 'dot'];

/** Default unrotated content size of a mark for a nominal size `s` (points). */
export function markContentSize(kind: MarkKind, s: number): { w: number; h: number } {
  const n = clamp(Number.isFinite(s) ? s : 14, 2, 400);
  switch (kind) {
    case 'dot':
      return { w: n * 0.45, h: n * 0.45 };
    case 'circle':
      return { w: n * 2.6, h: n * 1.6 };
    case 'line':
      return { w: n * 4, h: Math.max(4, n * 0.4) };
    default:
      return { w: n, h: n };
  }
}

/** Default stroke width for a mark of nominal size `s`. Dots are filled (0). */
export function markLineWidth(kind: MarkKind, s: number): number {
  const n = clamp(Number.isFinite(s) ? s : 14, 2, 400);
  switch (kind) {
    case 'dot':
      return 0;
    case 'circle':
      return round2(Math.max(1, n * 0.09));
    case 'line':
      return round2(Math.max(1, n * 0.1));
    default:
      return round2(Math.max(1, n * 0.14));
  }
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export interface MarkShape {
  /** Open polylines (stroked with round caps and joins). */
  polylines: [number, number][][];
  /** Ellipse inscribed in this rect (stroked, or filled when `fill`). */
  ellipse?: Box;
  fill: boolean;
  /** Effective stroke width (clamped so the stroke fits the box). */
  lineWidth: number;
}

/** Geometry of a mark inside its unrotated content box (cw × ch), inset so strokes stay inside the box. */
export function markShape(kind: MarkKind, cw: number, ch: number, lineWidth: number): MarkShape {
  const lw = kind === 'dot' ? 0 : clamp(lineWidth || 1, 0.25, Math.max(0.25, Math.min(cw, ch) / 2.5));
  const i = lw / 2;
  const X = (f: number) => i + f * Math.max(0, cw - 2 * i);
  const Y = (f: number) => i + f * Math.max(0, ch - 2 * i);
  switch (kind) {
    case 'check':
      return { polylines: [[[X(0.06), Y(0.56)], [X(0.38), Y(0.9)], [X(0.96), Y(0.1)]]], fill: false, lineWidth: lw };
    case 'cross':
      return { polylines: [[[X(0.1), Y(0.1)], [X(0.9), Y(0.9)]], [[X(0.9), Y(0.1)], [X(0.1), Y(0.9)]]], fill: false, lineWidth: lw };
    case 'line':
      return { polylines: [[[i, ch / 2], [Math.max(i, cw - i), ch / 2]]], fill: false, lineWidth: lw };
    case 'circle':
      return { polylines: [], ellipse: { x: i, y: i, w: Math.max(0, cw - lw), h: Math.max(0, ch - lw) }, fill: false, lineWidth: lw };
    case 'dot':
    default:
      return { polylines: [], ellipse: { x: 0, y: 0, w: cw, h: ch }, fill: true, lineWidth: 0 };
  }
}

/** Map a rect of unrotated content to the display box it covers. */
export function contentRectToDisplay(box: Box, rot: Rot, r: Box): Box {
  const a = contentToDisplay(box, rot, r.x, r.y);
  const b = contentToDisplay(box, rot, r.x + r.w, r.y + r.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}
