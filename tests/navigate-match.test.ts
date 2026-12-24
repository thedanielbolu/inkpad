import { describe, expect, it } from 'vitest';
import type { TextItem } from '../src/core/types';
import { buildPageText, buildQueryRegex, charWidths, displayToPdf, findMatches, formatPageSize, itemSubRect, parsePdfDate, snippet } from '../src/features/navigate/match';

const item = (str: string, x: number, y: number, w: number, extra: Partial<TextItem> = {}): TextItem => ({ str, x, y, w, h: 10, fontSize: 10, angle: 0, origin: 'pdf', ...extra });
const close = (a: number, b: number, eps = 0.01) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('navigate: match to rect mapping', () => {
  it('maps a match inside one item using proportional widths', () => {
    const it0 = item('Hello world', 100, 50, 110);
    const [m] = findMatches([it0], 'world');
    expect(m.rects).toHaveLength(1);
    const r = m.rects[0];
    const ws = charWidths('Hello world');
    const total = ws.reduce((a, b) => a + b, 0);
    const before = ws.slice(0, 6).reduce((a, b) => a + b, 0);
    close(r.x, 100 + (110 * before) / total);
    close(r.x + r.w, 210);
    expect(r.y).toBe(50);
    expect(r.h).toBe(10);
  });

  it('narrow glyphs get narrower boxes than wide ones', () => {
    const it0 = item('iiiiWWWW', 0, 0, 100);
    const a = itemSubRect(it0, 0, 4);
    const b = itemSubRect(it0, 4, 8);
    expect(a.w).toBeLessThan(b.w);
    close(a.w + b.w, 100);
  });

  it('monospace fonts use uniform widths', () => {
    const r = itemSubRect(item('iiWW', 0, 0, 40, { fontFamily: 'monospace' }), 0, 2);
    close(r.w, 20);
  });

  it('joins items on one line and returns one rect for a spanning match', () => {
    const items = [item('quarterly ', 10, 100, 60), item('reve', 70, 100, 25), item('nue', 95, 100, 20)];
    const ms = findMatches(items, 'quarterly revenue');
    expect(ms).toHaveLength(1);
    expect(ms[0].rects).toHaveLength(1);
    const r = ms[0].rects[0];
    close(r.x, 10);
    close(r.x + r.w, 115);
  });

  it('inserts a space between gapped items but not between touching ones', () => {
    const pt = buildPageText([item('foo', 0, 0, 20), item('bar', 30, 0, 20), item('baz', 50, 0, 20)]);
    expect(pt.text).toBe('foo barbaz');
    expect(findMatches(pt.items, 'foo bar')).toHaveLength(1);
  });

  it('separates lines and gives one rect per line for matches across lines', () => {
    const items = [item('first line ends with', 0, 0, 120, { eol: true }), item('next line', 0, 14, 60)];
    const pt = buildPageText(items);
    expect(pt.text).toBe('first line ends with\nnext line');
    const [m] = findMatches(items, 'with next');
    expect(m.rects).toHaveLength(2);
    expect(m.rects[0].y).toBe(0);
    expect(m.rects[1].y).toBe(14);
  });

  it('detects new lines from geometry when eol is missing', () => {
    const pt = buildPageText([item('alpha', 0, 0, 30), item('beta', 0, 20, 25)]);
    expect(pt.text).toBe('alpha\nbeta');
  });

  it('honours match case and whole words', () => {
    const items = [item('The theme of the Theatre', 0, 0, 150)];
    expect(findMatches(items, 'the')).toHaveLength(4);
    expect(findMatches(items, 'the', { matchCase: true })).toHaveLength(2);
    expect(findMatches(items, 'the', { wholeWords: true })).toHaveLength(2);
    expect(findMatches(items, 'The', { wholeWords: true, matchCase: true })).toHaveLength(1);
  });

  it('escapes regex characters and ignores empty queries', () => {
    expect(buildQueryRegex('   ')).toBeNull();
    expect(findMatches([item('cost (USD) is $5.00', 0, 0, 100)], '(usd)')).toHaveLength(1);
    expect(findMatches([item('a.b axb', 0, 0, 100)], 'a.b')).toHaveLength(1);
  });

  it('bounds rotated text with an axis-aligned rect', () => {
    // Text running downwards (90°) starts one ascent to the right of the baseline.
    const it90 = item('ABCD', 100 + 8, 200, 40, { angle: Math.PI / 2 });
    const r = itemSubRect(it90, 0, 4);
    close(r.y, 200);
    close(r.h, 40);
    close(r.w, 10);
    close(r.x, 100 - 2); // baseline x=100, descent 2 to the left, ascent 8 to the right
  });

  it('builds snippets with context', () => {
    const text = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu';
    const s = snippet(text, text.indexOf('iota'), text.indexOf('iota') + 4, 12);
    expect(s.match).toBe('iota');
    expect(s.before.startsWith('…')).toBe(true);
    expect(s.after.endsWith('…')).toBe(true);
  });
});

describe('navigate: info helpers', () => {
  it('parses PDF dates', () => {
    expect(parsePdfDate("D:20230115123000+01'00'")?.toISOString()).toBe('2023-01-15T11:30:00.000Z');
    expect(parsePdfDate('D:20230115123000Z')?.toISOString()).toBe('2023-01-15T12:30:00.000Z');
    expect(parsePdfDate('garbage')).toBeNull();
  });
  it('formats page sizes', () => {
    expect(formatPageSize(612, 792)).toBe('8.50 × 11.00 in (215.9 × 279.4 mm)');
  });
  it('maps display points to PDF space for every rotation', () => {
    const box = { x: 0, y: 0, w: 600, h: 800 };
    expect(displayToPdf(10, 20, box, 0)).toEqual({ x: 10, y: 780 });
    expect(displayToPdf(10, 20, box, 90)).toEqual({ x: 20, y: 10 });
    expect(displayToPdf(10, 20, box, 180)).toEqual({ x: 590, y: 20 });
    expect(displayToPdf(10, 20, box, 270)).toEqual({ x: 580, y: 790 });
  });
});
