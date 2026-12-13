import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts, decodePDFRawStream, type PDFFont } from 'pdf-lib';
import type { AnnotCtx } from '../src/features/comments/annot';
import { exportNote } from '../src/features/comments/pdfout';
import { exportDrawing } from '../src/features/draw/pdf';
import { eraseStrokes, hitInk, hitLine, hitShape, inkBox, inkOutlines, lineBox } from '../src/features/draw/model';
import { exportMarkup, quadPoints } from '../src/features/markup/pdf';
import { hitRects, markupPolylines, unionOf } from '../src/features/markup/geom';

// ------------------------------------------------------------------ helpers

/**
 * A light ExportCtx. Display size is w×h. `rot` 90 emulates a source page with /Rotate 90 whose
 * MediaBox is h×w: display (x, y) maps to PDF (y, x), as pdf.js' viewport does.
 */
async function makeCtx(o: { w?: number; h?: number; rot?: 0 | 90; flatten?: boolean } = {}) {
  const out = await PDFDocument.create();
  const w = o.w ?? 600, h = o.h ?? 800;
  const rot = o.rot ?? 0;
  const pdfPage = rot === 90 ? out.addPage([h, w]) : out.addPage([w, h]);
  if (rot === 90) pdfPage.setRotation({ type: 'degrees', angle: 90 } as any);
  const toPdf = rot === 90 ? (x: number, y: number) => ({ x: y, y: x }) : (x: number, y: number) => ({ x, y: h - y });
  const fonts = new Map<string, PDFFont>();
  const ctx: AnnotCtx = {
    out,
    pdfPage,
    flatten: !!o.flatten,
    w,
    h,
    toPdf,
    rectToPdf(x, y, rw, rh) {
      const pts = [toPdf(x, y), toPdf(x + rw, y), toPdf(x, y + rh), toPdf(x + rw, y + rh)];
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    },
    pointsToPdf: (points) => points.flatMap((p) => {
      const q = toPdf(p[0], p[1]);
      return [q.x, q.y];
    }),
    async font(_family = 'helvetica', bold = false) {
      const n = bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
      let f = fonts.get(n);
      if (!f) fonts.set(n, (f = await out.embedFont(n)));
      return f;
    },
    async image() {
      throw new Error('no images in tests');
    },
    addAnnotation(dict) {
      const ref = out.context.register(out.context.obj({ Type: 'Annot', ...dict, P: pdfPage.ref } as any));
      pdfPage.node.addAnnot(ref);
      return ref;
    },
  };
  return ctx;
}

/** Save, reload and return the page's annotations. */
async function reload(ctx: AnnotCtx) {
  const doc = await PDFDocument.load(await ctx.out.save());
  const page = doc.getPage(0);
  const annots = page.node.Annots();
  const list: { ref: PDFRef; dict: PDFDict }[] = [];
  for (let i = 0; i < (annots?.size() ?? 0); i++) {
    const ref = annots!.get(i) as PDFRef;
    list.push({ ref, dict: doc.context.lookup(ref, PDFDict) });
  }
  return { doc, page, list };
}

const get = (d: PDFDict, k: string) => d.get(PDFName.of(k));
const name = (d: PDFDict, k: string) => (get(d, k) as PDFName | undefined)?.decodeText();
const txt = (d: PDFDict, k: string) => {
  const v = get(d, k);
  return v instanceof PDFHexString || v instanceof PDFString ? v.decodeText() : undefined;
};
const nums = (d: PDFDict, k: string) => (d.lookup(PDFName.of(k)) as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber());
const close = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.01);

const T0 = Date.UTC(2026, 11, 9, 10, 0, 0);
const base = { author: 'Ann', created: T0, modified: T0 + 60_000 };

const OBJS: Record<string, any> = {
  note: { id: 'n1', type: 'note', x: 100, y: 50, w: 20, h: 20, color: '#ffd43b', icon: 'Comment', text: 'Check totals', status: 'open', ...base,
    replies: [{ id: 'r1', author: 'Bob', text: 'Fixed', created: T0 + 120_000 }] },
  highlight: { id: 'm1', type: 'markup', kind: 'highlight', rects: [{ x: 50, y: 100, w: 200, h: 12 }, { x: 50, y: 114, w: 120, h: 12 }], text: 'quarterly revenue', color: '#ffe14d', comment: 'Important', ...base, x: 50, y: 100, w: 200, h: 26 },
  underline: { id: 'm2', type: 'markup', kind: 'underline', rects: [{ x: 50, y: 200, w: 100, h: 12 }], color: '#0090ff', opacity: 0.8, ...base, x: 50, y: 200, w: 100, h: 12 },
  strikeout: { id: 'm3', type: 'markup', kind: 'strikeout', rects: [{ x: 50, y: 230, w: 100, h: 12 }], color: '#e5484d', ...base, x: 50, y: 230, w: 100, h: 12 },
  ink: { id: 'i1', type: 'ink', strokes: [[[10, 10, 0.5], [40, 30, 0.5], [70, 20, 0.5]], [[20, 60, 0.5], [60, 60, 0.5]]], color: '#2a4dff', width: 2, opacity: 0.5, ...base, x: 8, y: 8, w: 64, h: 54 },
  square: { id: 's1', type: 'shape', kind: 'rect', x: 300, y: 300, w: 100, h: 50, color: '#e5484d', fill: '#ffe14d', width: 3, dash: 'dash', ...base },
  circle: { id: 's2', type: 'shape', kind: 'ellipse', x: 300, y: 400, w: 80, h: 80, color: '#30a46c', fill: 'none', width: 2, ...base },
  line: { id: 'l1', type: 'line', points: [[100, 500], [250, 560]], color: '#111111', width: 2, endArrow: true, ...base, x: 90, y: 490, w: 170, h: 80 },
};

