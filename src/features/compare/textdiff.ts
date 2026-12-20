/**
 * Text compare model (no DOM, no pdf.js): page text items → word tokens with page/rect provenance →
 * word-level diff (jsdiff `diffArrays`, anchored on unique words for big inputs) → change list →
 * per-page highlight marks.
 *
 * Rects are in page display coordinates at scale 1 (source rotation applied, user rotation not).
 */
import { diffArrays } from 'diff';
import type { Rect, TextItem } from '../../core/types';

export interface Word {
  /** Text as it appears in the PDF. */
  text: string;
  /** Normalised text used for comparison. */
  key: string;
  /** Page index within its document. */
  page: number;
  /** Boxes of the word (several when the PDF splits a word into separate runs). */
  rects: Rect[];
}

export interface Op {
  kind: 'eq' | 'del' | 'ins';
  /** Start index in the old (left) word list. */
  a: number;
  /** Start index in the new (right) word list. */
  b: number;
  /** Number of words. */
  n: number;
}

export type ChangeKind = 'inserted' | 'deleted' | 'changed';

export interface Anchor {
  page: number;
  rect: Rect;
}

export interface Change {
  kind: ChangeKind;
  /** Word range [a0, a1) in the left document and [b0, b1) in the right one. */
  a0: number;
  a1: number;
  b0: number;
  b1: number;
  /** Short snippets of the removed / inserted text. */
  aText: string;
  bText: string;
  /** Where to scroll each side (the changed words, or the insertion point). Null when that document has no text. */
  aAnchor: Anchor | null;
  bAnchor: Anchor | null;
}

export interface Mark {
  rect: Rect;
  /** Index into the change list. */
  change: number;
  /** del = removed words (left), ins = inserted words (right), caret = where text was added/removed on the other side. */
  kind: 'del' | 'ins' | 'caret';
}

// ------------------------------------------------------------------ tokens

