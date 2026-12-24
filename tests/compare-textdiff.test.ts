import { describe, expect, it, vi } from 'vitest';
import type { TextItem } from '../src/core/types';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: vi.fn(),
  getPdfTextItems: vi.fn(async () => []),
  pdfjs: { AnnotationMode: { ENABLE: 1 }, RenderingCancelledException: class {} },
}));

import { buildChanges, buildWords, diffKeys, marksByPage, mergeLineRects, mergeOps, snippet, type Word } from '../src/features/compare/textdiff';
import { dispSize, rotateRect, type PageRef, type Side } from '../src/features/compare/sides';
import { textItem } from '../src/features/compare/view';

/** One text run; width 6pt per character so word boxes are easy to predict. */
const run = (str: string, x: number, y: number, extra: Partial<TextItem> = {}): TextItem => ({ str, x, y, w: str.length * 6, h: 10, fontSize: 10, angle: 0, origin: 'pdf', ...extra });
/** A page of single-line runs, one per line. */
const page = (...lines: string[]) => lines.map((l, i) => run(l, 50, 100 + i * 20, { eol: true }));
const keys = (ws: Word[]) => ws.map((w) => w.key);

async function compare(a: TextItem[][], b: TextItem[][], direct?: number) {
  const A = buildWords(a);
  const B = buildWords(b);
  const ops = await diffKeys(keys(A), keys(B), { direct });
  return { A, B, ops, changes: buildChanges(ops, A, B) };
}

describe('compare: words with provenance', () => {
  it('splits runs into words and symbols with proportional boxes', () => {
    const ws = buildWords([[run('Total: 1,000.50 USD', 10, 20)]]);
    expect(ws.map((w) => w.text)).toEqual(['Total', ':', '1,000.50', 'USD']);
    expect(ws[0].rects[0]).toEqual({ x: 10, y: 20, w: 30, h: 10 });
    expect(ws[2].rects[0].x).toBe(10 + 7 * 6);
    expect(ws.every((w) => w.page === 0)).toBe(true);
  });

  it('joins a word the PDF split into two touching runs, but not across a space or line end', () => {
    const ws = buildWords([[run('Hel', 10, 20), run('lo world', 28, 20), run('next', 200, 20, { eol: true }), run('line', 10, 40)]]);
    expect(ws.map((w) => w.text)).toEqual(['Hello', 'world', 'next', 'line']);
    expect(ws[0].rects).toHaveLength(2);
    const spaced = buildWords([[run('Hel ', 10, 20), run('lo', 34, 20)]]);
    expect(spaced.map((w) => w.text)).toEqual(['Hel', 'lo']);
  });

  it('ignores OCR runs on pages that have real text and uses them on scanned pages', () => {
    const ws = buildWords([
      [run('real', 0, 0), run('ocr', 0, 0, { origin: 'ocr' })],
      [run('scanned', 0, 0, { origin: 'ocr' })],
    ]);
    expect(ws.map((w) => [w.text, w.page])).toEqual([['real', 0], ['scanned', 1]]);
  });

  it('normalises ligatures for comparison but keeps the shown text', () => {
    const [w] = buildWords([[run('ﬁle', 0, 0)]]);
    expect(w.text).toBe('ﬁle');
    expect(w.key).toBe('file');
  });
});