async function exportAll(ctx: AnnotCtx) {
  await exportNote(OBJS.note, ctx);
  for (const k of ['highlight', 'underline', 'strikeout']) exportMarkup(OBJS[k], ctx);
  for (const k of ['ink', 'square', 'circle', 'line']) exportDrawing(OBJS[k], ctx);
}

// ------------------------------------------------------------------ annotation dictionaries

describe('comments PDF annotations', () => {
  it('writes one real annotation with an appearance stream for each type', async () => {
    const ctx = await makeCtx();
    await exportAll(ctx);
    const { doc, list } = await reload(ctx);
    const top = list.filter((a) => !get(a.dict, 'IRT') && name(a.dict, 'Subtype') !== 'Popup');
    expect(top.map((a) => name(a.dict, 'Subtype'))).toEqual(['Text', 'Highlight', 'Underline', 'StrikeOut', 'Ink', 'Square', 'Circle', 'Line']);
    for (const { dict } of top) {
      expect((get(dict, 'F') as PDFNumber).asNumber() & 4).toBe(4);
      expect(txt(dict, 'T')).toBe('Ann');
      expect(txt(dict, 'NM')).toBeTruthy();
      expect(txt(dict, 'M')).toMatch(/^D:\d{14}/);
      expect(get(dict, 'C')).toBeInstanceOf(PDFArray);
      expect(get(dict, 'CA')).toBeInstanceOf(PDFNumber);
      const ap = dict.lookup(PDFName.of('AP'), PDFDict);
      const n = ap.lookup(PDFName.of('N'));
      expect(n).toBeInstanceOf(PDFRawStream);
      const content = new TextDecoder().decode(decodePDFRawStream(n as PDFRawStream).decode());
      expect(content.length).toBeGreaterThan(5);
    }
    const by = (s: string) => top.find((a) => name(a.dict, 'Subtype') === s)!.dict;

    // Note + reply thread (/IRT, /RT /R) + popup.
    const noteRef = top[0].ref;
    expect(txt(by('Text'), 'Contents')).toBe('Check totals');
    expect(name(by('Text'), 'Name')).toBe('Comment');
    expect(by('Text').get(PDFName.of('Popup'))).toBeInstanceOf(PDFRef);
    const reply = list.find((a) => get(a.dict, 'IRT'))!.dict;
    expect((get(reply, 'IRT') as PDFRef).toString()).toBe(noteRef.toString());
    expect(name(reply, 'RT')).toBe('R');
    expect(txt(reply, 'Contents')).toBe('Fixed');
    expect(txt(reply, 'T')).toBe('Bob');

    // Highlight: QuadPoints TL, TR, BL, BR per line (y flipped), Multiply blend in the appearance.
    const hl = by('Highlight');
    expect(nums(hl, 'QuadPoints')).toEqual([50, 700, 250, 700, 50, 688, 250, 688, 50, 686, 170, 686, 50, 674, 170, 674]);
    expect(txt(hl, 'Contents')).toBe('Important');
    expect(nums(hl, 'C')).toEqual([1, 0.882, 0.302]);
    const hlAp = hl.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream;
    expect(hlAp.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('ExtGState'), PDFDict).lookup(PDFName.of('GS0'), PDFDict).get(PDFName.of('BM'))).toEqual(PDFName.of('Multiply'));
    expect((get(by('Underline'), 'CA') as PDFNumber).asNumber()).toBe(0.8);
    expect(nums(by('StrikeOut'), 'QuadPoints')).toEqual([50, 570, 150, 570, 50, 558, 150, 558]);

    // Ink: one InkList entry per stroke, in PDF space.
    const ink = by('Ink');
    const inkList = (ink.lookup(PDFName.of('InkList')) as PDFArray).asArray().map((a) => (doc.context.lookup(a) as PDFArray ?? a) as PDFArray);
    expect(inkList.length).toBe(2);
    expect(inkList[1].asArray().map((x) => (x as PDFNumber).asNumber())).toEqual([20, 740, 60, 740]);
    expect((get(ink, 'CA') as PDFNumber).asNumber()).toBe(0.5);

    // Square: border style (dashed), interior colour; Circle: no IC when unfilled.
    const sq = by('Square');
    expect(nums(sq, 'Rect')).toEqual([300, 450, 400, 500]);
    expect(nums(sq, 'IC')).toEqual([1, 0.882, 0.302]);
    const bs = sq.lookup(PDFName.of('BS'), PDFDict);
    expect(name(bs, 'S')).toBe('D');
    expect((bs.get(PDFName.of('W')) as PDFNumber).asNumber()).toBe(3);
    expect(get(by('Circle'), 'IC')).toBeUndefined();

    // Line with an arrow at the end.
    const ln = by('Line');
    expect(nums(ln, 'L')).toEqual([100, 300, 250, 240]);
    expect((ln.lookup(PDFName.of('LE')) as PDFArray).asArray().map((x) => (x as PDFName).decodeText())).toEqual(['None', 'OpenArrow']);
  });

  it('maps geometry and appearance matrices on /Rotate 90 pages', async () => {
    const ctx = await makeCtx({ rot: 90 });
    exportMarkup(OBJS.highlight, ctx);
    exportDrawing(OBJS.square, ctx);
    const { list } = await reload(ctx);
    const hl = list[0].dict;
    // Display (x, y) -> PDF (y, x): TL (50,100) -> (100,50), TR (250,100) -> (100,250), ...
    expect(nums(hl, 'QuadPoints').slice(0, 8)).toEqual([100, 50, 100, 250, 112, 50, 112, 250]);
    const ap = hl.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream;
    const m = (ap.dict.lookup(PDFName.of('Matrix')) as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber());
    // Local +x (display right) is PDF +y; local +y (display up) is PDF -x.
    expect(close(m, [0, 1, -1, 0, 0, 0])).toBe(true);
    expect(nums(list[1].dict, 'Rect')).toEqual([300, 300, 350, 400]);
  });

  it('paints the same appearances into the page when flattening', async () => {
    const ctx = await makeCtx({ flatten: true });
    await exportAll(ctx);
    const { page } = await reload(ctx);
    expect(page.node.Annots()?.size() ?? 0).toBe(0);
    const xobjects = page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects.keys().length).toBe(8);
  });

  it('computes quad points in TL, TR, BL, BR order', () => {
    const ctx = { pointsToPdf: (pts: number[][]) => pts.flatMap((p) => [p[0], 100 - p[1]]) };
    expect(quadPoints(ctx, [{ x: 1, y: 2, w: 3, h: 4 }])).toEqual([1, 98, 4, 98, 1, 94, 4, 94]);
  });
});

