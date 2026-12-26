import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  describePages,
  isNoopMove,
  moveTarget,
  orient,
  parsePageList,
  parseSplitRanges,
  partFileName,
  partsZipName,
  partsEveryN,
  partsIntoCount,
  rangeBetween,
} from '../src/features/organize/split';
import { blankPdf, mergeFiles } from '../src/features/organize/pdfgen';

const pages = (r: ReturnType<typeof parsePageList>) => (r.ok ? r.pages : r.error);

describe('organize: page lists', () => {
  it('parses single pages, ranges and open ranges (1-based in, 0-based out)', () => {
    expect(pages(parsePageList('1-3, 5', 10))).toEqual([0, 1, 2, 4]);
    expect(pages(parsePageList('8-', 10))).toEqual([7, 8, 9]);
    expect(pages(parsePageList('-2', 10))).toEqual([0, 1]);
    expect(pages(parsePageList('all', 3))).toEqual([0, 1, 2]);
    expect(pages(parsePageList('9-end', 10))).toEqual([8, 9]);
    expect(pages(parsePageList('last', 4))).toEqual([3]);
  });
  it('accepts spaces, en dashes and "to"', () => {
    expect(pages(parsePageList(' 2 – 4 ', 10))).toEqual([1, 2, 3]);
    expect(pages(parsePageList('2 to 3 6', 10))).toEqual([1, 2, 5]);
  });
  it('keeps the written order, drops duplicates and supports descending ranges', () => {
    expect(pages(parsePageList('5, 1-2, 2', 10))).toEqual([4, 0, 1]);
    expect(pages(parsePageList('3-1', 10))).toEqual([2, 1, 0]);
  });
  it('rejects invalid input with a readable message', () => {
    for (const bad of ['', 'abc', '0', '11', '2-11', '1-x', '1--3']) {
      const r = parsePageList(bad, 10);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(5);
    }
    const r = parsePageList('12', 10);
    expect(!r.ok && r.error).toMatch(/10 pages/);
  });
});

describe('organize: split ranges', () => {
  it('splits on semicolons and new lines into parts', () => {
    const r = parseSplitRanges('1-3; 4-10', 10);
    expect(r.ok && r.parts).toEqual([[0, 1, 2], [3, 4, 5, 6, 7, 8, 9]]);
    const r2 = parseSplitRanges('1, 3\n2, 4-5;', 5);
    expect(r2.ok && r2.parts).toEqual([[0, 2], [1, 3, 4]]);
  });
  it('allows overlapping parts and reports the first bad part', () => {
    const r = parseSplitRanges('1-2; 2-3', 3);
    expect(r.ok && r.parts).toEqual([[0, 1], [1, 2]]);
    const bad = parseSplitRanges('1-2; 9', 3);
    expect(bad.ok).toBe(false);
    expect(parseSplitRanges(' ; ', 3).ok).toBe(false);
  });
  it('computes every-N parts', () => {
    expect(partsEveryN(7, 3)).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
    expect(partsEveryN(3, 5)).toEqual([[0, 1, 2]]);
    expect(partsEveryN(2, 0)).toEqual([[0], [1]]);
    expect(partsEveryN(0, 2)).toEqual([]);
  });
  it('computes N equal parts', () => {
    expect(partsIntoCount(10, 3)).toEqual([[0, 1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    expect(partsIntoCount(2, 5)).toEqual([[0], [1]]);
    expect(partsIntoCount(4, 1)).toEqual([[0, 1, 2, 3]]);
    const all = partsIntoCount(103, 7).flat();
    expect(all).toEqual(Array.from({ length: 103 }, (_, i) => i));
  });
  it('describes pages and names part files safely', () => {
    expect(describePages([0, 1, 2, 4, 7, 8])).toBe('1-3, 5, 8-9');
    expect(describePages([3, 1, 2])).toBe('2-4');
    expect(partFileName('report', [0, 1, 2], 0, 3)).toBe('report (pages 1-3).pdf');
    expect(partFileName('a/b:c', [4], 1, 2)).toBe('a_b_c (pages 5).pdf');
    const many = Array.from({ length: 40 }, (_, i) => i * 2);
    expect(partFileName('x', many, 4, 12)).toBe('x (part 05).pdf');
    expect(partsZipName('a/b:c', 3)).toBe('a_b_c (3 files).zip');
  });
});

describe('organize: drag & drop maths', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  it('converts an insertion point into the movePages target', () => {
    expect(moveTarget(order, new Set(['b']), 4)).toBe(3); // drop before "e"
    expect(moveTarget(order, new Set(['d', 'e']), 0)).toBe(0);
    expect(moveTarget(order, new Set(['a', 'c']), 5)).toBe(3);
  });
  it('detects moves that change nothing', () => {
    expect(isNoopMove(order, new Set(['b']), 1)).toBe(true);
    expect(isNoopMove(order, new Set(['b']), 2)).toBe(true);
    expect(isNoopMove(order, new Set(['b']), 3)).toBe(false);
    expect(isNoopMove(order, new Set(['b', 'c']), 2)).toBe(true);
    expect(isNoopMove(order, new Set(['a', 'c']), 1)).toBe(false); // gathers a and c
  });
  it('builds ranges both ways and orients paper', () => {
    expect(rangeBetween(4, 2)).toEqual([2, 3, 4]);
    expect(orient(612, 792, 'landscape')).toEqual({ w: 792, h: 612 });
    expect(orient(792, 612, 'portrait')).toEqual({ w: 612, h: 792 });
  });
});

describe('organize: pdf generation', () => {
  it('makes a blank page of the requested size', async () => {
    const doc = await PDFDocument.load(await blankPdf(595.28, 841.89));
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect(width).toBeCloseTo(595.28, 1);
    expect(height).toBeCloseTo(841.89, 1);
  });
  it('merges files in order', async () => {
    const a = await blankPdf(100, 200);
    const b = await PDFDocument.create();
    b.addPage([300, 400]);
    b.addPage([500, 600]);
    const fakeApp = { registry: { importers: [] } } as any;
    const merged = await PDFDocument.load(await mergeFiles(fakeApp, [{ name: 'a.pdf', bytes: a }, { name: 'b.pdf', bytes: await b.save() }]));
    expect(merged.getPageCount()).toBe(3);
    expect(merged.getPages().map((p) => p.getSize().width)).toEqual([100, 300, 500]);
  });
  it('explains unsupported files', async () => {
    const fakeApp = { registry: { importers: [] } } as any;
    await expect(mergeFiles(fakeApp, [{ name: 'notes.txt', bytes: new TextEncoder().encode('hello') }])).rejects.toThrow(/not a PDF/);
  });
});
