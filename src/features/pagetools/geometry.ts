/**
 * Pure geometry for page decorations and crops (no DOM, no pdf-lib).
 *
 * Decorations (watermark, header & footer, Bates) are laid out in the "viewed frame": the visible
 * box of the page (its crop, or the whole page) as the user sees it, i.e. with the user's extra
 * rotation (`Page.rotate`) applied. That keeps headers at the top and text upright however the
 * page is rotated. The viewed frame maps to page display coordinates with a quarter-turn
 * transform; display coordinates map to PDF space with the export context's `toPdf`.
 */
import type { Rect } from '../../core/types';

export type QuarterTurn = 0 | 90 | 180 | 270;

export const normRot = (r: number): QuarterTurn => ((((Math.round(r / 90) * 90) % 360) + 360) % 360) as QuarterTurn;

export interface Frame {
  /** Visible box in display coordinates (crop or whole page). */
  box: Rect;
  /** User rotation (clockwise) applied on top of display coordinates. */
  rot: QuarterTurn;
  /** Size of the box as viewed (after rotation). */
  W: number;
  H: number;
}

export function makeFrame(box: Rect, rot: number): Frame {
  const r = normRot(rot);
  const swap = r === 90 || r === 270;
  return { box, rot: r, W: swap ? box.h : box.w, H: swap ? box.w : box.h };
}

/** Viewed-frame point (u right, v down) -> display coordinates. */
export function viewedToDisplay(f: Frame, u: number, v: number): { x: number; y: number } {
  const { x, y, w, h } = f.box;
  switch (f.rot) {
    case 90: return { x: x + v, y: y + h - u };
    case 180: return { x: x + w - u, y: y + h - v };
    case 270: return { x: x + w - v, y: y + u };
    default: return { x: x + u, y: y + v };
  }
}

/** Display coordinates -> viewed-frame point. */
export function displayToViewed(f: Frame, x: number, y: number): { u: number; v: number } {
  const dx = x - f.box.x, dy = y - f.box.y;
  const { w, h } = f.box;
  switch (f.rot) {
    case 90: return { u: h - dy, v: dx };
    case 180: return { u: w - dx, v: h - dy };
    case 270: return { u: dy, v: w - dx };
    default: return { u: dx, v: dy };
  }
}

