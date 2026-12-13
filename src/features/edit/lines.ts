/** Grouping pdf.js text items into editable lines, and colour sampling from the page canvas. Pure helpers. */
import type { FontFamily } from '../../core/export';
import type { Rect, TextItem } from '../../core/types';

export interface TextLine extends Rect {
  text: string;
  items: TextItem[];
  /** Font size of the dominant item. */
  size: number;
}

export interface PageLines {
  lines: TextLine[];
  /** Rough boxes of rotated text (not editable). */
  rotated: Rect[];
}

const isHorizontal = (it: TextItem) => Math.abs(it.angle || 0) < 0.01;

/** Rough display bounding box of a rotated item. */
export function rotatedBox(it: TextItem): Rect {
  const c = Math.cos(it.angle), s = Math.sin(it.angle);
  const ax = c * it.w, ay = s * it.w, px = -s * it.h, py = c * it.h;
  const xs = [0, ax, px, ax + px, -px, ax - px].map((v) => it.x + v);
  const ys = [0, ay, py, ay + py, -py, ay - py].map((v) => it.y + v);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Group text items (reading order, as pdf.js returns them) into horizontal lines. */
export function groupLines(items: TextItem[]): PageLines {
  const lines: TextLine[] = [];
  const rotated: Rect[] = [];
  let cur: TextLine | null = null;
  for (const it of items) {
    if (!it.str) continue;
    if (!isHorizontal(it)) {
      rotated.push(rotatedBox(it));
      cur = null;
      continue;
    }
    if (!it.str.trim()) {
      if (cur && !cur.text.endsWith(' ')) cur.text += ' ';
      if (it.eol) cur = null;
      continue;
    }
    const size = it.fontSize || it.h || 1;
    if (cur) {
      const cy = cur.y + cur.h / 2, iy = it.y + it.h / 2;
      const gap = it.x - (cur.x + cur.w);
      const ratio = size / cur.size;
      const same = Math.abs(cy - iy) < Math.min(cur.size, size) * 0.5 && gap > -size * 0.5 && gap < size * 1.5 && ratio < 1.6 && ratio > 1 / 1.6;
      if (same) {
        const space = gap > size * 0.15 && !cur.text.endsWith(' ') && !it.str.startsWith(' ');
        cur.text += (space ? ' ' : '') + it.str;
        const x2 = Math.max(cur.x + cur.w, it.x + it.w), y2 = Math.max(cur.y + cur.h, it.y + it.h);
        cur.x = Math.min(cur.x, it.x);
        cur.y = Math.min(cur.y, it.y);
        cur.w = x2 - cur.x;
        cur.h = y2 - cur.y;
        cur.items.push(it);
        if (it.str.trim().length > (cur.items[0]?.str.trim().length ?? 0)) cur.size = size;
        if (it.eol) cur = null;
        continue;
      }
    }
    cur = { x: it.x, y: it.y, w: it.w, h: it.h, text: it.str, items: [it], size };
    lines.push(cur);
    if (it.eol) cur = null;
  }
  for (const l of lines) l.text = l.text.trim();
  return { lines: lines.filter((l) => l.text && l.w > 0 && l.h > 0), rotated };
}

const inRect = (r: Rect, x: number, y: number, pad = 1) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;

/** The line under a point (smallest if several overlap). */
export function lineAt(p: PageLines, x: number, y: number): TextLine | null {
  let best: TextLine | null = null;
  for (const l of p.lines) if (inRect(l, x, y) && (!best || l.w * l.h < best.w * best.h)) best = l;
  return best;
}

export const rotatedAt = (p: PageLines, x: number, y: number) => p.rotated.some((r) => inRect(r, x, y, 0));

/** The item that best represents a line's font (longest text). */
export const mainItem = (l: TextLine) => l.items.reduce((a, b) => (b.str.trim().length > a.str.trim().length ? b : a), l.items[0]);

/** Map a PDF font name / CSS family to a standard family plus bold / italic flags. */
export function guessFont(name: string, cssFamily: string, flags: { bold?: boolean; italic?: boolean; black?: boolean } = {}): { family: FontFamily; bold: boolean; italic: boolean } {
  const n = name.replace(/^[A-Z]{6}\+/, '');
  let family: FontFamily = 'helvetica';
  if (/courier|mono|consol|menlo|typewriter|inconsolata/i.test(n) || /monospace/i.test(cssFamily)) family = 'courier';
  else if (/sans|arial|helvet|verdana|tahoma|calibri|segoe|roboto|inter\b|open ?sans|lato|gothic/i.test(n)) family = 'helvetica';
  else if (/serif|times|georgia|garamond|roman|minion|cambria|palatino|antiqua|baskerville|bodoni|caslon|didot|book/i.test(n)) family = 'times';
  else if (/(^|[^-])serif/i.test(cssFamily) && !/sans-serif/i.test(cssFamily)) family = 'times';
  const bold = !!(flags.bold || flags.black) || /bold|black|heavy|semibold|demi|[-,]bd\b|w[6-9]\b/i.test(n);
  const italic = !!flags.italic || /italic|oblique|[-,]it\b/i.test(n);
  return { family, bold, italic };
}

// ------------------------------------------------------------------ colours

const hex2 = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
export const rgbHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/**
 * Background (most common colour) and text colour (pixels farthest from the background) inside
 * `inner` (pixel rect, local to the RGBA buffer of width `W`, height `H`).
 */
export function analyseColors(data: Uint8ClampedArray, W: number, H: number, inner: { x0: number; y0: number; x1: number; y1: number }) {
  const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 60000)));
  const hist = new Map<number, number[]>();
  const px: number[] = [];
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 4;
      const a = data[i + 3] / 255;
      // Transparent canvas = white page.
      const r = data[i] * a + 255 * (1 - a), g = data[i + 1] * a + 255 * (1 - a), b = data[i + 2] * a + 255 * (1 - a);
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const e = hist.get(key);
      if (e) {
        e[0]++;
        e[1] += r;
        e[2] += g;
        e[3] += b;
      } else hist.set(key, [1, r, g, b]);
      if (x >= inner.x0 && x < inner.x1 && y >= inner.y0 && y < inner.y1) px.push(r, g, b);
    }
  }
  let top: number[] = [1, 255, 255, 255];
  let best = -1;
  for (const e of hist.values()) if (e[0] > best) (best = e[0]), (top = e);
  const bg = [top[1] / top[0], top[2] / top[0], top[3] / top[0]];
  let maxD = 0;
  const dist = (i: number) => Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]);
  for (let i = 0; i < px.length; i += 3) maxD = Math.max(maxD, dist(i));
  let fg: number[];
  if (maxD < 60) {
    const lum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
    fg = lum > 128 ? [0, 0, 0] : [255, 255, 255];
  } else {
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < px.length; i += 3) {
      if (dist(i) < maxD * 0.8) continue;
      sum[0] += px[i];
      sum[1] += px[i + 1];
      sum[2] += px[i + 2];
      n++;
    }
    fg = sum.map((v) => v / n);
  }
  return { bg: rgbHex(bg[0], bg[1], bg[2]), fg: rgbHex(fg[0], fg[1], fg[2]) };
}
