import { describe, expect, it } from 'vitest';
import { alignX, layoutBlock, normalizeText, wrapText } from '../src/features/edit/layout';
import { canEncode, measureText, measurer } from '../src/features/edit/measure';
import { analyseColors, groupLines, guessFont, lineAt } from '../src/features/edit/lines';
import type { TextItem } from '../src/core/types';

const mono = (s: string) => s.length; // 1 unit per character

describe('wrapText', () => {
  it('keeps paragraphs and trims trailing spaces without a width', () => {
    expect(wrapText('a b  \nc\r\nd', null, mono)).toEqual(['a b', 'c', 'd']);
    expect(wrapText('  indented', null, mono)).toEqual(['  indented']);
    expect(wrapText('', null, mono)).toEqual(['']);
  });

  it('breaks after spaces, letting the spaces hang', () => {
    expect(wrapText('hello world foo', 11, mono)).toEqual(['hello world', 'foo']);
    expect(wrapText('hello world foo', 10, mono)).toEqual(['hello', 'world foo']);
    expect(wrapText('aa    bb', 2, mono)).toEqual(['aa', 'bb']);
  });

  it('moves a long word to its own line, then breaks it between characters', () => {
    expect(wrapText('abcdefghij', 4, mono)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapText('ab cdefghij', 4, mono)).toEqual(['ab', 'cdef', 'ghij']);
  });

  it('keeps empty lines from hard breaks', () => {
    expect(wrapText('a\n\nb', 5, mono)).toEqual(['a', '', 'b']);
  });

  it('normalises tabs, NBSP and zero-width characters', () => {
    expect(normalizeText('a\tb c​d\r\n')).toEqual('a    b cd\n');
  });

  it('never returns a line wider than the box (real font metrics)', () => {
    const m = measurer({ family: 'helvetica' }, 12);
    const text = 'The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs.';
    for (const width of [40, 80, 123.4, 200]) {
      const lines = wrapText(text, width, m);
      expect(lines.join(' ').replace(/\s+/g, ' ')).toBe(text);
      for (const l of lines) if (l.length > 1) expect(m(l)).toBeLessThanOrEqual(width + 1e-6);
    }
  });
});

describe('layoutBlock', () => {
  const base = { size: 10, lineHeight: 1.2, padding: 2, borderWidth: 1 };
  it('sizes auto boxes to the widest line', () => {
    const L = layoutBlock({ ...base, text: 'abc\nabcdef', widthMode: 'auto' }, mono);
    expect(L.lines).toEqual(['abc', 'abcdef']);
    expect(L.inset).toBe(3);
    expect(L.lw).toBe(6 + 6);
    expect(L.lh).toBeCloseTo(2 * 12 + 6);
  });
  it('wraps fixed boxes inside padding and border', () => {
    const L = layoutBlock({ ...base, text: 'aaaa bbbb', widthMode: 'fixed', boxWidth: 14 }, mono);
    expect(L.lw).toBe(14);
    expect(L.lines).toEqual(['aaaa', 'bbbb']);
    expect(L.lh).toBeCloseTo(2 * 12 + 6);
  });
  it('aligns lines', () => {
    expect(alignX('left', 100, 3, 40)).toBe(3);
    expect(alignX('center', 100, 3, 40)).toBe(30);
    expect(alignX('right', 100, 3, 40)).toBe(57);
  });
});

describe('measure', () => {
  it('uses standard-font advances without kerning when no canvas is available', () => {
    // Helvetica AFM: H 722, e 556, l 222, l 222, o 556.
    expect(measureText('Hello', { family: 'helvetica' }, 10)).toBeCloseTo(22.78, 2);
    expect(measureText('AV', { family: 'courier' }, 10)).toBeCloseTo(12, 5);
    expect(measureText('AV', { family: 'helvetica', bold: true }, 10)).toBeCloseTo(13.89, 2);
  });
  it('knows what the standard fonts can encode', () => {
    expect(canEncode({ family: 'times' }, 'Café €5')).toBe(true);
    expect(canEncode({ family: 'times' }, '中文')).toBe(false);
  });
});

const item = (str: string, x: number, y: number, w: number, extra: Partial<TextItem> = {}): TextItem => ({ str, x, y, w, h: 10, fontSize: 10, angle: 0, origin: 'pdf', ...extra });

describe('groupLines', () => {
  it('joins items of one line and splits lines and columns', () => {
    const res = groupLines([
      item('Hello', 10, 10, 25),
      item('world', 38, 10, 25, { eol: true }),
      item('Second', 10, 24, 30),
      item('far column', 300, 24, 50),
      item('up', 100, 100, 10, { angle: Math.PI / 2 }),
    ]);
    expect(res.lines.map((l) => l.text)).toEqual(['Hello world', 'Second', 'far column']);
    expect(res.lines[0]).toMatchObject({ x: 10, y: 10, w: 53, h: 10 });
    expect(res.rotated).toHaveLength(1);
    expect(lineAt(res, 40, 15)?.text).toBe('Hello world');
    expect(lineAt(res, 200, 15)).toBeNull();
  });
});

describe('guessFont', () => {
  it('maps font names to standard families and styles', () => {
    expect(guessFont('ABCDEF+TimesNewRomanPS-BoldItalicMT', 'serif')).toEqual({ family: 'times', bold: true, italic: true });
    expect(guessFont('Arial-BoldMT', 'sans-serif')).toEqual({ family: 'helvetica', bold: true, italic: false });
    expect(guessFont('CourierNewPSMT', 'monospace')).toEqual({ family: 'courier', bold: false, italic: false });
    expect(guessFont('g_d0_f1', 'serif')).toEqual({ family: 'times', bold: false, italic: false });
    expect(guessFont('g_d0_f2', 'sans-serif', { italic: true })).toEqual({ family: 'helvetica', bold: false, italic: true });
  });
});

describe('analyseColors', () => {
  it('finds the background and the text colour', () => {
    const W = 20, H = 10;
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([250, 245, 230, 255], i * 4); // cream page
    for (let x = 6; x < 14; x++) data.set([200, 20, 20, 255], (5 * W + x) * 4); // red glyph strokes
    expect(analyseColors(data, W, H, { x0: 2, y0: 2, x1: 18, y1: 8 })).toEqual({ bg: '#faf5e6', fg: '#c81414' });
  });
  it('treats a transparent canvas as a white page', () => {
    const data = new Uint8ClampedArray(4 * 4 * 4);
    expect(analyseColors(data, 4, 4, { x0: 0, y0: 0, x1: 4, y1: 4 })).toEqual({ bg: '#ffffff', fg: '#000000' });
  });
});
