/**
 * The text a user sees on a page, for Export Text / Word. Page text (pdf.js plus OCR) is only the
 * original content: objects drawn on the page can hide it or add to it.
 *  - Hidden: characters mostly under an applied redaction, a white-out, or the cover of an edited
 *    line ('textedit'). Redactions hide a character sooner than covers do, so nothing that was
 *    blacked out leaks.
 *  - Added: the text of text boxes, edited lines and fill-in text, placed where it is drawn so it
 *    lands in reading order. Object text is also hidden by covers stacked above it.
 * Objects are matched by type name and plain fields only, so this needs no other feature's code.
 * Pure functions (no DOM) so they can be unit-tested.
 */
import type { Obj, Rect, TextItem } from '../../core/types';
import { charWidths } from '../navigate/match';

interface Hider {
  rect: Rect;
  /** Fraction of a character's core box that must be covered to hide it. */
  min: number;
}

const REDACT_MIN = 0.3;
const COVER_MIN = 0.5;
/** Ascent used to place glyph boxes relative to an item's anchor (as text search does). */
const ASC = 0.8;

const finite = (...v: unknown[]) => v.every((n) => typeof n === 'number' && Number.isFinite(n));
const isRect = (r: any): r is Rect => !!r && finite(r.x, r.y, r.w, r.h) && r.w > 0 && r.h > 0;
const opaque = (o: Obj) => !(typeof o.opacity === 'number' && o.opacity < 0.5);

/** Areas an object hides everything below it in. */
export function hidersOf(o: Obj): Hider[] {
  if (o.type === 'redact' && o.state === 'applied') {
    const rects = (Array.isArray(o.rects) && o.rects.length ? o.rects : [o]).filter(isRect);
    return rects.map((rect: Rect) => ({ rect, min: REDACT_MIN }));
  }
  if (o.type === 'whiteout' && opaque(o) && isRect(o)) return [{ rect: o, min: COVER_MIN }];
  if (o.type === 'textedit' && opaque(o) && isRect(o.cover)) return [{ rect: o.cover, min: COVER_MIN }];
  return [];
}

const isMono = (it: TextItem) => it.fontFamily === 'monospace' || /courier|mono|consol/i.test(`${it.fontName || ''} ${it.fontFamily || ''}`);

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Axis-aligned bounds of the part of an item between baseline offsets s0..s1 and heights t0..t1 above the baseline. */
function itemBox(it: TextItem, s0: number, s1: number, t0: number, t1: number): Rect {
  const a = it.angle || 0;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // Items are anchored one ascent "up" from the baseline start (see core getPdfTextItems).
  const bx = it.x + ASC * it.h * sin;
  const by = it.y + ASC * it.h * cos;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const s of [s0, s1])
    for (const t of [t0, t1]) {
      xs.push(bx + s * cos + t * sin);
      ys.push(by + s * sin - t * cos);
    }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** The parts of an item that are not hidden (the item itself when nothing covers it). */
export function clipItem(it: TextItem, hiders: Hider[]): TextItem[] {
  if (!hiders.length || !it.str) return [it];
  const whole = itemBox(it, 0, Math.max(it.w, 0.01), -0.2 * it.h, ASC * it.h);
  const near = hiders.filter((hd) => overlapArea(whole, hd.rect) > 0);
  if (!near.length) return [it];
  const n = it.str.length;
  const ws = charWidths(it.str, isMono(it));
  const total = ws.reduce((a, b) => a + b, 0);
  const off = new Array<number>(n + 1);
  off[0] = 0;
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + (total > 0 ? (it.w * ws[i]) / total : it.w / n);
  const hidden = new Array<boolean>(n);
  for (let i = 0; i < n; i++) {
    const c = it.str.charCodeAt(i);
    if (i > 0 && c >= 0xdc00 && c <= 0xdfff) {
      hidden[i] = hidden[i - 1]; // keep surrogate pairs together
      continue;
    }
    // The glyph's core (above the baseline, below the cap height), so covers of the lines above
    // and below that merely touch this line do not count.
    const box = itemBox(it, off[i], Math.max(off[i + 1], off[i] + 0.01), 0.05 * it.h, 0.65 * it.h);
    const area = Math.max(1e-6, box.w * box.h);
    let sum = 0;
    let hide = false;
    for (const hd of near) {
      const f = overlapArea(box, hd.rect) / area;
      sum += f;
      if (f >= hd.min) hide = true;
    }
    hidden[i] = hide || sum >= COVER_MIN;
  }
  if (!hidden.some(Boolean)) return [it];
  const out: TextItem[] = [];
  const a = it.angle || 0;
  for (let i = 0; i < n; ) {
    if (hidden[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !hidden[j]) j++;
    const s = off[i];
    out.push({
      ...it,
      str: it.str.slice(i, j),
      x: it.x + s * Math.cos(a),
      y: it.y + s * Math.sin(a),
      w: off[j] - s,
      eol: j === n ? it.eol : false,
    });
    i = j;
  }
  return out;
}

const familyOf = (f: unknown) => (f === 'times' ? 'serif' : f === 'courier' ? 'monospace' : 'sans-serif');
const num = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : d;
};

