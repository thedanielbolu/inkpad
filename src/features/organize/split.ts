/**
 * Pure helpers for Organize: page-range parsing, split part computation, file names and
 * drag & drop index maths. No DOM, no app: unit-tested in tests/organize-split.test.ts.
 */

export type ParseResult = { ok: true; parts: number[][] } | { ok: false; error: string };

/** Normalise dashes and whitespace a user may type ("1–3", "1 — 3", "1 to 3"). */
function normalise(text: string) {
  return text.replace(/[‒-―−]/g, '-').replace(/\bto\b/gi, '-');
}

/**
 * Parse one list of pages such as "1-3, 5, 8-" (1-based, inclusive) into 0-based indexes,
 * keeping the order written and dropping duplicates. "end"/"last" means the last page.
 */
export function parsePageList(text: string, total: number): { ok: true; pages: number[] } | { ok: false; error: string } {
  const t = normalise(text).trim().toLowerCase().replace(/\s*-\s*/g, '-');
  if (!t) return { ok: false, error: 'Enter some pages, for example 1-3, 5.' };
  if (t === 'all') return { ok: true, pages: Array.from({ length: total }, (_, i) => i) };
  const out: number[] = [];
  const seen = new Set<number>();
  const num = (s: string, dflt: number) => (!s ? dflt : s === 'end' || s === 'last' ? total : parseInt(s, 10));
  for (const raw of t.split(/[,\s]+/).filter(Boolean)) {
    const part = raw;
    const m = part.match(/^(\d*|end|last)-(\d*|end|last)$/);
    let a: number;
    let b: number;
    if (m) {
      a = num(m[1], 1);
      b = num(m[2], total);
    } else if (/^(\d+|end|last)$/.test(part)) {
      a = b = num(part, total);
    } else {
      return { ok: false, error: `“${raw}” is not a page or a range.` };
    }
    if (a < 1 || b < 1) return { ok: false, error: 'Pages are numbered from 1.' };
    if (a > total || b > total) return { ok: false, error: `Page ${Math.max(a, b)} is past the end. This document has ${total} page${total === 1 ? '' : 's'}.` };
    const step = a <= b ? 1 : -1;
    for (let i = a; step > 0 ? i <= b : i >= b; i += step) {
      if (!seen.has(i - 1)) {
        seen.add(i - 1);
        out.push(i - 1);
      }
    }
  }
  if (!out.length) return { ok: false, error: 'Enter some pages, for example 1-3, 5.' };
  return { ok: true, pages: out };
}

/**
 * Parse split ranges: parts separated by ";" or new lines, each part a page list
 * ("1-3; 4-10", "1, 3; 2, 4-6"). Pages may appear in several parts.
 */
export function parseSplitRanges(text: string, total: number): ParseResult {
  const chunks = normalise(text).split(/[;\n\r|]+/).map((s) => s.trim()).filter(Boolean);
  if (!chunks.length) return { ok: false, error: 'Enter at least one range, for example 1-3; 4-10.' };
  const parts: number[][] = [];
  for (const c of chunks) {
    const r = parsePageList(c, total);
    if (!r.ok) return r;
    parts.push(r.pages);
  }
  return { ok: true, parts };
}

/** Consecutive parts of at most `n` pages. */
export function partsEveryN(total: number, n: number): number[][] {
  const size = Math.max(1, Math.floor(n) || 1);
  const out: number[][] = [];
  for (let i = 0; i < total; i += size) out.push(Array.from({ length: Math.min(size, total - i) }, (_, k) => i + k));
  return out;
}

/** `count` consecutive parts of (nearly) equal size; never more parts than pages. */
export function partsIntoCount(total: number, count: number): number[][] {
  const k = Math.max(1, Math.min(total, Math.floor(count) || 1));
  const out: number[][] = [];
  let start = 0;
  for (let i = 0; i < k; i++) {
    const len = Math.floor(total / k) + (i < total % k ? 1 : 0);
    out.push(Array.from({ length: len }, (_, j) => start + j));
    start += len;
  }
  return out.filter((p) => p.length);
}

/** "1-3, 5" style label for 0-based indexes (sorted runs). */
export function describePages(indices: number[]): string {
  const s = [...new Set(indices)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    runs.push(j > i ? `${s[i] + 1}-${s[j] + 1}` : `${s[i] + 1}`);
    i = j + 1;
  }
  return runs.join(', ');
}

const cleanName = (base: string) => (base || 'Document').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'Document';

/** File name for all the parts together, e.g. "report (3 files).zip". */
export const partsZipName = (base: string, count: number) => `${cleanName(base)} (${count} files).zip`;

/** File name for a split part, e.g. "report (pages 1-3).pdf". Safe for every OS. */
export function partFileName(base: string, part: number[], index: number, count: number): string {
  const clean = cleanName(base);
  const pages = describePages(part).replace(/, /g, ',');
  const label = pages.length <= 40 ? `pages ${pages}` : `part ${String(index + 1).padStart(String(count).length, '0')}`;
  return `${clean} (${label}).pdf`;
}

/**
 * Convert an insertion point in the full page list (0..n, "before the page at this index") into the
 * `to` argument of store.movePages (index among the pages that are NOT moving).
 */
export function moveTarget(order: string[], moving: Set<string>, insertAt: number): number {
  let to = 0;
  for (let i = 0; i < Math.min(insertAt, order.length); i++) if (!moving.has(order[i])) to++;
  return to;
}

/** True when moving `moving` to `insertAt` would leave the order unchanged. */
export function isNoopMove(order: string[], moving: Set<string>, insertAt: number): boolean {
  const rest = order.filter((id) => !moving.has(id));
  const ids = order.filter((id) => moving.has(id));
  const to = moveTarget(order, moving, insertAt);
  rest.splice(to, 0, ...ids);
  return rest.join() === order.join();
}

/** Inclusive 0-based range between two indexes. */
export function rangeBetween(a: number, b: number): number[] {
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
}

/** Paper sizes in points (portrait). */
export const PAPER: Record<string, { label: string; w: number; h: number }> = {
  letter: { label: 'Letter (8.5 × 11 in)', w: 612, h: 792 },
  a4: { label: 'A4 (210 × 297 mm)', w: 595.28, h: 841.89 },
  legal: { label: 'Legal (8.5 × 14 in)', w: 612, h: 1008 },
  a5: { label: 'A5 (148 × 210 mm)', w: 419.53, h: 595.28 },
};

/** Apply an orientation to a size: landscape puts the long side horizontal. */
export function orient(w: number, h: number, o: 'portrait' | 'landscape'): { w: number; h: number } {
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  return o === 'landscape' ? { w: long, h: short } : { w: short, h: long };
}