/** Viewed rect -> display rect (quarter turns map rects to rects). */
export function viewedRectToDisplay(f: Frame, r: Rect): Rect {
  const a = viewedToDisplay(f, r.x, r.y);
  const b = viewedToDisplay(f, r.x + r.w, r.y + r.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/**
 * CSS for an element that hosts viewed-frame content inside the (unrotated) page box of a page
 * view: position it at the box and counter-rotate it so its children are laid out in the viewed
 * frame. `scale` is CSS px per point.
 */
export function frameCss(f: Frame, scale: number) {
  const bw = f.box.w * scale, bh = f.box.h * scale;
  const m: Record<QuarterTurn, string> = {
    0: 'none',
    90: `matrix(0, -1, 1, 0, 0, ${bh})`,
    180: `matrix(-1, 0, 0, -1, ${bw}, ${bh})`,
    270: `matrix(0, 1, -1, 0, ${bw}, 0)`,
  };
  return { left: f.box.x * scale, top: f.box.y * scale, width: f.W * scale, height: f.H * scale, transform: m[f.rot] };
}

/** Bounding box of a w×h box rotated by `deg`. */
export function rotatedExtent(w: number, h: number, deg: number) {
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  return { w: w * c + h * s, h: w * s + h * c };
}

/** Rotate a vector (y down) counter-clockwise as seen on screen by `deg`. */
export function rotateVec(x: number, y: number, deg: number): { x: number; y: number } {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return { x: x * c + y * s, y: -x * s + y * c };
}

export type GridPos = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';
export const GRID: GridPos[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
export const GRID_LABEL: Record<GridPos, string> = {
  tl: 'Top left', tc: 'Top center', tr: 'Top right',
  ml: 'Middle left', mc: 'Center', mr: 'Middle right',
  bl: 'Bottom left', bc: 'Bottom center', br: 'Bottom right',
};

/**
 * Centre of a bw×bh box placed on a 3×3 grid of a W×H frame. Edge positions sit flush with the
 * edge; `dx`/`dy` move the box inwards from that edge (right/down for centered positions).
 */
export function placeOnGrid(pos: GridPos, W: number, H: number, bw: number, bh: number, dx = 0, dy = 0) {
  const col = pos[1], row = pos[0];
  const cx = col === 'l' ? bw / 2 + dx : col === 'r' ? W - bw / 2 - dx : W / 2 + dx;
  const cy = row === 't' ? bh / 2 + dy : row === 'b' ? H - bh / 2 - dy : H / 2 + dy;
  return { cx, cy };
}

/** Diagonal angle (degrees, rising left to right) of a W×H frame. */
export const diagonalAngle = (W: number, H: number) => (Math.atan2(H, W) * 180) / Math.PI;

// ---------------------------------------------------------------- crop math

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const MIN_CROP = 18;

/**
 * Crop rect (display coordinates) that removes `m` (points, as the page is viewed with its user
 * rotation) from a w×h page. Null when nothing would be left.
 */
export function cropFromMargins(w: number, h: number, rot: number, m: Margins): Rect | null {
  const f = makeFrame({ x: 0, y: 0, w, h }, rot);
  const vr = { x: m.left, y: m.top, w: f.W - m.left - m.right, h: f.H - m.top - m.bottom };
  if (vr.w < MIN_CROP || vr.h < MIN_CROP || m.left < 0 || m.top < 0 || m.right < 0 || m.bottom < 0) return null;
  return roundRect(viewedRectToDisplay(f, vr));
}

/** Margins (as viewed) of a crop rect on a w×h page. */
export function marginsFromCrop(w: number, h: number, rot: number, crop: Rect | undefined | null): Margins {
  if (!crop) return { top: 0, right: 0, bottom: 0, left: 0 };
  const f = makeFrame({ x: 0, y: 0, w, h }, rot);
  const a = displayToViewed(f, crop.x, crop.y);
  const b = displayToViewed(f, crop.x + crop.w, crop.y + crop.h);
  const u0 = Math.min(a.u, b.u), u1 = Math.max(a.u, b.u), v0 = Math.min(a.v, b.v), v1 = Math.max(a.v, b.v);
  const r = (n: number) => Math.max(0, Math.round(n * 100) / 100);
  return { top: r(v0), left: r(u0), right: r(f.W - u1), bottom: r(f.H - v1) };
}

/** Clamp a rect to a w×h page; null when too small. */
export function clampCrop(r: Rect, w: number, h: number): Rect | null {
  const x0 = Math.max(0, Math.min(r.x, r.x + r.w)), y0 = Math.max(0, Math.min(r.y, r.y + r.h));
  const x1 = Math.min(w, Math.max(r.x, r.x + r.w)), y1 = Math.min(h, Math.max(r.y, r.y + r.h));
  if (x1 - x0 < MIN_CROP || y1 - y0 < MIN_CROP) return null;
  return roundRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}

/** True when a crop leaves the whole page visible (so it can be dropped). */
export const isFullPage = (r: Rect, w: number, h: number) => r.x <= 0.01 && r.y <= 0.01 && r.x + r.w >= w - 0.01 && r.y + r.h >= h - 0.01;

const roundRect = (r: Rect): Rect => {
  const q = (n: number) => Math.round(n * 1000) / 1000;
  return { x: q(r.x), y: q(r.y), w: q(r.w), h: q(r.h) };
};

/**
 * Bounding box (pixels) of the non-white content in RGBA pixel data. A pixel counts as content
 * when any channel is darker than `threshold` and it is not transparent. Null for a blank page.
 */
export function contentBounds(data: Uint8ClampedArray | Uint8Array, width: number, height: number, threshold = 240) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    let row = y * width * 4;
    for (let x = 0; x < width; x++, row += 4) {
      if (data[row + 3] < 16) continue;
      if (data[row] < threshold || data[row + 1] < threshold || data[row + 2] < threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Content bounds in pixels -> crop rect in points, with padding, clamped to the page. */
export function boundsToCrop(px: Rect, scale: number, w: number, h: number, pad = 4): Rect | null {
  return clampCrop({ x: px.x / scale - pad, y: px.y / scale - pad, w: px.w / scale + 2 * pad, h: px.h / scale + 2 * pad }, w, h);
}

// ---------------------------------------------------------------- units

export type Unit = 'in' | 'mm' | 'pt';
export const UNIT_PT: Record<Unit, number> = { in: 72, mm: 72 / 25.4, pt: 1 };
export const normUnit = (u: unknown): Unit => (u === 'mm' || u === 'pt' ? u : 'in');
export const toUnit = (pt: number, u: Unit) => {
  const v = pt / UNIT_PT[u];
  const d = u === 'in' ? 100 : 10;
  return Math.round(v * d) / d;
};
export const fromUnit = (v: number, u: Unit) => v * UNIT_PT[u];
export const unitStep = (u: Unit) => (u === 'in' ? 0.05 : u === 'mm' ? 1 : 1);
