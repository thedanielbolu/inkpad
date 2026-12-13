import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { dateFormatOptions, formatDate, initialsOf, normalizeEditedText, safeColor } from '../src/features/fillsign/format';
import {
  anchorOfBox,
  boxForAnchor,
  contentToDisplay,
  defaultSigSize,
  dragAspectBox,
  markShape,
  normRot,
  rotateVec,
  stepSize,
  uprightRot,
  type Rot,
} from '../src/features/fillsign/geometry';
import { anchorForClick, fitBox, newFillText } from '../src/features/fillsign/filltext';
import { MAX_PER_KIND, SigLibrary, sanitizeLibrary } from '../src/features/fillsign/library';
import { lineWidth, measureTextBox } from '../src/features/fillsign/metrics';
import { drawRotatedText, pdfAngle } from '../src/features/fillsign/pdfdraw';
import { fitWithin, padRect, recolorPixels, removeWhiteBackground, trimBounds } from '../src/features/fillsign/pixels';
import type { Page } from '../src/core/types';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('fillsign date formats', () => {
  const d = new Date(2026, 2, 7); // 7 March 2026, local time
  it('formats fixed patterns', () => {
    expect(formatDate(d, 'iso')).toBe('2026-03-07');
    expect(formatDate(d, 'us')).toBe('03/07/2026');
    expect(formatDate(d, 'eu')).toBe('07/03/2026');
    expect(formatDate(d, 'eu-dot')).toBe('07.03.2026');
  });
  it('formats locale styles', () => {
    expect(formatDate(d, 'medium', 'en-US')).toBe('Mar 7, 2026');
    expect(formatDate(d, 'short', 'en-US')).toBe('3/7/26');
    expect(formatDate(d, 'long', 'en-GB')).toBe('7 March 2026');
    expect(formatDate(d, 'unknown-format', 'en-US')).toBe('Mar 7, 2026');
  });
  it('handles bad input and lists options', () => {
    expect(formatDate(new Date('nope'), 'iso')).toBe('');
    const opts = dateFormatOptions(d);
    expect(opts.map((o) => o.value)).toEqual(expect.arrayContaining(['medium', 'short', 'iso', 'us', 'eu']));
    expect(opts.find((o) => o.value === 'iso')!.label).toContain('2026-03-07');
  });
});

describe('fillsign text helpers', () => {
  it('derives initials', () => {
    expect(initialsOf('Daniel Bolu')).toBe('DB');
    expect(initialsOf('jean-luc picard')).toBe('JLP');
    expect(initialsOf('   ')).toBe('');
    expect(initialsOf('Émile Zola')).toBe('ÉZ');
  });
  it('normalises edited text and colours', () => {
    expect(normalizeEditedText('a\r\nb c​\n\n')).toBe('a\nb c');
    expect(safeColor('#1d4ed8')).toBe('#1d4ed8');
    expect(safeColor('red;background:url(x)')).toBe('#000000');
  });
});

describe('fillsign PNG trimming and background removal', () => {
  const img = (w: number, h: number) => new Uint8ClampedArray(w * h * 4);
  const setPx = (d: Uint8ClampedArray, w: number, x: number, y: number, rgba: number[]) => d.set(rgba, (y * w + x) * 4);

  it('finds the bounds of visible pixels', () => {
    const w = 10, h = 8;
    const d = img(w, h);
    setPx(d, w, 3, 2, [0, 0, 0, 255]);
    setPx(d, w, 6, 5, [0, 0, 0, 200]);
    setPx(d, w, 9, 7, [0, 0, 0, 4]); // below alphaMin: ignored
    expect(trimBounds(d, w, h)).toEqual({ x: 3, y: 2, w: 4, h: 4 });
    expect(trimBounds(img(4, 4), 4, 4)).toBeNull();
    expect(trimBounds(d, 0, 0)).toBeNull();
  });
  it('pads rects inside the image', () => {
    expect(padRect({ x: 1, y: 1, w: 2, h: 2 }, 3, 5, 5)).toEqual({ x: 0, y: 0, w: 5, h: 5 });
    expect(padRect({ x: 4, y: 4, w: 2, h: 2 }, 1, 20, 20)).toEqual({ x: 3, y: 3, w: 4, h: 4 });
  });
  it('removes a near-white background and keeps ink', () => {
    const d = new Uint8ClampedArray([
      255, 255, 255, 255, // white paper
      245, 244, 246, 255, // off-white paper (lighter than threshold)
      0, 0, 0, 255, // black ink
      20, 40, 160, 255, // blue ink
    ]);
    removeWhiteBackground(d, 230);
    expect(d[3]).toBe(0);
    expect(d[7]).toBe(0);
    expect([...d.slice(8, 12)]).toEqual([0, 0, 0, 255]);
    expect(d[15]).toBeGreaterThan(200);
    expect(d[14]).toBeGreaterThan(d[12]); // still blue
  });
  it('recolours ink and fits sizes', () => {
    const d = new Uint8ClampedArray([10, 10, 10, 128, 0, 0, 0, 0]);
    recolorPixels(d, [29, 78, 216]);
    expect([...d]).toEqual([29, 78, 216, 128, 0, 0, 0, 0]);
    expect(fitWithin(2800, 700, 1400)).toEqual({ w: 1400, h: 350, scale: 0.5 });
    expect(fitWithin(100, 50, 1400).scale).toBe(1);
  });
});