describe('compare: word diff → change list', () => {
  it('keeps repeated headers and footers on the page that was removed or inserted', async () => {
    const all = Array.from({ length: 8 }, (_, i) => page('Quarterly report', `Record ${i + 1}`, 'Balance due'));
    const shorter = all.filter((_, i) => i !== 4);
    for (const direct of [4, 4000]) {
      const del = await compare(all, shorter, direct);
      const ins = await compare(shorter, all, direct);
      expect(del.changes.map(c => c.aText)).toEqual(['Quarterly report Record 5 Balance due']);
      expect(ins.changes.map(c => c.bText)).toEqual(['Quarterly report Record 5 Balance due']);
      expect([...marksByPage(del.changes, del.A, 'a').keys()]).toEqual([4]);
      expect([...marksByPage(ins.changes, ins.B, 'b').keys()]).toEqual([4]);
    }
  });

  it('finds no changes in identical text', async () => {
    const { changes, ops } = await compare([page('Same words here')], [page('Same words here')]);
    expect(changes).toEqual([]);
    expect(ops).toEqual([{ kind: 'eq', a: 0, b: 0, n: 3 }]);
  });

  it('maps a replacement and an insertion to changes with snippets and boxes', async () => {
    const { changes } = await compare([page('The quick brown fox jumps.')], [page('The quick red fox jumps over.')]);
    expect(changes.map((c) => [c.kind, c.aText, c.bText])).toEqual([
      ['changed', 'brown', 'red'],
      ['inserted', '', 'over'],
    ]);
    const [chg, ins] = changes;
    // "brown" starts after "The quick " = 10 characters.
    expect(chg.aAnchor?.page).toBe(0);
    expect(chg.aAnchor?.rect.x).toBeCloseTo(50 + 10 * 6);
    expect(chg.aAnchor?.rect.w).toBeCloseTo(30);
    expect(chg.bAnchor?.rect.w).toBeCloseTo(18);
    // Nothing was removed on the left: the caret sits right after "jumps".
    expect(ins.a1).toBe(ins.a0);
    expect(ins.aAnchor?.rect.x).toBeCloseTo(50 + 20 * 6 + 30);
    expect(ins.aAnchor?.rect.w).toBe(0);
    expect(ins.bAnchor?.page).toBe(0);
  });

  it('keeps page provenance when text moves between pages', async () => {
    const { changes } = await compare([page('alpha beta'), page('gamma delta')], [page('alpha beta delta')]);
    expect(changes).toHaveLength(1);
    const [c] = changes;
    expect(c.kind).toBe('deleted');
    expect(c.aText).toBe('gamma');
    expect(c.aAnchor?.page).toBe(1);
    // On the right the deletion point is after "beta" on page 1 (index 0).
    expect(c.bAnchor?.page).toBe(0);
    expect(c.bAnchor?.rect.w).toBe(0);
  });

  it('treats an empty side as all inserted / all deleted', async () => {
    const ins = await compare([[]], [page('new text')]);
    expect(ins.changes.map((c) => [c.kind, c.bText, c.aAnchor])).toEqual([['inserted', 'new text', null]]);
    const del = await compare([page('old text')], [[]]);
    expect(del.changes.map((c) => [c.kind, c.aText, c.bAnchor])).toEqual([['deleted', 'old text', null]]);
  });

  it('anchored (patience) diff of big inputs agrees with plain Myers', async () => {
    const words = Array.from({ length: 400 }, (_, i) => `w${i}`);
    const a = words.join(' ');
    const b = [...words.slice(0, 100), 'inserted', 'here', ...words.slice(100, 250), ...words.slice(251, 300), 'swap', ...words.slice(301)].join(' ');
    const direct = await compare([page(a)], [page(b)]);
    const anchored = await compare([page(a)], [page(b)], 10);
    expect(anchored.changes.map((c) => [c.kind, c.aText, c.bText])).toEqual(direct.changes.map((c) => [c.kind, c.aText, c.bText]));
    expect(direct.changes.map((c) => [c.kind, c.aText, c.bText])).toEqual([
      ['inserted', '', 'inserted here'],
      ['deleted', 'w250', ''],
      ['changed', 'w300', 'swap'],
    ]);
  });

  it('can be cancelled', async () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`);
    await expect(diffKeys(a, [...a].reverse(), { cancelled: () => true })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('merges neighbouring ops and builds readable snippets', () => {
    expect(mergeOps([{ kind: 'del', a: 0, b: 0, n: 1 }, { kind: 'del', a: 1, b: 0, n: 2 }, { kind: 'ins', a: 3, b: 0, n: 1 }, { kind: 'eq', a: 3, b: 1, n: 0 }])).toEqual([
      { kind: 'del', a: 0, b: 0, n: 3 },
      { kind: 'ins', a: 3, b: 0, n: 1 },
    ]);
    const ws = buildWords([page('Hello , world ( big ) !')]);
    expect(snippet(ws, 0, ws.length)).toBe('Hello, world (big)!');
    const long = buildWords([page(Array.from({ length: 60 }, () => 'word').join(' '))]);
    expect(snippet(long, 0, long.length, 20).endsWith('…')).toBe(true);
  });
});

describe('compare: highlight marks', () => {
  it('unions word boxes on a line and splits per page', async () => {
    const { A, B, changes } = await compare([page('keep one two'), page('three four keep')], [page('keep keep')]);
    expect(changes.map((c) => [c.kind, c.aText])).toEqual([['deleted', 'one two three four']]);
    const left = marksByPage(changes, A, 'a');
    const [m0] = left.get(0)!;
    expect(left.get(0)).toHaveLength(1);
    expect([m0.change, m0.kind, m0.rect.y, m0.rect.h]).toEqual([0, 'del', 100, 10]);
    expect(m0.rect.x).toBeCloseTo(50 + 5 * 6);
    expect(m0.rect.w).toBeCloseTo(7 * 6);
    expect(left.get(1)?.map((m) => m.kind)).toEqual(['del']);
    const right = marksByPage(changes, B, 'b');
    expect(right.get(0)?.map((m) => [m.kind, m.rect.w])).toEqual([['caret', 0]]);
    expect(right.get(0)![0].rect.x).toBeCloseTo(50 + 4 * 6);
  });

  it('keeps separate lines separate', () => {
    expect(mergeLineRects([{ x: 0, y: 0, w: 10, h: 10 }, { x: 12, y: 0, w: 10, h: 10 }, { x: 0, y: 20, w: 10, h: 10 }])).toEqual([
      { x: 0, y: 0, w: 22, h: 10 },
      { x: 0, y: 20, w: 10, h: 10 },
    ]);
  });
});

describe('compare: change list entries on rotated pages', () => {
  const ref = (rotate: 0 | 90 | 180 | 270): PageRef => ({ src: {} as any, index: 0, rotate, bw: 600, bh: 800 });

  it('rotates rects like the page display', () => {
    const r = { x: 10, y: 20, w: 30, h: 40 };
    expect(rotateRect(r, ref(0))).toEqual(r);
    expect(rotateRect(r, ref(90))).toEqual({ x: 800 - 60, y: 10, w: 40, h: 30 });
    expect(rotateRect(r, ref(180))).toEqual({ x: 600 - 40, y: 800 - 60, w: 30, h: 40 });
    expect(rotateRect(r, ref(270))).toEqual({ x: 20, y: 600 - 40, w: 40, h: 30 });
    expect(dispSize(ref(90))).toEqual({ w: 800, h: 600 });
  });

  it('labels pages and maps anchors through the user rotation', async () => {
    const { changes } = await compare([page('alpha beta'), page('gamma delta')], [page('alpha beta delta')]);
    const A: Side = { name: 'a.pdf', owned: null, pages: [ref(0), ref(90)] };
    const B: Side = { name: 'b.pdf', owned: null, pages: [ref(0)] };
    const it0 = textItem(changes[0], A, B);
    expect(it0.kind).toBe('deleted');
    expect(it0.detail).toBe('Page 2');
    expect(it0.aRect).toEqual(rotateRect(changes[0].aAnchor!.rect, A.pages[1]));
    expect(it0.bRect).toEqual(changes[0].bAnchor!.rect);
  });
});
