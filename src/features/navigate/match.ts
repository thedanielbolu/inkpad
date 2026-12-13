/**
 * Pure text-search helpers (no DOM, no pdf.js) so they can be unit tested:
 * page text assembly from TextItems, query → RegExp, match → page rects, snippets, PDF dates.
 */
import type { Rect, TextItem } from '../../core/types';

export interface SearchOptions {
  matchCase?: boolean;
  wholeWords?: boolean;
}

/** The text of one page as a single string plus a map back to the items. */
export interface PageText {
  text: string;
  items: TextItem[];
  /** Item index for each UTF-16 unit of `text` (-1 for inserted separators). */
  itemOf: Int32Array;
  /** Offset inside the item for each unit of `text`. */
  offsetOf: Int32Array;
  /** Line number of each item (items on one visual line share it). */
  lineOf: Int32Array;
}

export interface TextMatch {
  start: number;
  end: number;
  /** One rect per line, page display coordinates at scale 1. */
  rects: Rect[];
}

// Helvetica advance widths (1/1000 em) for ASCII 32..126; good proxy for proportional fonts.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

function isMono(item: TextItem) {
  return item.fontFamily === 'monospace' || /courier|mono|consol/i.test(item.fontName || '') || /courier|mono/i.test(item.fontFamily || '');
}

/** Relative advance widths of each UTF-16 unit of `str`. */
export function charWidths(str: string, mono = false): number[] {
  const out: number[] = new Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (mono) out[i] = 600;
    else if (c >= 32 && c <= 126) out[i] = HELV[c - 32];
    else if (c >= 0xdc00 && c <= 0xdfff) out[i] = 0; // low surrogate: width carried by the high one
    else if (c >= 0x2e80 && c <= 0xffef) out[i] = 1000; // CJK and full-width forms
    else if (c === 0xa0) out[i] = 278;
    else out[i] = 556;
  }
  return out;
}

/** Sub-rect of an item covering its characters [a, b). Handles rotated text (axis-aligned bounds). */
export function itemSubRect(item: TextItem, a: number, b: number): Rect {
  const ws = charWidths(item.str, isMono(item));
  let total = 0;
  let c0 = 0;
  let c1 = 0;
  for (let i = 0; i < ws.length; i++) {
    if (i === a) c0 = total;
    if (i === b) c1 = total;
    total += ws[i];
  }
  if (a >= ws.length) c0 = total;
  if (b >= ws.length) c1 = total;
  let f0: number, f1: number;
  if (total > 0) {
    f0 = c0 / total;
    f1 = c1 / total;
  } else {
    const n = Math.max(1, item.str.length);
    f0 = a / n;
    f1 = b / n;
  }
  const s0 = item.w * f0;
  const s1 = item.w * f1;
  const th = item.angle || 0;
  if (Math.abs(th) < 1e-3) return { x: item.x + s0, y: item.y, w: Math.max(0, s1 - s0), h: item.h };
  // Rotated: rebuild the baseline origin (core places x,y one ascent "up" from it), then bound the box.
  const sin = Math.sin(th), cos = Math.cos(th);
  const asc = 0.8 * item.h;
  const bx = item.x + asc * sin, by = item.y + asc * cos;
  const ux = sin, uy = -cos; // "up" in display space (y down)
  const pts: [number, number][] = [];
  for (const s of [s0, s1]) for (const t of [-0.2 * item.h, asc]) pts.push([bx + s * cos + t * ux, by + s * sin + t * uy]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Join a page's text items into one searchable string (spaces between gapped runs, newlines between lines). */
export function buildPageText(items: TextItem[]): PageText {
  const parts: string[] = [];
  const itemOf: number[] = [];
  const offsetOf: number[] = [];
  const lineOf = new Int32Array(items.length);
  let line = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (i > 0) {
      const p = items[i - 1];
      const th = p.angle || 0;
      const cos = Math.cos(th), sin = Math.sin(th);
      const dx = it.x - p.x, dy = it.y - p.y;
      const along = dx * cos + dy * sin - p.w;
      const perp = -dx * sin + dy * cos;
      const hh = Math.max(p.h, it.h, 1);
      const newLine = !!p.eol || Math.abs((it.angle || 0) - th) > 0.02 || Math.abs(perp) > 0.5 * hh || along < -hh;
      let sep = '';
      if (newLine) {
        line++;
        sep = '\n';
      } else if (along > 0.2 * Math.max(p.fontSize || p.h, it.fontSize || it.h, 1) && !/\s$/.test(p.str) && !/^\s/.test(it.str)) sep = ' ';
      for (const ch of sep) {
        parts.push(ch);
        itemOf.push(-1);
        offsetOf.push(-1);
      }
    }
    lineOf[i] = line;
    parts.push(it.str);
    for (let k = 0; k < it.str.length; k++) {
      itemOf.push(i);
      offsetOf.push(k);
    }
  }
  return { text: parts.join(''), items, itemOf: Int32Array.from(itemOf), offsetOf: Int32Array.from(offsetOf), lineOf };
}

/** RegExp for a user query (whitespace runs match any whitespace). Null for an empty query. */
export function buildQueryRegex(query: string, opts: SearchOptions = {}): RegExp | null {
  const q = query.trim();
  if (!q) return null;
  const body = q
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  const src = opts.wholeWords ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  return new RegExp(src, `gu${opts.matchCase ? '' : 'i'}`);
}

/** Rects (one per visual line) covering text[start, end). */
export function spanRects(pt: PageText, start: number, end: number): Rect[] {
  const byLine = new Map<number, Rect>();
  let i = start;
  while (i < end) {
    const item = pt.itemOf[i];
    if (item < 0) {
      i++;
      continue;
    }
    const a = pt.offsetOf[i];
    let j = i;
    while (j + 1 < end && pt.itemOf[j + 1] === item) j++;
    const r = itemSubRect(pt.items[item], a, pt.offsetOf[j] + 1);
    const ln = pt.lineOf[item];
    const prev = byLine.get(ln);
    if (!prev) byLine.set(ln, r);
    else {
      const x = Math.min(prev.x, r.x), y = Math.min(prev.y, r.y);
      byLine.set(ln, { x, y, w: Math.max(prev.x + prev.w, r.x + r.w) - x, h: Math.max(prev.y + prev.h, r.y + r.h) - y });
    }
    i = j + 1;
  }
  return [...byLine.values()];
}

/** All matches of `re` in a page's text, with their rects. */
export function findInPage(pt: PageText, re: RegExp, limit = 5000): TextMatch[] {
  const out: TextMatch[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pt.text)) && out.length < limit) {
    if (!m[0].length) {
      re.lastIndex++;
      continue;
    }
    const rects = spanRects(pt, m.index, m.index + m[0].length);
    if (rects.length) out.push({ start: m.index, end: m.index + m[0].length, rects });
  }
  return out;
}

