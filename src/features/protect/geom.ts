/**
 * Redaction geometry shared by the editor, the raster painter and the PDF writer, so all three draw
 * overlays and overlay text in exactly the same place. Pure: no DOM.
 */
import type { Rect } from '../../core/types';
import { charWidths } from '../navigate/match';

/** Helvetica cap height (fraction of the font size); overlay text is centred on its capitals. */
const CAP = 0.718;

/** Grow text boxes slightly so accents, descenders and anti-aliased glyph edges are covered. */
export function padTextRect(r: Rect, page?: { w: number; h: number }): Rect {
  const py = Math.min(2, r.h * 0.1);
  // Character boxes are estimated (proportional widths), so allow a little extra sideways.
  const px = Math.min(2, Math.max(0.75, r.h * 0.12));
  let x = r.x - px, y = r.y - py, x2 = r.x + r.w + px, y2 = r.y + r.h + py;
  if (page) {
    x = Math.max(0, x);
    y = Math.max(0, y);
    x2 = Math.min(page.w, x2);
    y2 = Math.min(page.h, y2);
  }
  return round({ x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) });
}

export function round(r: Rect): Rect {
  const k = (v: number) => Math.round(v * 100) / 100;
  return { x: k(r.x), y: k(r.y), w: k(r.w), h: k(r.h) };
}

/** Drop degenerate rects. */
export function cleanRects(rects: Rect[]): Rect[] {
  return rects.filter((r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0.5 && r.h > 0.5).map(round);
}

export function unionOf(rects: Rect[]): Rect {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w);
    y2 = Math.max(y2, r.y + r.h);
  }
  if (!Number.isFinite(x1)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** True when `inner` lies inside the union of `rects` (sampled; rects are usually few). */
export function coveredBy(inner: Rect, rects: Rect[]): boolean {
  if (!rects.length) return false;
  const n = 6;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const x = inner.x + (inner.w * i) / n, y = inner.y + (inner.h * j) / n;
      if (!rects.some((r) => x >= r.x - 0.01 && x <= r.x + r.w + 0.01 && y >= r.y - 0.01 && y <= r.y + r.h + 0.01)) return false;
    }
  }
  return true;
}

export function hitRects(rects: Rect[], x: number, y: number, tol = 1): boolean {
  return rects.some((r) => x >= r.x - tol && x <= r.x + r.w + tol && y >= r.y - tol && y <= r.y + r.h + tol);
}

/** Width of `text` in Helvetica at 1 pt (same widths pdf-lib uses for ASCII). */
export function textWidth1(text: string): number {
  return charWidths(text).reduce((a, b) => a + b, 0) / 1000;
}

export interface OverlayFit {
  /** Font size in points. */
  size: number;
  /** Horizontal centre and baseline, page coordinates. */
  cx: number;
  baseline: number;
  /** Text width at `size`. */
  width: number;
}

/**
 * Auto-fit overlay text into a rect: as large as fits (max 70% of the height, 1.5 pt side margins),
 * centred, single line. Null when the text would be smaller than 3 pt.
 */
export function fitOverlay(text: string, r: Rect): OverlayFit | null {
  const t = text.trim();
  if (!t) return null;
  const w1 = textWidth1(t);
  if (w1 <= 0) return null;
  const margin = Math.min(1.5, r.w * 0.08);
  const size = Math.min(r.h * 0.7, (r.w - 2 * margin) / w1, 72);
  if (!(size >= 3)) return null;
  return { size, cx: r.x + r.w / 2, baseline: r.y + r.h / 2 + (CAP * size) / 2, width: w1 * size };
}

/** Readable text colour on a fill (white on dark fills, black on light ones). */
export function contrastColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#ffffff';
  const v = parseInt(m[1], 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin((v >> 16) & 255) + 0.7152 * lin((v >> 8) & 255) + 0.0722 * lin(v & 255);
  return L > 0.4 ? '#000000' : '#ffffff';
}

export function sanitizeColor(c: unknown, fallback = '#000000'): string {
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : fallback;
}

/** Device-pixel box of a rect at `scale`, grown outwards to whole pixels (no half-covered glyph edges). */
export function pixelBox(r: Rect, scale: number): { x: number; y: number; w: number; h: number } {
  const x0 = Math.floor(r.x * scale), y0 = Math.floor(r.y * scale);
  const x1 = Math.ceil((r.x + r.w) * scale), y1 = Math.ceil((r.y + r.h) * scale);
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}