/** Estimated advance width of a string in points. */
function textWidth(str: string, size: number, mono: boolean): number {
  return (charWidths(str, mono).reduce((a, b) => a + b, 0) * size) / 1000;
}

/** Text drawn by an object, as positioned items (empty for other objects). */
export function objectText(o: Obj): TextItem[] {
  if (o.type !== 'textbox' && o.type !== 'textedit' && o.type !== 'filltext') return [];
  const text = typeof o.text === 'string' ? o.text.replace(/\r\n?/g, '\n') : '';
  if (!text.trim() || !finite(o.x, o.y)) return [];
  const size = num(o.size, 12, 1, 400);
  const lh = num(o.lineHeight, 1.2, 0.8, 4);
  const pad = Math.max(0, Number(o.padding) || 0);
  const fontFamily = familyOf(o.family);
  const mono = fontFamily === 'monospace';
  const base = { h: size, fontSize: size, fontFamily, fontName: `${o.bold ? 'Bold' : ''}${o.italic ? 'Italic' : ''}`, origin: o.type };
  const lines = text.split('\n');
  const out: TextItem[] = [];
  // Offset from the top of a line box to the top of its glyph box.
  const lead = ((lh - 1) * size) / 2;

  if (o.type === 'filltext') {
    const rot = ((((Number(o.rot) || 0) % 360) + 360) % 360) as number;
    const a = (rot * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const w = finite(o.w) ? o.w : 0;
    const h = finite(o.h) ? o.h : 0;
    // Top-left of the upright text block, in display space.
    const ox = rot === 90 || rot === 180 ? o.x + w : o.x;
    const oy = rot === 180 || rot === 270 ? o.y + h : o.y;
    lines.forEach((line, k) => {
      if (!line.trim()) return;
      const down = pad + k * lh * size + lead + ASC * size; // baseline below the block top
      const bx = ox + pad * cos - down * sin;
      const by = oy + pad * sin + down * cos;
      out.push({ ...base, str: line, x: bx - ASC * size * sin, y: by - ASC * size * cos, w: textWidth(line, size, mono), angle: a });
    });
    return out;
  }

  // Text boxes and edited lines: horizontal, laid out in the box (wrapping in fixed-width boxes).
  const border = o.borderOn ? Math.max(0, Number(o.borderWidth ?? 1) || 0) : 0;
  const inset = pad + border;
  const left = o.x + inset;
  const inner = Math.max(size, (finite(o.w) ? o.w : 0) - 2 * inset);
  const fixed = o.widthMode === 'fixed';
  let row = 0;
  for (const line of lines) {
    const est = textWidth(line, size, mono);
    const rows = fixed ? Math.max(1, Math.ceil(est / inner - 0.02)) : 1;
    if (line.trim()) {
      // Auto-width boxes are as wide as their text, so alignment only matters in fixed-width ones.
      const w = fixed ? Math.min(est, inner) : est;
      const x = !fixed ? left : o.align === 'center' ? left + (inner - w) / 2 : o.align === 'right' ? left + inner - w : left;
      out.push({ ...base, str: line, x, y: o.y + inset + row * lh * size + lead, w, angle: 0 });
    }
    row += rows;
  }
  return out;
}

/** What a user sees as text on a page with these objects (bottom to top). */
export function visibleText(items: TextItem[], objs: Obj[]): TextItem[] {
  const hiders = objs.map(hidersOf);
  // Hiders above index i (page text sits below every object).
  const above: Hider[][] = new Array(objs.length + 1);
  above[objs.length] = [];
  for (let i = objs.length - 1; i >= 0; i--) above[i] = hiders[i].length ? [...hiders[i], ...above[i + 1]] : above[i + 1];
  const out: TextItem[] = [];
  for (const it of items) out.push(...clipItem(it, above[0]));
  objs.forEach((o, i) => {
    for (const t of objectText(o)) out.push(...clipItem(t, above[i + 1]));
  });
  return out;
}
