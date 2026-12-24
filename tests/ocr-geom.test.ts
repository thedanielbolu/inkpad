/**
 * OCR geometry: render scale, Tesseract pixel boxes -> page display coordinates (with the page
 * shown rotated), text frames, TextItems, font-size fitting, encodable text and redactions.
 */
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { Page, Rot } from '../src/core/types';
import {
  displayToView,
  encodableText,
  fitFontSize,
  fitHorizontalScale,
  hasPageText,
  ocrScale,
  textFrame,
  viewRectToDisplay,
  viewToDisplay,
  visibleWords,
  wordToTextItem,
  wordsFromBlocks,
  type OcrWord,
  type TBlock,
} from '../src/features/ocr/geom';

const ROTS: Rot[] = [0, 90, 180, 270];

/** One line of Tesseract output (pixel boxes). */
function blocks(words: { text: string; x0: number; y0: number; x1: number; y1: number; conf?: number }[], baselineY?: number): TBlock[] {
  const x0 = Math.min(...words.map((w) => w.x0)), x1 = Math.max(...words.map((w) => w.x1));
  const y0 = Math.min(...words.map((w) => w.y0)), y1 = Math.max(...words.map((w) => w.y1));
  return [
    {
      paragraphs: [
        {
          lines: [
            {
              bbox: { x0, y0, x1, y1 },
              baseline: baselineY === undefined ? undefined : { x0, y0: baselineY, x1, y1: baselineY, has_baseline: true },
              words: words.map((w) => ({ text: w.text, confidence: w.conf ?? 90, bbox: { x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 } })),
            },
          ],
        },
      ],
    },
  ];
}

/** The core/navigate convention for rotated TextItems: bounding box of the glyph run. */
function itemBox(it: { x: number; y: number; w: number; h: number; angle: number }) {
  const sin = Math.sin(it.angle), cos = Math.cos(it.angle);
  const asc = 0.8 * it.h;
  const bx = it.x - asc * sin, by = it.y + asc * cos;
  const ux = sin, uy = -cos;
  const pts: number[][] = [];
  for (const s of [0, it.w]) for (const t of [-0.2 * it.h, asc]) pts.push([bx + s * cos + t * ux, by + s * sin + t * uy]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

const close = (a: Record<string, number>, b: Record<string, number>, d = 0.02) => {
  for (const k of Object.keys(b)) expect(a[k], k).toBeCloseTo(b[k], d < 0.05 ? 2 : 1);
};

describe('ocrScale', () => {
  it('uses about 300 dpi for ordinary pages', () => {
    expect(ocrScale(612, 792)).toBeCloseTo(300 / 72, 5);
  });
  it('keeps the canvas under 30 megapixels', () => {
    const s = ocrScale(2384, 3370); // A0
    expect(s).toBeLessThan(300 / 72);
    expect(2384 * s * 3370 * s).toBeLessThanOrEqual(30_000_000 + 1);
  });
  it('keeps each side under the canvas limit', () => {
    const s = ocrScale(100, 14400);
    expect(14400 * s).toBeLessThanOrEqual(16_000 + 1e-6);
  });
});

describe('view <-> display', () => {
  it('round-trips points for every rotation', () => {
    for (const rot of ROTS) {
      const [u, v] = displayToView(123, 45, rot, 612, 792);
      expect(viewToDisplay(u, v, rot, 612, 792)).toEqual([123, 45]);
    }
  });
  it('maps view corners onto display corners', () => {
    // Rotated 90° clockwise the view is 792 x 612; its top-left is the display bottom-left.
    expect(viewToDisplay(0, 0, 90, 612, 792)).toEqual([0, 792]);
    expect(viewToDisplay(0, 0, 180, 612, 792)).toEqual([612, 792]);
    expect(viewToDisplay(0, 0, 270, 612, 792)).toEqual([612, 0]);
    expect(viewRectToDisplay({ x: 0, y: 0, w: 792, h: 612 }, 90, 612, 792)).toEqual({ x: 0, y: 0, w: 612, h: 792 });
  });
});

describe('wordsFromBlocks (pixel boxes -> page display coordinates)', () => {
  const line = blocks(
    [
      { text: 'Hello', x0: 400, y0: 800, x1: 640, y1: 856 },
      { text: 'world', x0: 680, y0: 808, x1: 928, y1: 856 },
    ],
    844,
  );

  it('converts an upright page (pixels / scale) and marks line ends', () => {
    const words = wordsFromBlocks(line, 4, 0, 612, 792);
    expect(words).toHaveLength(2);
    close(words[0] as any, { x: 100, y: 200, w: 60, h: 14, b: 11 });
    // Same line: same height as the line (even highlights).
    close(words[1] as any, { x: 170, y: 200, w: 62, h: 14 });
    expect(words[0].e).toBeUndefined();
    expect(words[1].e).toBe(1);
    expect(words[0].c).toBe(90);
  });

  it('converts pages recognised rotated 90° back into display space', () => {
    // The user turned a 612 x 792 page 90° clockwise; Tesseract saw the 792 x 612 view.
    const [w] = wordsFromBlocks(line, 4, 90, 612, 792);
    close(w as any, { x: 200, y: 632, w: 14, h: 60, b: 11 });
    const f = textFrame(w, 90);
    // Text runs up the display page, starting at the bottom; the baseline is 11 pt in from the left edge.
    close(f as any, { len: 60, height: 14, bx: 211, by: 692, tlx: 200, tly: 692 });
    expect(f.angle).toBeCloseTo(-Math.PI / 2);
    // The baseline origin maps back to the view's baseline origin (100, 211).
    expect(displayToView(f.bx, f.by, 90, 612, 792).map((v) => Math.round(v * 100) / 100)).toEqual([100, 211]);
  });

  it('handles 180° and 270°', () => {
    const [a] = wordsFromBlocks(line, 4, 180, 612, 792);
    close(a as any, { x: 612 - 160, y: 792 - 214, w: 60, h: 14 });
    const fa = textFrame(a, 180);
    close(fa as any, { bx: 612 - 100, by: 792 - 211 });
    const [b] = wordsFromBlocks(line, 4, 270, 612, 792);
    close(b as any, { x: 612 - 214, y: 100, w: 14, h: 60 });
    const fb = textFrame(b, 270);
    close(fb as any, { bx: 612 - 211, by: 100 });
  });

  it('drops empty words and low-confidence noise but keeps real low-confidence words', () => {
    const words = wordsFromBlocks(
      blocks([
        { text: '  ', x0: 0, y0: 0, x1: 10, y1: 10 },
        { text: '|~', x0: 20, y0: 0, x1: 30, y1: 10, conf: 3 },
        { text: 'Invoice', x0: 40, y0: 0, x1: 90, y1: 10, conf: 5 },
      ]),
      1,
      0,
      612,
      792,
    );
    expect(words.map((w) => w.t)).toEqual(['Invoice']);
  });

  it('keeps each word box on skewed lines', () => {
    const skew = blocks([
      { text: 'up', x0: 0, y0: 100, x1: 40, y1: 120 },
      { text: 'hill', x0: 50, y0: 40, x1: 90, y1: 60 },
    ]);
    const words = wordsFromBlocks(skew, 1, 0, 612, 792);
    expect(words[0]).toMatchObject({ y: 100, h: 20 });
    expect(words[1]).toMatchObject({ y: 40, h: 20 });
  });
});

describe('wordToTextItem', () => {
  const word: OcrWord = { t: 'Hello', x: 200, y: 632, w: 14, h: 60, c: 90, e: 1 };
  it('is the word box for upright text', () => {
    const it = wordToTextItem({ t: 'Hi', x: 10, y: 20, w: 30, h: 12, c: 80 }, 0);
    expect(it).toMatchObject({ str: 'Hi', x: 10, y: 20, w: 30, h: 12, angle: 0, origin: 'ocr', eol: false });
  });
  it('places rotated words so search highlights cover the box', () => {
    for (const rot of ROTS) {
      const box = rot === 90 || rot === 270 ? word : { ...word, w: 60, h: 14 };
      const it = wordToTextItem(box, rot);
      expect(it.eol).toBe(true);
      close(itemBox(it), { x: box.x, y: box.y, w: box.w, h: box.h });
    }
  });
});

describe('font fitting', () => {
  it('fits the width and caps by the height', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const w1 = font.widthOfTextAtSize('Hello', 1);
    // Narrow box: the width decides.
    const narrow = fitFontSize(w1, 20, 14);
    expect(font.widthOfTextAtSize('Hello', narrow)).toBeCloseTo(20, 5);
    expect(narrow).toBeLessThan(14);
    // Wide box: capped by the height, then stretched horizontally to the box width.
    const wide = fitFontSize(w1, 60, 14);
    expect(wide).toBe(14);
    const z = fitHorizontalScale(w1, wide, 60);
    expect((font.widthOfTextAtSize('Hello', wide) * z) / 100).toBeCloseTo(60, 5);
    expect(fitHorizontalScale(w1, narrow, 20)).toBeCloseTo(100, 5);
  });
  it('rejects empty or degenerate boxes', () => {
    expect(fitFontSize(0, 10, 10)).toBe(0);
    expect(fitFontSize(2, 0, 10)).toBe(0);
    expect(fitFontSize(2, 0.5, 10)).toBe(0);
  });
});

describe('encodable text', () => {
  it('keeps only characters the font can encode', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const can = (ch: string) => {
      try {
        font.encodeText(ch);
        return true;
      } catch {
        return false;
      }
    };
    expect(encodableText('café €5', can)).toBe('café €5');
    expect(encodableText('Привет', can)).toBe('');
    expect(encodableText('中文abc', can)).toBe('abc');
    expect(encodableText('a\u0007b', can)).toBe('ab');
  });
});

