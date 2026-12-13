import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { baselineRatio, type ExportCtx, type TextDrawOptions } from '../src/core/export';
import { layoutOf, renderTextContent, exportTextContent, syncTextSize, textHandleDrag, type TextObj } from '../src/features/edit/text';
import { imagePlacement, normRot, syncImage } from '../src/features/edit/image';
import { normalizeUrl } from '../src/features/edit/link';
import { readEditorText } from '../src/features/edit/editor';

function textbox(patch: Partial<TextObj> = {}): TextObj {
  const o: TextObj = {
    id: 't1', type: 'textbox', x: 50, y: 80, w: 10, h: 10,
    text: 'Quarterly revenue grew by twelve percent compared with last year.',
    family: 'helvetica', size: 12, color: '#123456', align: 'left', lineHeight: 1.2, padding: 2, widthMode: 'fixed',
    ...patch,
  } as TextObj;
  if (o.widthMode === 'fixed' && !patch.w) o.w = 150;
  syncTextSize(o);
  return o;
}

interface Call { kind: 'text' | 'rect'; text?: string; o?: TextDrawOptions; rect?: number[]; style?: any }

function fakeCtx(calls: Call[]): ExportCtx {
  return {
    async drawText(text: string, o: TextDrawOptions) { calls.push({ kind: 'text', text, o }); },
    drawRect(x: number, y: number, w: number, h: number, style: any) { calls.push({ kind: 'rect', rect: [x, y, w, h], style }); },
  } as unknown as ExportCtx;
}

describe('textbox export', () => {
  it('writes exactly the laid-out lines at the line positions', async () => {
    const o = textbox();
    const L = layoutOf(o);
    expect(L.lines.length).toBeGreaterThan(2);
    const calls: Call[] = [];
    await exportTextContent(o, fakeCtx(calls));
    const texts = calls.filter((c) => c.kind === 'text');
    expect(texts.map((c) => c.text)).toEqual(L.lines.filter(Boolean));
    texts.forEach((c, i) => {
      expect(c.o!.x).toBeCloseTo(o.x + 2);
      expect(c.o!.y).toBeCloseTo(o.y + 2 + i * 12 * 1.2);
      expect(c.o).toMatchObject({ size: 12, family: 'helvetica', color: '#123456', lineHeight: 1.2, padding: 0 });
    });
    expect(o.h).toBeCloseTo(L.lines.length * 14.4 + 4);
  });

  it('matches the DOM: same lines at the same positions (scaled)', async () => {
    for (const align of ['left', 'center', 'right'] as const) {
      const o = textbox({ align, underline: true, bold: true, borderOn: true, borderWidth: 1.5, backgroundOn: true, background: '#ffeeaa' });
      const el = document.createElement('div');
      const s = 2;
      renderTextContent(o, el, s);
      const dom = Array.from(el.querySelectorAll<HTMLElement>('.edit-line')).map((d) => ({ text: d.textContent, x: parseFloat(d.style.left) / s, y: parseFloat(d.style.top) / s }));
      const calls: Call[] = [];
      await exportTextContent(o, fakeCtx(calls));
      const pdf = calls.filter((c) => c.kind === 'text').map((c) => ({ text: c.text, x: c.o!.x - o.x, y: c.o!.y - o.y }));
      expect(pdf.length).toBe(dom.length);
      pdf.forEach((p, i) => {
        expect(p.text).toBe(dom[i].text);
        expect(p.x).toBeCloseTo(dom[i].x, 6);
        expect(p.y).toBeCloseTo(dom[i].y, 6);
      });
      // Background, border, then one underline per line.
      const rects = calls.filter((c) => c.kind === 'rect');
      expect(rects[0].style).toMatchObject({ fill: '#ffeeaa' });
      expect(rects[1].style).toMatchObject({ stroke: '#000000', strokeWidth: 1.5 });
      const ul = el.querySelectorAll<HTMLElement>('.edit-uline');
      expect(rects.length - 2).toBe(ul.length);
      const base = baselineRatio('helvetica', 1.2, true, false) * 12;
      expect(rects[2].rect![1]).toBeCloseTo(o.y + 3.5 + base + 0.1 * 12);
      expect(parseFloat(ul[0].style.top) / s).toBeCloseTo(rects[2].rect![1] - o.y, 6);
    }
  });

  it('auto width boxes do not wrap and fit their text', () => {
    const o = textbox({ widthMode: 'auto', text: 'One line\nand another, longer line' });
    const L = layoutOf(o);
    expect(L.lines).toEqual(['One line', 'and another, longer line']);
    expect(o.w).toBeCloseTo(Math.max(...L.widths) + 4);
  });

  it('resizing from an edge switches to a fixed, re-wrapped width', () => {
    const o = textbox({ widthMode: 'auto', text: 'alpha beta gamma delta' });
    const lines0 = layoutOf(o).lines.length;
    textHandleDrag(o, 'e', o.x + 60);
    expect(o.widthMode).toBe('fixed');
    expect(o.w).toBeCloseTo(60);
    expect(layoutOf(o).lines.length).toBeGreaterThan(lines0);
    expect(o.h).toBeCloseTo(layoutOf(o).lh);
  });

  it('the exported lines can be drawn with the standard fonts', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const o = textbox({ bold: true, text: 'Café prices rose 5 € this year — again.' });
    const calls: Call[] = [];
    await exportTextContent(o, fakeCtx(calls));
    for (const c of calls) if (c.kind === 'text') page.drawText(c.text!, { x: 10, y: 10, size: 12, font });
    const bytes = await doc.save();
    expect(bytes.length).toBeGreaterThan(500);
  });
});

describe('editor text', () => {
  it('reads text nodes and line breaks, ignoring the sentinel', () => {
    const box = document.createElement('div');
    box.innerHTML = 'one<br>two\nthree<div>four</div><br data-sentinel="1">';
    expect(readEditorText(box)).toBe('one\ntwo\nthree\nfour');
  });
});

describe('images', () => {
  it('normalises rotation and swaps the box around its centre', () => {
    expect(normRot(450)).toBe(90);
    expect(normRot(-90)).toBe(270);
    const o: any = { x: 100, y: 100, w: 200, h: 100, rotation: 90, rotApplied: 0 };
    expect(syncImage(o)).toBe(true);
    expect(o).toMatchObject({ x: 150, y: 50, w: 100, h: 200, rotApplied: 90 });
    expect(syncImage(o)).toBe(false);
  });
  it('places the pdf-lib origin at the rotated bottom-left corner', () => {
    const box = { x: 10, y: 20, w: 100, h: 50 };
    expect(imagePlacement(box, 0)).toEqual({ iw: 100, ih: 50, ox: 10, oy: 70 });
    expect(imagePlacement(box, 90)).toEqual({ iw: 50, ih: 100, ox: 10, oy: 20 });
    expect(imagePlacement(box, 180)).toEqual({ iw: 100, ih: 50, ox: 110, oy: 20 });
    expect(imagePlacement(box, 270)).toEqual({ iw: 50, ih: 100, ox: 110, oy: 70 });
  });
});

describe('links', () => {
  it('normalises addresses and rejects script URLs', () => {
    expect(normalizeUrl('example.com/a')).toBe('https://example.com/a');
    expect(normalizeUrl('https://x.org')).toBe('https://x.org');
    expect(normalizeUrl('ann@example.com')).toBe('mailto:ann@example.com');
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('nothing')).toBeNull();
  });
});