// ------------------------------------------------------------------ geometry

describe('comments geometry', () => {
  it('hit-tests ink, lines and shapes precisely', () => {
    expect(hitInk(OBJS.ink, 40, 30)).toBe(true);
    expect(hitInk(OBJS.ink, 60, 45)).toBe(false);
    expect(hitLine(OBJS.line, 175, 530)).toBe(true);
    expect(hitLine(OBJS.line, 120, 560)).toBe(false);
    expect(hitShape(OBJS.square, 350, 325)).toBe(true); // filled
    expect(hitShape(OBJS.circle, 340, 440)).toBe(false); // hollow centre
    expect(hitShape(OBJS.circle, 301, 440)).toBe(true); // on the outline
  });

  it('keeps boxes around geometry and builds closed ink outlines', () => {
    const b = inkBox(OBJS.ink.strokes, 2);
    expect(b.x).toBeLessThan(10);
    expect(b.x + b.w).toBeGreaterThan(70);
    const lb = lineBox([[0, 0], [100, 0]], 2, true);
    expect(lb.y).toBeLessThan(-6);
    const outlines = inkOutlines(OBJS.ink.strokes, 2);
    expect(outlines.length).toBe(2);
    expect(outlines[0].length).toBeGreaterThan(8);
  });

  it('erases only the strokes the eraser crosses', () => {
    const rest = eraseStrokes(OBJS.ink.strokes, 2, 30, 50, 30, 70, 3);
    expect(rest).not.toBeNull();
    expect(rest!.length).toBe(1);
    expect(eraseStrokes(OBJS.ink.strokes, 2, 200, 200, 210, 210, 3)).toBeNull();
  });

  it('places markup lines inside their line boxes', () => {
    const r = { x: 0, y: 100, w: 50, h: 10 };
    const [u] = markupPolylines('underline', r);
    const [s] = markupPolylines('strikeout', r);
    expect(u[0][1]).toBeGreaterThan(s[0][1]);
    expect(u[0][1]).toBeLessThanOrEqual(110);
    expect(markupPolylines('squiggly', r)[0].length).toBeGreaterThan(4);
    expect(markupPolylines('highlight', r)).toEqual([]);
    expect(unionOf([r, { x: 10, y: 120, w: 10, h: 10 }])).toEqual({ x: 0, y: 100, w: 50, h: 30 });
    expect(hitRects([r], 25, 105)).toBe(true);
    expect(hitRects([r], 25, 125)).toBe(false);
  });
});
