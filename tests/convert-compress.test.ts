import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream, PDFRef, StandardFonts, drawObject } from 'pdf-lib';
import { collectGarbage } from '../src/core/garbage';
import { SAVE_OPTS, dedupeStreams, measureImages, mul, recompressStreams, targetSize, tokenize } from '../src/features/convert/optimize';

/** Minimal baseline JPEG header that pdf-lib can embed (SOF0 with size, 3 components). */
function jpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

const key = (r: PDFRef) => `${r.objectNumber} ${r.generationNumber}`;

describe('convert: content stream scanning', () => {
  it('tokenizes operators with numbers and names, skipping strings and inline images', () => {
    const ops: string[] = [];
    const src = '% comment\nq 1 0 0 1 10 20 cm /Im#201 Do (a (nested) \\) string) Tj <48656c6c6f> Tj BI /W 2 /H 1 /BPC 8 /CS /G ID \x00Q\xffcm EI Q';
    tokenize(new TextEncoder().encode(src), (op, args) => ops.push(`${op}:${args.map(String).join(',')}`));
    expect(ops).toEqual(['q:', 'cm:1,0,0,1,10,20', 'Do:/Im 1', 'Tj:null', 'Tj:null', 'Q:']);
  });

  it('multiplies matrices in PDF order', () => {
    expect(mul([2, 0, 0, 3, 0, 0], [1, 0, 0, 1, 10, 20])).toEqual([2, 0, 0, 3, 10, 20]);
    expect(mul([1, 0, 0, 1, 5, 5], [2, 0, 0, 2, 0, 0])).toEqual([2, 0, 0, 2, 10, 10]);
  });

  it('measures the largest drawn size of each image, through form XObjects', async () => {
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(jpeg(3000, 2000));
    const page = doc.addPage([612, 792]);
    page.drawImage(img, { x: 50, y: 50, width: 150, height: 100 });
    const page2 = doc.addPage([612, 792]);
    page2.drawImage(img, { x: 0, y: 0, width: 360, height: 240 });
    const loaded = await PDFDocument.load(await doc.save());
    const { uses, unsafe } = measureImages(loaded);
    expect(uses.size).toBe(1);
    const [[k, use]] = [...uses];
    expect(use.w).toBeCloseTo(360, 3);
    expect(use.h).toBeCloseTo(240, 3);
    expect(unsafe.has(k)).toBe(false);
    expect(targetSize({ w: 3000, h: 2000 }, use, 150)).toEqual({ w: 750, h: 500 });
    expect(targetSize({ w: 800, h: 600 }, use, 150)).toBeNull();
  });

  it('marks images drawn from unscanned resources (annotation appearances) as unsafe', async () => {
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(jpeg(1000, 1000));
    doc.addPage([200, 200]).drawImage(img, { x: 0, y: 0, width: 10, height: 10 });
    const ctx = doc.context;
    const ap = ctx.stream('q 200 0 0 200 0 0 cm /Img Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Resources: { XObject: { Img: img.ref } } });
    const annot = ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 200, 200], AP: { N: ctx.register(ap) } });
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([ctx.register(annot)]));
    const loaded = await PDFDocument.load(await doc.save());
    const { unsafe } = measureImages(loaded);
    expect(unsafe.size).toBe(1);
  });
});

describe('convert: lossless optimisation', () => {
  it('merges identical streams after what nothing needs is gone', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('Hello', { x: 20, y: 20, size: 12, font });
    const ctx = doc.context;
    const data = new Uint8Array(400).map((_, i) => (i * 7) % 251);
    const a = ctx.register(ctx.stream(data, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
    const b = ctx.register(ctx.stream(data, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
    page.node.normalizedEntries().Resources.set(PDFName.of('XObject'), ctx.obj({ A: a, B: b }));
    page.pushOperators(drawObject('A'), drawObject('B'));
    ctx.register(ctx.obj({ Orphan: true }));
    const loaded = await PDFDocument.load(await doc.save({ useObjectStreams: false }));
    const before = loaded.context.enumerateIndirectObjects().length;
    collectGarbage(loaded);
    expect(loaded.context.enumerateIndirectObjects().length).toBeLessThan(before);
    expect(dedupeStreams(loaded)).toBe(1);
    expect(loaded.context.enumerateIndirectObjects().length).toBeLessThanOrEqual(before - 2);
    const xo = loaded.getPage(0).node.normalizedEntries().Resources.lookup(PDFName.of('XObject')) as any;
    expect(xo.get(PDFName.of('A'))).toBe(xo.get(PDFName.of('B')));
    const again = await PDFDocument.load(await loaded.save(SAVE_OPTS));
    expect(again.getPageCount()).toBe(1);
  });

  it('flate-compresses uncompressed streams only when smaller', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    const ctx = doc.context;
    const text = '0 0 m 10 10 l S\n'.repeat(200);
    const ref = ctx.register(ctx.stream(text, {}));
    doc.getPage(0).node.set(PDFName.of('Contents'), ref);
    const saved = await recompressStreams(doc);
    expect(saved).toBeGreaterThan(2000);
    const s = ctx.lookup(ref) as PDFRawStream;
    expect(s.dict.get(PDFName.of('Filter'))).toBe(PDFName.of('FlateDecode'));
    const reloaded = await PDFDocument.load(await doc.save(SAVE_OPTS));
    expect(reloaded.getPageCount()).toBe(1);
  });
});