describe('fillsign signature library', () => {
  const fakeApp = () => {
    const data: Record<string, any> = {};
    return { settings: { get: (k: string, f: any) => (k in data ? data[k] : f), set: (k: string, v: any) => (data[k] = v) } } as any;
  };
  it('sanitises stored entries', () => {
    const list = sanitizeLibrary([
      { id: 'a', kind: 'signature', url: PNG, w: 10, h: 5, created: 1, method: 'type' },
      { id: 'b', kind: 'signature', url: 'javascript:alert(1)', w: 10, h: 5 },
      { id: 'c', kind: 'stamp', url: PNG, w: 10, h: 5 },
      { id: 'd', kind: 'initials', url: PNG, w: 0, h: 5 },
      null,
    ]);
    expect(list.map((s) => s.id)).toEqual(['a']);
    expect(sanitizeLibrary('garbage')).toEqual([]);
  });
  it('keeps at most six per kind and can delete and restore', () => {
    const lib = new SigLibrary(fakeApp());
    const ids: string[] = [];
    for (let i = 0; i < MAX_PER_KIND; i++) ids.push(lib.add({ kind: 'signature', url: PNG, w: 10, h: 4, method: 'draw' }).item.id);
    lib.add({ kind: 'initials', url: PNG, w: 4, h: 4, method: 'type' });
    expect(lib.list('signature')).toHaveLength(MAX_PER_KIND);
    expect(lib.isFull('signature')).toBe(true);
    const r = lib.add({ kind: 'signature', url: PNG, w: 10, h: 4, method: 'image' });
    expect(r.dropped).toBeTruthy();
    expect(lib.list('signature')).toHaveLength(MAX_PER_KIND);
    expect(lib.list('initials')).toHaveLength(1);
    const removed = lib.remove(r.item.id)!;
    expect(lib.get(r.item.id)).toBeUndefined();
    lib.restore(removed.item, removed.index);
    expect(lib.get(r.item.id)?.method).toBe('image');
  });
});

describe('fillsign geometry', () => {
  const rots: Rot[] = [0, 90, 180, 270];
  it('normalises rotations', () => {
    expect(normRot(-90)).toBe(270);
    expect(normRot('450')).toBe(90);
    expect(uprightRot(90)).toBe(270);
    expect(uprightRot(0)).toBe(0);
    expect(rotateVec(90, 1, 0)).toEqual({ x: 0, y: 1 });
  });
  it('round-trips anchors and boxes for every quarter turn', () => {
    for (const rot of rots) {
      const anchor = { x: 120, y: 340 };
      const box = boxForAnchor(anchor, rot, 80, 20);
      expect(box.w * box.h).toBeCloseTo(1600);
      const a = anchorOfBox(box, rot);
      expect(a.x).toBeCloseTo(anchor.x);
      expect(a.y).toBeCloseTo(anchor.y);
      const far = contentToDisplay(box, rot, 80, 20);
      expect(far.x >= box.x - 1e-9 && far.x <= box.x + box.w + 1e-9).toBe(true);
    }
  });
  it('sizes signatures', () => {
    const s = defaultSigSize(4, 'signature');
    expect(s.w).toBeCloseTo(150);
    expect(s.h).toBeCloseTo(37.5);
    const tall = defaultSigSize(1, 'signature');
    expect(tall.h).toBeLessThanOrEqual(60);
    const small = defaultSigSize(4, 'signature', 100, 100);
    expect(small.w).toBeLessThanOrEqual(90);
    const drag = dragAspectBox(100, 100, 40, 130, 3);
    expect(drag).toEqual({ x: 10, y: 100, w: 90, h: 30 });
    expect(stepSize(12, 1)).toBe(14);
    expect(stepSize(12, -1)).toBe(11);
  });
  it('keeps mark strokes inside their box', () => {
    const m = markShape('check', 14, 14, 2);
    for (const [x, y] of m.polylines.flat()) {
      expect(x).toBeGreaterThanOrEqual(1);
      expect(x).toBeLessThanOrEqual(13);
      expect(y).toBeGreaterThanOrEqual(1);
      expect(y).toBeLessThanOrEqual(13);
    }
    expect(markShape('dot', 6, 6, 2).fill).toBe(true);
  });
});