/** Convenience: search items directly. */
export function findMatches(items: TextItem[], query: string, opts: SearchOptions = {}): TextMatch[] {
  const re = buildQueryRegex(query, opts);
  return re ? findInPage(buildPageText(items), re) : [];
}

/** Context around a match for result lists. */
export function snippet(text: string, start: number, end: number, ctx = 36): { before: string; match: string; after: string } {
  const clean = (s: string) => s.replace(/\s+/g, ' ');
  let b = Math.max(0, start - ctx);
  if (b > 0) {
    const sp = text.indexOf(' ', b);
    if (sp > 0 && sp < start) b = sp + 1;
  }
  let e = Math.min(text.length, end + ctx);
  if (e < text.length) {
    const sp = text.lastIndexOf(' ', e);
    if (sp > end) e = sp;
  }
  return {
    before: (b > 0 ? '…' : '') + clean(text.slice(b, start)).trimStart(),
    match: clean(text.slice(start, end)),
    after: clean(text.slice(end, e)).trimEnd() + (e < text.length ? '…' : ''),
  };
}

/** Parse a PDF date string such as "D:20230115123000+01'00'". Null if unparseable. */
export function parsePdfDate(s: unknown): Date | null {
  if (typeof s !== 'string') return null;
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*([Zz+-])?\s*(\d{2})?'?(\d{2})?'?/.exec(s.trim());
  if (!m) return null;
  const n = (v: string | undefined, d: number) => (v ? parseInt(v, 10) : d);
  const [Y, Mo, D, H, Mi, S] = [n(m[1], 0), n(m[2], 1), n(m[3], 1), n(m[4], 0), n(m[5], 0), n(m[6], 0)];
  let t = Date.UTC(Y, Mo - 1, D, H, Mi, S);
  if (m[7] === '+' || m[7] === '-') {
    const off = (n(m[8], 0) * 60 + n(m[9], 0)) * 60000;
    t += m[7] === '+' ? -off : off;
  } else if (!m[7]) {
    // No zone: treat as local time.
    t = new Date(Y, Mo - 1, D, H, Mi, S).getTime();
  }
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d;
}

/** "8.50 × 11.00 in (215.9 × 279.4 mm)" for a size in points. */
export function formatPageSize(w: number, h: number): string {
  const inch = (v: number) => (v / 72).toFixed(2);
  const mm = (v: number) => ((v / 72) * 25.4).toFixed(1);
  return `${inch(w)} × ${inch(h)} in (${mm(w)} × ${mm(h)} mm)`;
}

/** Display point → PDF user space for a page box (unrotated box in user space) and the page's own rotation. */
export function displayToPdf(x: number, y: number, box: Rect, rot: number): { x: number; y: number } {
  const r = ((rot % 360) + 360) % 360;
  switch (r) {
    case 90:
      return { x: box.x + y, y: box.y + x };
    case 180:
      return { x: box.x + box.w - x, y: box.y + y };
    case 270:
      return { x: box.x + box.w - y, y: box.y + box.h - x };
    default:
      return { x: box.x + x, y: box.y + box.h - y };
  }
}
