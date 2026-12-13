/**
 * Text markup geometry shared by the editor (SVG) and the PDF writer, so both draw the same lines.
 * Pure: no DOM.
 */
import type { Rect } from '../../core/types';
import type { MarkupKind } from './model';

/** Stroke width of underline / strike-out / squiggly for a text line box. */
export function lineWidthFor(r: Rect): number {
  return Math.min(3, Math.max(0.6, r.h * 0.07));
}

/** Polylines (display coordinates) drawn for one line box of a line-type markup. */
export function markupPolylines(kind: MarkupKind, r: Rect): number[][][] {
  const x1 = r.x, x2 = r.x + r.w;
  if (kind === 'underline') {
    const y = r.y + r.h * 0.9;
    return [[[x1, y], [x2, y]]];
  }
  if (kind === 'strikeout') {
    const y = r.y + r.h * 0.55;
    return [[[x1, y], [x2, y]]];
  }
  if (kind === 'squiggly') {
    const amp = Math.max(0.6, r.h * 0.06);
    const step = Math.max(1.5, r.h * 0.12);
    const base = r.y + r.h * 0.9;
    const pts: number[][] = [];
    let up = true;
    for (let x = x1; x < x2; x += step) {
      pts.push([x, base + (up ? -amp : amp)]);
      up = !up;
    }
    pts.push([x2, base + (up ? -amp : amp)]);
    return [pts];
  }
  return [];
}

/** Bounding box of rects. */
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

/** True when (x, y) lies in one of the rects (with a small tolerance). */
export function hitRects(rects: Rect[], x: number, y: number, tol = 1): boolean {
  return rects.some((r) => x >= r.x - tol && x <= r.x + r.w + tol && y >= r.y - tol && y <= r.y + r.h + tol);
}

/** Clean up selection rects: drop tiny boxes, round to 0.01 pt. */
export function cleanRects(rects: Rect[]): Rect[] {
  const k = (v: number) => Math.round(v * 100) / 100;
  return rects.filter((r) => r.w > 0.5 && r.h > 0.5).map((r) => ({ x: k(r.x), y: k(r.y), w: k(r.w), h: k(r.h) }));
}