describe('redactions and page text', () => {
  const page = (objs: any[]): Page => ({
    id: 'p1',
    src: 's',
    index: 0,
    rotate: 0,
    w: 612,
    h: 792,
    objs,
    data: {
      ocr: {
        lang: 'eng',
        at: 1,
        words: [
          { t: 'secret', x: 100, y: 100, w: 40, h: 12, c: 90 },
          { t: 'public', x: 300, y: 100, w: 40, h: 12, c: 90 },
        ],
      },
    },
  });
  it('hides words under applied redactions only', () => {
    const marked = { id: 'r', type: 'redact', state: 'marked', x: 95, y: 95, w: 50, h: 20, rects: [{ x: 95, y: 95, w: 50, h: 20 }] };
    expect(visibleWords(page([marked])).map((w) => w.t)).toEqual(['secret', 'public']);
    const applied = { ...marked, state: 'applied' };
    expect(visibleWords(page([applied])).map((w) => w.t)).toEqual(['public']);
    // Area redactions without rects use their box.
    const area = { id: 'r2', type: 'redact', state: 'applied', x: 290, y: 90, w: 60, h: 30 };
    expect(visibleWords(page([area])).map((w) => w.t)).toEqual(['secret']);
  });
  it('counts only real pdf text as existing text', () => {
    const it = (str: string, origin = 'pdf') => ({ str, x: 0, y: 0, w: 1, h: 1, fontSize: 1, angle: 0, origin });
    expect(hasPageText([it('12')])).toBe(false);
    expect(hasPageText([it('This page has plenty of text')])).toBe(true);
    expect(hasPageText([it('This page has plenty of text', 'ocr')])).toBe(false);
  });
});
