/**
 * Leaving annotations out of a drawing, with the real pdf.js. The comments here aren't compressed. pdf.js reads such ones
 * only once for everybody who wants the page at that moment. And it runs in this process, where it lets others go first at
 * every step. So two readers of a page always get in each other's way here, and in a browser only sometimes.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PDFDocument, PDFString, StandardFonts } from 'pdf-lib';
import { getPdfPage, loadPdf, pdfjs, withoutAnnotations, type PDFDocumentProxy } from '../src/core/pdf';

beforeAll(async () => {
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
});
afterAll(() => {
  delete (globalThis as any).pdfjsWorker;
});

/** Two pages with comments. Each draws its kind and "end", in two fonts. The second page has a stamp. */
async function commented() {
  const pdf = await PDFDocument.create();
  const ctx = pdf.context;
  const [F0, F1] = await Promise.all([StandardFonts.Helvetica, StandardFonts.Courier].map((f) => pdf.embedFont(f)));
  const comment = (Subtype: string, F = 4) => {
    const draw = ctx.stream(`BT /F0 9 Tf (${Subtype}) Tj /F1 9 Tf (end) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20], Resources: { Font: { F0: F0.ref, F1: F1.ref } } });
    return ctx.obj({ Type: 'Annot', Subtype, Rect: [20, 100, 70, 120], F, DA: PDFString.of('/F0 9 Tf 0 g'), AP: { N: ctx.register(draw) } });
  };
  const [one, two] = [1, 2].map((i) => {
    const page = pdf.addPage([200, 200]);
    page.drawText(`Page ${i}`, { x: 20, y: 150, size: 12, font: F0 });
    return page.node;
  });
  one.addAnnot(ctx.register(comment('FreeText')));
  one.addAnnot(ctx.register(comment('Square', 0))); // shows, but doesn't print
  one.addAnnot(comment('Circle') as any); // written into the list of the page itself
  two.addAnnot(ctx.register(comment('Stamp')));
  return loadPdf(await pdf.save());
}

type Ops = Awaited<ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['getOperatorList']>>;
const read = async (pdf: PDFDocumentProxy, index: number) => (await getPdfPage(pdf, index)).getOperatorList();
/** The words that a drawing shows. */
const words = (ops: Ops, uses: (i: number, ops: Ops) => boolean = () => true) =>
  ops.fnArray.map((fn, i) => (uses(i, ops) && fn === pdfjs.OPS.showText ? ops.argsArray[i][0].map((g: any) => g.unicode ?? '').join('') : '')).filter(Boolean).join(' ');

it('leaves out what it is told to, on that page', async () => {
  const pdf = await commented();
  const without = async (index: number, leaveOut: (subtype: string) => boolean) => words(await read(pdf, index), await withoutAnnotations(pdf, index, leaveOut));
  expect(words(await read(pdf, 0))).toBe('Page 1 FreeText end Square end Circle end');
  expect(await without(0, (s) => s === 'FreeText')).toBe('Page 1 Square end Circle end');
  expect(await without(0, (s) => s !== 'Square')).toBe('Page 1 Square end');
  expect(await without(1, () => true)).toBe('Page 2');
});

it.each([
  ['FreeText', 'Square end Circle end'],
  ['Square', 'FreeText end Circle end'],
  ['Circle', 'FreeText end Square end'],
])('knows a %s on a page that pdf.js has not looked at before', async (kind, rest) => {
  const pdf = await commented();
  const uses = await withoutAnnotations(pdf, 0, (s) => s === kind);
  expect(words(await read(pdf, 0), uses)).toBe(`Page 1 ${rest}`);
});

it('does not disturb pdf.js while it reads the page for a drawing', async () => {
  const pdf = await commented();
  const [ops] = await Promise.all([read(pdf, 0), withoutAnnotations(pdf, 0, () => true)]);
  expect(words(ops)).toBe('Page 1 FreeText end Square end Circle end');
});

it('gives up when the document is closed, because pdf.js would never answer or finish the drawing', async () => {
  const pdf = await commented();
  await getPdfPage(pdf, 0);
  const asked = withoutAnnotations(pdf, 0, () => true);
  void pdf.loadingTask.destroy();
  await expect(asked).rejects.toThrow('closed');

  const other = await commented();
  await withoutAnnotations(other, 0, () => true);
  void other.loadingTask.destroy();
  await expect(withoutAnnotations(other, 0, () => true)).rejects.toThrow('closed');
});
