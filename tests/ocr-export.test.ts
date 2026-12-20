// @vitest-environment node
/**
 * Saved OCR text against the real pdf.js (legacy build, in-process worker): words written as
 * invisible text land where the editor shows them, on /Rotate pages and on pages recognised
 * rotated, and text outside Helvetica's character set stays searchable.
 */
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import type { Rot } from '../src/core/types';
import { textFrame, type OcrWord } from '../src/features/ocr/geom';
import { drawInvisibleWords } from '../src/features/ocr/pdfwrite';

async function pdfjs() {
  const lib: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // @ts-expect-error the worker build ships no type declarations
  if (!(globalThis as any).pdfjsWorker) (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return lib;
}

async function open(bytes: Uint8Array) {
  const lib = await pdfjs();
  return lib.getDocument({ data: bytes.slice(), isEvalSupported: false, enableXfa: false }).promise;
}

/** Build a page, write words like the export hook does, and read the text back in display space. */
async function roundTrip(size: [number, number], pageRotate: number, words: OcrWord[], rot: Rot) {
  const src = await PDFDocument.create();
  const p = src.addPage(size);
  p.drawText('x', { x: 5, y: 5, size: 4 });
  p.setRotation(degrees(pageRotate));
  const bytes = await src.save();

  // Display -> PDF mapping exactly as core export does for vector pages.
  const before = await open(bytes);
  const vp = (await before.getPage(1)).getViewport({ scale: 1 });
  const toPdf = (x: number, y: number) => {
    const [px, py] = vp.convertToPdfPoint(x, y);
    return { x: px, y: py };
  };
  const out = await PDFDocument.load(bytes);
  const font = await out.embedFont(StandardFonts.Helvetica);
  const n = drawInvisibleWords(out.getPage(0), font, words, rot, toPdf, pageRotate);
  const saved = await out.save();

  const lib = await pdfjs();
  const doc = await open(saved);
  const page = await doc.getPage(1);
  const view = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const items = (tc.items as any[])
    .filter((it) => it.str && it.str.trim() && it.str !== 'x')
    .map((it) => {
      const tx = lib.Util.transform(view.transform, it.transform);
      return { str: it.str as string, x: tx[4], y: tx[5], angle: Math.atan2(tx[1], tx[0]), width: it.width as number };
    });
  const ops = await page.getOperatorList();
  const trIndex = ops.fnArray.indexOf(lib.OPS.setTextRenderingMode);
  return { n, items, size: [view.width, view.height], invisible: trIndex >= 0 && ops.argsArray[trIndex][0] === 3 };
}

const near = (a: number, b: number, tol = 0.6) => expect(Math.abs(a - b), `${a} ≈ ${b}`).toBeLessThan(tol);

describe('invisible OCR text in saved PDFs', () => {
  it('lands on the word boxes of a /Rotate 90 page', async () => {
    // Display size of a portrait page with /Rotate 90 is 792 x 612.
    const words: OcrWord[] = [
      { t: 'Hello', x: 100, y: 100, w: 60, h: 14, b: 11, c: 90 },
      { t: 'world', x: 170, y: 100, w: 62, h: 14, b: 11, c: 90, e: 1 },
      { t: 'Привет', x: 100, y: 130, w: 60, h: 14, b: 11, c: 90 },
      { t: 'café', x: 100, y: 160, w: 40, h: 14, b: 11, c: 90, e: 1 },
    ];
    const r = await roundTrip([612, 792], 90, words, 0);
    expect(r.size).toEqual([792, 612]);
    expect(r.n).toBe(4);
    expect(r.invisible).toBe(true);
    const text = r.items.map((i) => i.str).join('');
    expect(text).toContain('Hello');
    expect(text).toContain('world');
    expect(text).toContain('café');
    expect(text).toContain('Привет');
    for (const w of words) {
      const it = r.items.find((i) => i.str.trim() === w.t)!;
      expect(it, w.t).toBeTruthy();
      near(it.x, w.x);
      near(it.y, w.y + w.b!);
      near(it.angle, 0, 0.01);
    }
  });

  it('writes words recognised on a page the user turned 90° so they run up the page', async () => {
    // A 612 x 792 page shown rotated 90° clockwise: the word "Total" reads upright in the view.
    const word: OcrWord = { t: 'Total', x: 200, y: 632, w: 14, h: 60, b: 11, c: 88, e: 1 };
    const r = await roundTrip([612, 792], 0, [word], 90);
    const f = textFrame(word, 90);
    const it = r.items.find((i) => i.str.trim() === 'Total')!;
    expect(it).toBeTruthy();
    near(it.x, f.bx);
    near(it.y, f.by);
    near(it.angle, -Math.PI / 2, 0.01);
  });

  it('combines the page /Rotate with the recognition rotation', async () => {
    // /Rotate 270 page (display 792 x 612) recognised while shown turned 180°.
    const word: OcrWord = { t: 'Due', x: 300, y: 200, w: 30, h: 12, b: 9, c: 90, e: 1 };
    const r = await roundTrip([612, 792], 270, [word], 180);
    const f = textFrame(word, 180);
    const it = r.items.find((i) => i.str.trim() === 'Due')!;
    expect(it).toBeTruthy();
    near(it.x, f.bx);
    near(it.y, f.by);
    near(Math.abs(it.angle), Math.PI, 0.01);
  });

  it('keeps mixed scripts, including supplementary characters, searchable in the saved file', async () => {
    const lines = ['中文', 'Łódź2026', '東京𠮷', 'مرحبا', 'Łódź 2026'];
    const words = lines.map((t, i) => ({ t, x: 10, y: 10 + i * 30, w: 70, h: 12, c: 90, e: 1 as const }));
    const r = await roundTrip([612, 792], 0, words, 0);
    expect(r.n).toBe(lines.length);
    expect(r.invisible).toBe(true);
    // pdf.js can split a single OCR box into multiple text runs at spaces.
    expect(r.items.map(i => i.str).join(' ')).toBe(lines.join(' '));
    for (const item of r.items.slice(0, 4)) near(item.width, 70);
  });

  it('preserves more distinct characters than one font subset can hold', async () => {
    const lines = Array.from({ length: 15 }, (_, row) =>
      Array.from({ length: 20 }, (_, col) => String.fromCodePoint(0x4e00 + row * 20 + col)).join(''));
    const words = lines.map((t, i) => ({ t, x: 10, y: 10 + i * 30, w: 210, h: 12, c: 90, e: 1 as const }));
    const r = await roundTrip([612, 792], 0, words, 0);
    expect(r.items.map(i => i.str).join('')).toEqual(lines.join(''));
  });
});