/** Words (letters/digits, keeping inner apostrophes, dots, commas and hyphens) or single symbols. */
const TOKEN_RE = /[\p{L}\p{M}\p{N}]+(?:['’.,-][\p{L}\p{M}\p{N}]+)*|\S/gu;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

/** Comparison key: compatibility-normalised (ligatures, full-width forms), soft hyphens removed. */
export function normalizeKey(s: string) {
  return s.normalize('NFKC').replace(/­/g, '');
}

/** Box of characters [start, end) of a text item (proportional to character count). */
export function subRect(it: TextItem, start: number, end: number): Rect {
  const len = Math.max(1, it.str.length);
  const a = (start / len) * it.w;
  const b = (end / len) * it.w;
  if (!it.angle) return { x: it.x + a, y: it.y, w: Math.max(0.5, b - a), h: it.h };
  const c = Math.cos(it.angle);
  const s = Math.sin(it.angle);
  const nx = -s * it.h;
  const ny = c * it.h;
  const xs = [it.x + c * a, it.x + c * b, it.x + c * a + nx, it.x + c * b + nx];
  const ys = [it.y + s * a, it.y + s * b, it.y + s * a + ny, it.y + s * b + ny];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(0.5, Math.max(...xs) - x), h: Math.max(0.5, Math.max(...ys) - y) };
}

/** True when `it` continues the word that ends `prev` (a PDF that splits one word into several runs). */
function continues(prev: TextItem, it: TextItem) {
  const last = prev.str[prev.str.length - 1] || '';
  const first = it.str[0] || '';
  if (!WORD_CHAR.test(last) || !WORD_CHAR.test(first)) return false;
  if (prev.angle || it.angle) return false;
  const fs = Math.max(1, Math.min(prev.h || prev.fontSize, it.h || it.fontSize));
  if (Math.abs(prev.y + prev.h - (it.y + it.h)) > fs * 0.5) return false;
  const gap = it.x - (prev.x + prev.w);
  return gap > -fs * 0.3 && gap < fs * 0.15;
}

/**
 * Word tokens of a document, page by page, in reading (content-stream) order.
 * Pages that have real PDF text ignore OCR items, so OCR never doubles the text.
 */
export function buildWords(pages: TextItem[][]): Word[] {
  const out: Word[] = [];
  pages.forEach((items, page) => {
    const hasPdf = items.some((i) => i.origin === 'pdf' && /\S/.test(i.str));
    let prevItem: TextItem | null = null;
    let prevWord: Word | null = null;
    for (const it of items) {
      if (hasPdf && it.origin !== 'pdf') continue;
      const str = it.str || '';
      TOKEN_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      let first = true;
      while ((m = TOKEN_RE.exec(str))) {
        const tok = m[0];
        const rect = subRect(it, m.index, m.index + tok.length);
        if (first && m.index === 0 && prevWord && prevItem && continues(prevItem, it)) {
          prevWord.text += tok;
          prevWord.key = normalizeKey(prevWord.text);
          prevWord.rects.push(rect);
        } else {
          prevWord = { text: tok, key: normalizeKey(tok), page, rects: [rect] };
          out.push(prevWord);
        }
        first = false;
      }
      if (!/\S/.test(str) || /\s$/.test(str) || it.eol) {
        prevItem = null;
        prevWord = null;
      } else prevItem = it;
    }
  });
  return out;
}

// ------------------------------------------------------------------ diff

export interface DiffOptions {
  /** Called now and then so the UI stays responsive. */
  yieldFn?: () => Promise<void>;
  /** Return true to stop (the diff then rejects with an AbortError). */
  cancelled?: () => boolean;
  /** Inputs up to this many words (both sides together) go straight to Myers. Default 4000. */
  direct?: number;
}

function abortError() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

/** Plain Myers diff of a[a0,a1) vs b[b0,b1); falls back to "all removed, all added" when too costly. */
function myers(a: string[], a0: number, a1: number, b: string[], b0: number, b1: number, ops: Op[]) {
  const parts = diffArrays(a.slice(a0, a1), b.slice(b0, b1), { timeout: 1500 });
  if (!parts) {
    ops.push({ kind: 'del', a: a0, b: b0, n: a1 - a0 }, { kind: 'ins', a: a1, b: b0, n: b1 - b0 });
    return;
  }
  let ia = a0;
  let ib = b0;
  for (const p of parts) {
    const n = p.count ?? p.value.length;
    if (!n) continue;
    if (p.added) {
      ops.push({ kind: 'ins', a: ia, b: ib, n });
      ib += n;
    } else if (p.removed) {
      ops.push({ kind: 'del', a: ia, b: ib, n });
      ia += n;
    } else {
      ops.push({ kind: 'eq', a: ia, b: ib, n });
      ia += n;
      ib += n;
    }
  }
}

/** Words that occur exactly once in both ranges, as (ia, ib) pairs in a longest increasing chain. */
function uniqueAnchors(a: string[], a0: number, a1: number, b: string[], b0: number, b1: number): [number, number][] {
  const ca = new Map<string, number>();
  for (let i = a0; i < a1; i++) ca.set(a[i], ca.has(a[i]) ? -1 : i);
  const cb = new Map<string, number>();
  for (let j = b0; j < b1; j++) cb.set(b[j], cb.has(b[j]) ? -1 : j);
  const pairs: [number, number][] = [];
  for (let i = a0; i < a1; i++) {
    const ia = ca.get(a[i]);
    const jb = cb.get(a[i]);
    if (ia === i && jb !== undefined && jb >= 0) pairs.push([i, jb]);
  }
  // Longest increasing subsequence on ib (patience sorting).
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    const v = pairs[k][1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const chain: [number, number][] = [];
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) chain.push(pairs[k]);
  return chain.reverse();
}

/**
 * Word-level diff of two key lists. Small inputs use Myers directly; big ones are split at words that
 * are unique in both documents (patience diff), so the cost stays near-linear and the UI can yield.
 */
export async function diffKeys(a: string[], b: string[], o: DiffOptions = {}): Promise<Op[]> {
  const direct = o.direct ?? 4000;
  const ops: Op[] = [];
  let last = Date.now();
  const tick = async () => {
    if (o.cancelled?.()) throw abortError();
    if (o.yieldFn && Date.now() - last > 30) {
      await o.yieldFn();
      last = Date.now();
      if (o.cancelled?.()) throw abortError();
    }
  };
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  if (pre) ops.push({ kind: 'eq', a: 0, b: 0, n: pre });
  const range = async (a0: number, a1: number, b0: number, b1: number): Promise<void> => {
    if (a1 <= a0 && b1 <= b0) return;
    if (a1 <= a0) return void ops.push({ kind: 'ins', a: a0, b: b0, n: b1 - b0 });
    if (b1 <= b0) return void ops.push({ kind: 'del', a: a0, b: b0, n: a1 - a0 });
    if (a1 - a0 + (b1 - b0) <= direct) {
      myers(a, a0, a1, b, b0, b1, ops);
      return tick();
    }
    const anchors = uniqueAnchors(a, a0, a1, b, b0, b1);
    if (!anchors.length) {
      myers(a, a0, a1, b, b0, b1, ops);
      return tick();
    }
    let pa = a0;
    let pb = b0;
    for (const [ia, ib] of anchors) {
      await range(pa, ia, pb, ib);
      ops.push({ kind: 'eq', a: ia, b: ib, n: 1 });
      pa = ia + 1;
      pb = ib + 1;
    }
    await range(pa, a1, pb, b1);
  };
  await range(pre, a.length - suf, pre, b.length - suf);
  if (suf) ops.push({ kind: 'eq', a: a.length - suf, b: b.length - suf, n: suf });
  return mergeOps(ops);
}

/** Join neighbouring ops of the same kind and drop empty ones. */
export function mergeOps(ops: Op[]): Op[] {
  const out: Op[] = [];
  for (const op of ops) {
    if (!op.n) continue;
    const p = out[out.length - 1];
    if (p && p.kind === op.kind && (op.kind === 'ins' || p.a + (p.kind === 'ins' ? 0 : p.n) === op.a) && (op.kind === 'del' || p.b + (p.kind === 'del' ? 0 : p.n) === op.b)) p.n += op.n;
    else out.push({ ...op });
  }
  return out;
}

// ------------------------------------------------------------------ changes

/** Text of a word range for lists: words joined by spaces, no space before closing punctuation, clipped. */
export function snippet(words: Word[], from: number, to: number, max = 90): string {
  const parts: string[] = [];
  let len = 0;
  for (let i = from; i < to && len <= max; i++) {
    parts.push(words[i].text);
    len += words[i].text.length + 1;
  }
  let s = parts.join(' ').replace(/ ([,.;:!?%)\]}’”])/g, '$1').replace(/([(\[{‘“]) /g, '$1');
  if (s.length > max || len > max) s = s.slice(0, max).trimEnd() + '…';
  return s;
}

function anchorFor(words: Word[], start: number, end: number): Anchor | null {
  if (end > start) return { page: words[start].page, rect: words[start].rects[0] };
  // Nothing on this side: point at the gap where the other side's text belongs.
  const before = words[start - 1];
  if (before) {
    const r = before.rects[before.rects.length - 1];
    return { page: before.page, rect: { x: r.x + r.w, y: r.y, w: 0, h: r.h } };
  }
  const after = words[start];
  if (after) {
    const r = after.rects[0];
    return { page: after.page, rect: { x: r.x, y: r.y, w: 0, h: r.h } };
  }
  return null;
}

/**
 * Group diff ops into changes: each maximal run of removed/inserted words between unchanged words is one
 * change ('changed' when it both removes and inserts).
 */
export function buildChanges(ops: Op[], A: Word[], B: Word[]): Change[] {
  const out: Change[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].kind === 'eq') {
      i++;
      continue;
    }
    let a0 = ops[i].a;
    let b0 = ops[i].b;
    let del = 0;
    let ins = 0;
    while (i < ops.length && ops[i].kind !== 'eq') {
      if (ops[i].kind === 'del') del += ops[i].n;
      else ins += ops[i].n;
      i++;
    }
    // Myers can match the repeated heading of a deleted page with the next page's heading.
    // Move a pure insertion/deletion across identical words only if it aligns whole pages.
    if (!ins || !del) {
      const words = del ? A : B;
      const start = del ? a0 : b0;
      const end = start + (del || ins);
      const boundary = (j: number) => words[j - 1]?.page !== words[j]?.page;
      const previous = out.at(-1);
      const left = a0 - (previous?.a1 ?? 0);
      const right = ops[i]?.n ?? 0;
      let shift = 0;
      while (shift > -left && !(boundary(start + shift) && boundary(end + shift)) &&
             words[start + shift - 1].key === words[end + shift - 1].key) shift--;
      if (!boundary(start + shift) || !boundary(end + shift)) {
        shift = 0;
        while (shift < right && !(boundary(start + shift) && boundary(end + shift)) &&
               words[start + shift].key === words[end + shift].key) shift++;
      }
      if (boundary(start + shift) && boundary(end + shift)) {
        a0 += shift;
        b0 += shift;
      }
    }
    const a1 = a0 + del;
    const b1 = b0 + ins;
    out.push({
      kind: del && ins ? 'changed' : del ? 'deleted' : 'inserted',
      a0,
      a1,
      b0,
      b1,
      aText: snippet(A, a0, a1),
      bText: snippet(B, b0, b1),
      aAnchor: anchorFor(A, a0, a1),
      bAnchor: anchorFor(B, b0, b1),
    });
  }
  return out;
}

