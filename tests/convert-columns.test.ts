import { describe, expect, it } from 'vitest';
import type { TextItem } from '../src/core/types';
import { buildLines, pageText } from '../src/features/convert/textlayout';

const item = (str: string, x: number, y: number, size = 10, w?: number): TextItem => ({
  str,
  x,
  y,
  w: w ?? str.length * size * 0.5,
  h: size,
  fontSize: size,
  angle: 0,
  origin: 'pdf',
});

/** A column of `n` lines (about 40 characters each) starting at (x, y). */
const column = (tag: string, n: number, x: number, y: number, pitch = 12, size = 10) =>
  Array.from({ length: n }, (_, i) => item(`${tag}${i + 1} words of running text in a column xx`, x, y + i * pitch, size));

const texts = (items: TextItem[]) => buildLines(items).map((l) => l.text);

describe('convert: multi-column reading order', () => {
  it('reads two columns with equal baselines one after the other', () => {
    const out = texts([...column('L', 4, 72, 100), ...column('R', 4, 310, 100)]);
    expect(out.map((t) => t.slice(0, 2))).toEqual(['L1', 'L2', 'L3', 'L4', 'R1', 'R2', 'R3', 'R4']);
    expect(out.some((t) => t.includes('\t'))).toBe(false);
  });

  it('reads columns with offset baselines in column order', () => {
    const out = texts([...column('L', 4, 72, 100), ...column('R', 4, 310, 106)]);
    expect(out.map((t) => t.slice(0, 2))).toEqual(['L1', 'L2', 'L3', 'L4', 'R1', 'R2', 'R3', 'R4']);
    // Slightly offset (merged into one line before the fix).
    const near = texts([...column('L', 4, 72, 100), ...column('R', 4, 310, 103)]);
    expect(near.map((t) => t.slice(0, 2))).toEqual(['L1', 'L2', 'L3', 'L4', 'R1', 'R2', 'R3', 'R4']);
  });

  it('separates columns with a narrow gutter (no run-on sentences across columns)', () => {
    // Column text is 200pt wide at 10pt; a 15pt gutter is under the tab threshold.
    const out = texts([...column('L', 5, 72, 100), ...column('R', 5, 287, 100)]);
    expect(out.map((t) => t.slice(0, 2))).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'R1', 'R2', 'R3', 'R4', 'R5']);
  });

  it('keeps a full-width title and footer in place around the columns', () => {
    const title = item('A Fairly Long Title That Spans Both Columns Of The Page', 120, 60, 14);
    const footer = item('Page 3', 280, 300, 10);
    const out = texts([footer, ...column('R', 3, 310, 100), title, ...column('L', 3, 72, 100)]);
    expect(out.map((t) => t.slice(0, 2))).toEqual(['A ', 'L1', 'L2', 'L3', 'R1', 'R2', 'R3', 'Pa']);
  });

  it('reads three columns left to right', () => {
    const out = texts([...column('C', 3, 480, 100, 12, 8), ...column('A', 3, 40, 100, 12, 8), ...column('B', 3, 260, 100, 12, 8)]);
    expect(out.map((t) => t.slice(0, 2))).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3']);
  });

  it('turns two columns into separate paragraphs per column', () => {
    const page = pageText([...column('L', 3, 72, 100), ...column('R', 3, 310, 100)]);
    const paras = page.split('\n\n');
    expect(paras).toHaveLength(2);
    expect(paras[0].split('\n').map((t) => t.slice(0, 2))).toEqual(['L1', 'L2', 'L3']);
    expect(paras[1].split('\n').map((t) => t.slice(0, 2))).toEqual(['R1', 'R2', 'R3']);
  });

  it('still reads tables row by row with tabs', () => {
    const rows = [
      ['Name', 'Amount', 'Date'],
      ['Alice', '30.00', '2024-01-02'],
      ['Bob', '1,250.00', '2024-02-03'],
      ['Carol', '7.50', '2024-03-04'],
    ];
    const items = rows.flatMap((r, i) => [item(r[0], 72, 100 + i * 14), item(r[1], 220, 100 + i * 14), item(r[2], 360, 100 + i * 14)]);
    expect(texts(items)).toEqual(['Name\tAmount\tDate', 'Alice\t30.00\t2024-01-02', 'Bob\t1,250.00\t2024-02-03', 'Carol\t7.50\t2024-03-04']);
  });

  it('keeps label / value rows together', () => {
    const items = [
      item('Invoice number:', 72, 100),
      item('INV-0042', 300, 100),
      item('Customer:', 72, 114),
      item('Acme Corporation Ltd', 300, 114),
      item('Due date:', 72, 128),
      item('1 March 2025', 300, 128),
    ];
    expect(texts(items)).toEqual(['Invoice number:\tINV-0042', 'Customer:\tAcme Corporation Ltd', 'Due date:\t1 March 2025']);
  });

  it('leaves single-column text with wide word gaps alone', () => {
    const items = [
      item('This justified line has', 72, 100, 10, 110),
      item('a gap', 200, 100, 10, 25),
      item('The next line of the same paragraph runs fully across the page', 72, 112),
      item('And one more line of the paragraph runs fully across as well', 72, 124),
    ];
    expect(texts(items)).toEqual(['This justified line has a gap', 'The next line of the same paragraph runs fully across the page', 'And one more line of the paragraph runs fully across as well']);
  });
});