describe('fillsign text metrics', () => {
  it('matches pdf-lib widths for the standard fonts', async () => {
    const doc = await PDFDocument.create();
    const helv = await doc.embedFont(StandardFonts.Helvetica);
    const times = await doc.embedFont(StandardFonts.TimesRoman);
    for (const t of ['Hello', 'Jane Q. Public', '12/31/2026', 'Ünïcødé €']) {
      // pdf-lib applies kerning when measuring but not when drawing: compare against the glyph sum.
      const sum = (f: typeof helv) => [...t].reduce((w, ch) => w + f.widthOfTextAtSize(ch, 12), 0);
      expect(lineWidth(t, 12, 'helvetica')).toBeCloseTo(sum(helv), 6);
      expect(lineWidth(t, 12, 'times')).toBeCloseTo(sum(times), 6);
    }
    expect(lineWidth('abc', 10, 'courier')).toBeCloseTo(18);
  });
  it('measures boxes with padding and line height', () => {
    const m = measureTextBox('ab\nabcd', 10, 'courier', 1.2, 2);
    expect(m.w).toBeCloseTo(24 + 4);
    expect(m.h).toBeCloseTo(24 + 4);
    expect(measureTextBox('', 10, 'helvetica', 1.2, 2).w).toBeGreaterThan(4);
  });
  it('places new text with the caret at the click and keeps the anchor when the text grows', () => {
    const page = { id: 'p', src: 's', index: 0, rotate: 90, w: 612, h: 792, objs: [] } as Page;
    const a = anchorForClick(200, 300, 12, uprightRot(page.rotate));
    const o = newFillText(page, a, 'Hi', { size: 12, family: 'helvetica', color: '#000000' });
    expect(o.rot).toBe(270);
    const anchor = anchorOfBox(o, 270);
    expect(anchor.x).toBeCloseTo(a.x);
    expect(anchor.y).toBeCloseTo(a.y);
    const grown = fitBox({ ...o, text: 'Hello there' });
    const anchor2 = anchorOfBox(grown, 270);
    expect(anchor2.x).toBeCloseTo(a.x);
    expect(anchor2.y).toBeCloseTo(a.y);
    expect(grown.h).toBeGreaterThan(o.h); // rotated a quarter turn: text runs vertically
  });
});

describe('fillsign PDF drawing', () => {
  it('draws rotated text at the anchor with the combined angle', async () => {
    const calls: any[] = [];
    const font = { encodeText: () => null } as any;
    const ctx = {
      rotate: { angle: 0 },
      font: async () => font,
      color: (c: string) => c,
      toPdf: (x: number, y: number) => ({ x, y: 1000 - y }),
      pdfPage: { drawText: (t: string, o: any) => calls.push({ t, ...o }), drawImage: () => {} },
      image: async () => ({}),
    } as any;
    expect(pdfAngle(ctx, 90)).toBe(270);
    await drawRotatedText(ctx, 'One\n\nThree', { anchor: { x: 100, y: 100 }, rot: 90, size: 10, family: 'helvetica', color: '#000000', lineHeight: 1.2, padding: 2, ratio: 0.9 });
    expect(calls.map((c) => c.t)).toEqual(['One', 'Three']);
    // rot 90 (clockwise on screen): the content's "down" points to display -x.
    expect(calls[0].x).toBeCloseTo(100 - (2 + 9));
    expect(calls[0].y).toBeCloseTo(1000 - (100 + 2));
    expect(calls[1].x).toBeCloseTo(100 - (2 + 2 * 12 + 9));
    expect(calls[0].rotate.angle).toBe(270);
  });
});
