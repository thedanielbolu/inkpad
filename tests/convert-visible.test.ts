/**
 * Export Text / Word must contain what the user sees: no text under applied redactions, white-out
 * or the cover of an edited line, and the text of text boxes, edited lines and fill-in text.
 */
import { describe, expect, it } from 'vitest';
import type { Obj, TextItem } from '../src/core/types';
import { docxPages } from '../src/features/convert/exporttext';
import { buildLines, documentText } from '../src/features/convert/textlayout';
import { clipItem, hidersOf, objectText, visibleText } from '../src/features/convert/visibletext';

/** Monospace item: every character is `cw` points wide, so offsets are easy to reason about. */
const mono = (str: string, x: number, y: number, size = 10, cw = 6): TextItem => ({
  str,
  x,
  y,
  w: str.length * cw,
  h: size,
  fontSize: size,
  fontFamily: 'monospace',
  angle: 0,
  origin: 'pdf',
});

let n = 0;
const obj = (o: Partial<Obj> & { type: string }): Obj => ({ id: `o${++n}`, x: 0, y: 0, w: 0, h: 0, ...o }) as Obj;

const textOf = (items: TextItem[]) => buildLines(items).map((l) => l.text);

// "SSN 123-45-6789 on file" at x=72: the number is characters 4..14, x 96..162. Glyph core is
// y 101.5..107.5 (baseline at 108).
const SSN = mono('SSN 123-45-6789 on file', 72, 100);
const numberRect = { x: 95, y: 98, w: 68, h: 12 };

describe('convert: visible text for export', () => {
  it('drops text under an applied redaction and keeps the rest of the line', () => {
    const red = obj({ type: 'redact', state: 'applied', rects: [numberRect], ...numberRect });
    const out = visibleText([SSN], [red]);
    expect(out.map((i) => i.str)).toEqual(['SSN ', ' on file']);
    // The removed span leaves a column-sized gap, so the two halves are tab-separated.
    expect(textOf(out)).toEqual(['SSN\ton file']);
    expect(documentText([out])).not.toMatch(/123|45|6789/);
  });

  it('keeps text under a redaction that is only marked', () => {
    const marked = obj({ type: 'redact', state: 'marked', rects: [numberRect], ...numberRect });
    expect(visibleText([SSN], [marked])).toEqual([SSN]);
  });

  it('uses every rect of a multi-line redaction, not just its union', () => {
    const lines = [mono('first line secret', 72, 100), mono('middle line kept!', 72, 114), mono('third line secret', 72, 128)];
    // Union covers all three lines, but only the two "secret" words are marked.
    const rects = [
      { x: 137, y: 99, w: 38, h: 11 },
      { x: 137, y: 127, w: 38, h: 11 },
    ];
    const red = obj({ type: 'redact', state: 'applied', rects, x: 137, y: 99, w: 38, h: 39 });
    expect(textOf(visibleText(lines, [red]))).toEqual(['first line', 'middle line kept!', 'third line']);
  });

  it('does not drop a line that a redaction of the line above merely touches', () => {
    const red = obj({ type: 'redact', state: 'applied', rects: [{ x: 60, y: 88, w: 300, h: 13 }], x: 60, y: 88, w: 300, h: 13 });
    expect(visibleText([SSN], [red])).toEqual([SSN]);
  });

  it('hides text under opaque white-out but not under a faint one', () => {
    const wo = obj({ type: 'whiteout', ...numberRect });
    expect(textOf(visibleText([SSN], [wo]))).toEqual(['SSN\ton file']);
    const faint = obj({ type: 'whiteout', ...numberRect, opacity: 0.3 });
    expect(visibleText([SSN], [faint])).toEqual([SSN]);
  });

  it('replaces white-out + text box edits with the new wording', () => {
    const total = mono('Total: $500', 72, 100);
    // "$500" is characters 7..10 (x 114..138).
    const wo = obj({ type: 'whiteout', x: 113, y: 98, w: 27, h: 13 });
    const box = obj({ type: 'textbox', x: 114, y: 99, w: 30, h: 12, text: '$450', size: 10, lineHeight: 1.2, padding: 0, family: 'courier' });
    expect(textOf(visibleText([total], [wo, box]))).toEqual(['Total: $450']);
    // A text box below the white-out is hidden by it.
    expect(textOf(visibleText([total], [box, wo]))).toEqual(['Total:']);
  });

  it('exports the replacement text of an edited line instead of the original', () => {
    const total = mono('Total: $500', 72, 100);
    const edit = obj({
      type: 'textedit',
      x: 72,
      y: 99,
      w: 66,
      h: 12,
      text: 'Total: $450',
      original: 'Total: $500',
      size: 10,
      lineHeight: 1.2,
      padding: 0,
      family: 'courier',
      cover: { x: 71, y: 99.5, w: 68, h: 11 },
    });
    const out = visibleText([total], [edit]);
    expect(textOf(out)).toEqual(['Total: $450']);
    expect(documentText([out])).not.toContain('500');
    // A deleted line (empty replacement) leaves nothing behind.
    expect(visibleText([total], [{ ...edit, text: '' }])).toEqual([]);
  });

  it('adds fill-in text and multi-line text boxes in reading order', () => {
    const label = mono('Name:', 72, 100);
    const fill = obj({ type: 'filltext', x: 110, y: 98, w: 80, h: 14, text: 'Jane Doe', size: 10, lineHeight: 1.2, padding: 1, family: 'helvetica' });
    const note = obj({ type: 'textbox', x: 72, y: 140, w: 200, h: 30, text: 'Line one\nLine two', size: 10, lineHeight: 1.2, padding: 2, family: 'helvetica' });
    expect(textOf(visibleText([label], [note, fill]))).toEqual(['Name: Jane Doe', 'Line one', 'Line two']);
  });

  it('places rotated fill-in text along its direction', () => {
    const [t] = objectText(obj({ type: 'filltext', x: 300, y: 100, w: 14, h: 80, rot: 90, text: 'Side', size: 10, lineHeight: 1.2, padding: 0 }));
    expect(t.angle).toBeCloseTo(Math.PI / 2);
    expect(t.str).toBe('Side');
    // The baseline start (items are anchored one ascent "up" from it) lies inside the object's box.
    const bx = t.x + 0.8 * t.h * Math.sin(t.angle);
    const by = t.y + 0.8 * t.h * Math.cos(t.angle);
    expect(bx).toBeGreaterThanOrEqual(300);
    expect(bx).toBeLessThanOrEqual(314);
    expect(by).toBeGreaterThanOrEqual(100);
    expect(by).toBeLessThanOrEqual(180);
  });

  it('flows into the Word export too', () => {
    const red = obj({ type: 'redact', state: 'applied', rects: [numberRect], ...numberRect });
    const { pages } = docxPages([visibleText([SSN], [red])]);
    expect(pages[0].map((p) => p.text)).toEqual(['SSN\ton file']);
  });

  it('ignores objects that do not hide or add text, and malformed ones', () => {
    expect(hidersOf(obj({ type: 'highlight', x: 0, y: 0, w: 500, h: 500 }))).toEqual([]);
    expect(hidersOf(obj({ type: 'redact', state: 'applied', rects: [{ x: NaN, y: 0, w: 1, h: 1 }] }))).toEqual([]);
    expect(objectText(obj({ type: 'textbox', x: 0, y: 0, text: '   ' }))).toEqual([]);
    expect(clipItem(SSN, [])).toEqual([SSN]);
  });
});