/** Union of word boxes that sit next to each other on one line (so a phrase gets one highlight). */
export function mergeLineRects(rects: Rect[]): Rect[] {
  const out: Rect[] = [];
  for (const r of rects) {
    const p = out[out.length - 1];
    if (p) {
      const h = Math.min(p.h, r.h);
      const sameLine = Math.abs(p.y + p.h / 2 - (r.y + r.h / 2)) < h * 0.5;
      const gap = r.x - (p.x + p.w);
      if (sameLine && gap > -h * 0.5 && gap < h * 1.6) {
        const x = Math.min(p.x, r.x);
        const y = Math.min(p.y, r.y);
        p.w = Math.max(p.x + p.w, r.x + r.w) - x;
        p.h = Math.max(p.y + p.h, r.y + r.h) - y;
        p.x = x;
        p.y = y;
        continue;
      }
    }
    out.push({ ...r });
  }
  return out;
}

/**
 * Highlight boxes per page for one side: removed words on the left ('del'), inserted words on the right
 * ('ins'), and a caret where the other side's text was added or removed.
 */
export function marksByPage(changes: Change[], words: Word[], side: 'a' | 'b'): Map<number, Mark[]> {
  const map = new Map<number, Mark[]>();
  const add = (page: number, m: Mark) => {
    let list = map.get(page);
    if (!list) map.set(page, (list = []));
    list.push(m);
  };
  changes.forEach((c, idx) => {
    const [s, e] = side === 'a' ? [c.a0, c.a1] : [c.b0, c.b1];
    if (e > s) {
      const kind = side === 'a' ? 'del' : 'ins';
      let page = words[s].page;
      let rects: Rect[] = [];
      const flush = () => {
        for (const rect of mergeLineRects(rects)) add(page, { rect, change: idx, kind });
        rects = [];
      };
      for (let i = s; i < e; i++) {
        if (words[i].page !== page) {
          flush();
          page = words[i].page;
        }
        rects.push(...words[i].rects);
      }
      flush();
    } else {
      const anchor = side === 'a' ? c.aAnchor : c.bAnchor;
      if (anchor) add(anchor.page, { rect: anchor.rect, change: idx, kind: 'caret' });
    }
  });
  return map;
}
