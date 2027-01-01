/**
 * Reduce File Size deletes what nothing needs, but nothing that a page needs, also if pdf-lib can't read what leads to it.
 * And the result can get a password. The command, the export, pdf-lib, pdf.js and qpdf run as in the app. There is no
 * canvas here, so photos keep their size. The test with qpdf is skipped (not failed) when its wasm can't be loaded here.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFRef, PDFStream, PDFString, type PDFObject } from 'pdf-lib';
import { App } from '../src/core/app';
import { renumber } from '../src/core/garbage';
import { loadPdf, pdfjs } from '../src/core/pdf';
import convert from '../src/features/convert';
import { compressBytes, type CompressLevel } from '../src/features/convert/compress';
import { measureImages } from '../src/features/convert/optimize';
import protect from '../src/features/protect';
import { ALL_PERMISSIONS, configureQpdf, qpdfDecrypt, qpdfShowEncryption, runQpdf } from '../src/features/protect/qpdf';
import { securityState } from '../src/features/protect/security';

type Dict = Record<string, any>;
const N = (s: string) => PDFName.of(s);

// Built from strings: Vite rewrites `new URL(..., import.meta.url)` into a served asset path.
const root = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, '')).replace(/\/tests\/[^/]*$/, '');
let qpdf = false;

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  try {
    const mod: any = await import('@neslinesli93/qpdf-wasm');
    const factory = typeof mod.default === 'function' ? mod.default : mod.default?.default || mod;
    configureQpdf(async () => ({ factory, wasm: `${root}/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm` }));
    qpdf = (await runQpdf(() => ['--version'], {})).code === 0;
  } catch (err) {
    console.warn('qpdf-wasm not available under Node; skipping the password', err);
  }
}, 60000);
afterAll(() => {
  configureQpdf(null);
  delete (globalThis as any).pdfjsWorker;
});
beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

// ------------------------------------------------------------------ the document

interface Tools {
  ctx: PDFDocument['context'];
  page: PDFDict;
  add(o: Dict): PDFRef;
  form(draw: string, dict?: Dict): PDFRef;
  /** An image that differs from others by its letter. */
  image(letter: string): PDFRef;
  /** With this font, every T is an A. */
  font(): PDFRef;
  /** Make an object unreadable for pdf-lib, but not for viewers. */
  spoil(ref: PDFObject): PDFRef;
}

/** A page of 300 by 300 points that draws `draw`. */
async function pdfWith(draw: string, change: (t: Tools) => unknown, unused = 0) {
  const pdf = await PDFDocument.create();
  const { context: ctx } = pdf;
  for (let i = 0; i < unused; i++) ctx.register(ctx.obj({ Unused: i }));
  const add = (o: Dict) => ctx.register(ctx.obj(o));
  const stream = (s: string, dict: Dict = {}) => ctx.register(ctx.stream(s, dict));
  const page = pdf.addPage([300, 300]).node;
  page.set(N('Contents'), stream(draw));
  await change({
    ctx, page, add,
    form: (s, dict = {}) => stream(s, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], ...dict }),
    image: (letter) => stream(letter.repeat(8), { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }),
    font: () => add({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier', Encoding: add({ Type: 'Encoding', Differences: [84, 'A'] }) }),
    spoil(ref) {
      const o = ctx.lookup(ref as PDFRef);
      (o instanceof PDFStream ? o.dict : (o as PDFDict)).set(N('Pad'), PDFString.of('.......'));
      return ref as PDFRef;
    },
  });
  const text = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1');
  return new Uint8Array(Buffer.from(text.replaceAll('/Pad (.......)', '/Pad  strange  '), 'latin1'));
}

const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { throwOnInvalidObject: false } as any);
const objects = async (bytes: Uint8Array) => (await load(bytes)).context.enumerateIndirectObjects();
const unreadable = async (bytes: Uint8Array) => (await objects(bytes)).filter(([, o]) => o instanceof PDFInvalidObject).length;

/** What a viewer shows of the only page: its text, and how many images. */
async function view(bytes: Uint8Array) {
  const pdf = await loadPdf(bytes);
  expect(pdf.numPages).toBe(1);
  const page = await pdf.getPage(1);
  const { items } = await page.getTextContent();
  const { fnArray } = await page.getOperatorList();
  await pdf.loadingTask.destroy();
  return { text: items.map((t: any) => t.str).join(''), images: fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject).length };
}

const reduce = async (bytes: Uint8Array, level: CompressLevel = 'optimize') => (await compressBytes(bytes, level, () => {}, () => false)).bytes;

const TEXT = 'BT /F0 12 Tf 60 60 Td (TEXT) Tj ET ';
const at = (y: number, name: string) => `q 50 0 0 50 60 ${y} cm /${name} Do Q `;

// ------------------------------------------------------------------ tests

describe('Reduce File Size', () => {
  const cases: [string, string, (t: Tools) => unknown][] = [
    ['the list of a page', TEXT + at(100, 'Im'), ({ page, add, font, image, spoil }) => page.set(N('Resources'), spoil(add({ Font: { F0: font() }, XObject: { Im: image('a') } })))],
    ['the images in that list', TEXT + at(100, 'Im'), ({ page, ctx, add, font, image, spoil }) => page.set(N('Resources'), ctx.obj({ Font: { F0: font() }, XObject: spoil(add({ Im: image('a') })) }))],
    ['a font', TEXT + at(100, 'Im'), ({ page, ctx, font, image, spoil }) => page.set(N('Resources'), ctx.obj({ Font: { F0: spoil(font()) }, XObject: { Im: image('a') } }))],
    ['the list of a drawing', '/Fm Do', ({ page, ctx, add, form, font, image, spoil }) =>
      page.set(N('Resources'), ctx.obj({ XObject: { Fm: form(TEXT + at(100, 'Im'), { Resources: spoil(add({ Font: { F0: font() }, XObject: { Im: image('a') } })) }) } }))],
    ['a drawing that takes them from the list of its page', '/Fm Do', ({ page, ctx, form, font, image, spoil }) =>
      page.set(N('Resources'), ctx.obj({ Font: { F0: font() }, XObject: { Im: image('a'), Fm: spoil(form(TEXT + at(100, 'Im'))) } }))],
  ];

  describe.each(['optimize', 'images'] as const)('(%s) keeps the font and the image', (level) => {
    it.each(cases)('if pdf-lib can not read %s', async (_what, draw, change) => {
      const source = await pdfWith(draw, change);
      expect(await unreadable(source)).toBe(1);
      expect(await view(source)).toEqual({ text: 'AEXA', images: 1 });
      const small = await reduce(source, level);
      expect(await unreadable(small)).toBe(1);
      expect(await view(small)).toEqual({ text: 'AEXA', images: 1 });
    });
  });

  it('merges images that are the same, but not one that an unreadable object mentions', async () => {
    const twins = (spoiled: boolean) => pdfWith(at(100, 'One') + at(200, 'Two') + '/Fm Do', ({ page, ctx, add, form, image, spoil }) => {
      const list = add({ XObject: { Three: image('a') } });
      page.set(N('Resources'), ctx.obj({ XObject: { One: image('a'), Two: image('a'), Fm: form(at(0, 'Three'), { Resources: spoiled ? spoil(list) : list }) } }));
    });
    for (const spoiled of [false, true]) {
      const small = await reduce(await twins(spoiled));
      expect((await view(small)).images).toBe(3);
      const images = (await objects(small)).filter(([, o]) => o instanceof PDFStream && o.dict.get(N('Subtype')) === N('Image'));
      expect(images.length).toBe(spoiled ? 2 : 1);
    }
  });

  it('does not shrink an image that an unreadable object mentions, because it can be drawn larger there', async () => {
    const doc = await load(await pdfWith(at(100, 'Im') + at(200, 'Other') + '/Fm Do', ({ page, ctx, add, form, image, spoil }) => {
      const [Im, Other] = [image('a'), image('b')];
      page.set(N('Resources'), ctx.obj({ XObject: { Im, Other, Fm: form('q 300 0 0 300 0 0 cm /Large Do Q', { Resources: spoil(add({ XObject: { Large: Im } })) }) } }));
    }));
    const list = doc.getPage(0).node.Resources()!.lookup(N('XObject'), PDFDict);
    const { uses, unsafe } = measureImages(doc);
    const key = (name: string) => String(list.get(N(name))).replace(' R', '');
    expect([...uses.keys()].sort()).toEqual([key('Im'), key('Other')].sort());
    expect([...unsafe]).toEqual([key('Im')]);
  });

  it('keeps an image that only the letters of a font draw, if pdf-lib can not read that font', async () => {
    const small = await reduce(await pdfWith('BT /Drawn 50 Tf 60 100 Td (a) Tj ET', ({ page, ctx, add, image, spoil }) => {
      const a = ctx.register(ctx.stream('1 0 d0 /Im Do'));
      const Drawn = spoil(add({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1, 1], FontMatrix: [1, 0, 0, 1, 0, 0], FirstChar: 97, LastChar: 97, Widths: [1], Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, CharProcs: { a } }));
      page.set(N('Resources'), ctx.obj({ Font: { Drawn }, XObject: { Im: image('a') } }));
    }));
    const list = (await load(small)).getPage(0).node.Resources()!.lookup(N('XObject'), PDFDict);
    expect(list.lookup(N('Im'))).toBeInstanceOf(PDFStream);
  });

  it('deletes what nothing needs, also from a list that has it', async () => {
    const source = await pdfWith(at(100, 'Im') + '/Fm Do', ({ page, ctx, add, form, image, spoil }) => {
      // The drawing that pdf-lib can't read has a list of its own, so it needs nothing from this one.
      const Fm = spoil(form('/Own Do', { Resources: { XObject: { Own: image('b') } } }));
      page.set(N('Resources'), ctx.obj({ XObject: { Im: image('a'), Fm, Never: form('% NEVER DRAWN') } }));
      add({ Forgotten: PDFString.of('FORGOTTEN') });
    });
    const small = await reduce(source);
    expect(await view(small)).toEqual({ text: '', images: 2 });
    const left = (await objects(small)).map(([, o]) => String(o)).join();
    expect(left).not.toMatch(/Never|FORGOTTEN/);
    expect(await objects(small)).toHaveLength((await objects(source)).length - 2);
  });

  it('gives a file that can get a password, whatever numbers its objects had', async (test) => {
    if (!qpdf) return test.skip();
    const app = new App();
    app.registerMode({ id: 'protect', label: 'Protect', order: 50 });
    for (const feature of [convert, protect]) feature.install(app);
    let file: Uint8Array | undefined;
    vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => ((file = o.bytes.slice()), { name: o.name }));
    // qpdf takes a number for a mistake if it is above a third of the file size.
    const source = await pdfWith(TEXT, ({ page, ctx, font, spoil }) => page.set(N('Resources'), ctx.obj({ Font: { F0: spoil(font()) } })), 5000);
    await app.openFiles([{ name: 'long.pdf', bytes: source }]);
    Object.assign(securityState(app), { action: 'set', set: { user: 'open', owner: 'own', bits: 256, perms: ALL_PERMISSIONS } });

    const done = app.run('compress');
    for (const button of ['Compress', 'Save a Copy…']) {
      (await vi.waitFor(() => {
        const el = [...document.querySelectorAll<HTMLButtonElement>('.ui-dialog .ui-btn-primary')].find((b) => b.textContent === button);
        expect(el, document.querySelector('.ui-dialog, .ui-toast')?.textContent ?? 'no dialog').toBeTruthy();
        return el!;
      }, 10000)).click();
    }
    await done;
    expect(file!.length).toBeLessThan(source.length / 10);
    expect((await qpdfShowEncryption(file!, 'open'))!.encrypted).toBe(true);
    expect(await view((await qpdfDecrypt(file!, 'open'))!)).toEqual({ text: 'AEXA', images: 0 });
    app.closeDocument();
  });
});

describe('new numbers for the objects of a file', () => {
  const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));

  it('also go into objects that pdf-lib can not read, except into their data', async () => {
    const pdf = await PDFDocument.create();
    const { context: ctx } = pdf;
    const kids = [50, 60].map((n) => PDFRef.of(n));
    for (const ref of kids) ctx.assign(ref, ctx.obj({ Was: ref.objectNumber }));
    const data = '>>\nstream\n50 0 R\x00\xff 60 0 R\nendstream\n';
    ctx.assign(PDFRef.of(70), PDFInvalidObject.of(bytesOf(`<< /Kids [ 50 0 R 60  0\nR ] /Gone 65 0 R /Self 70 0 R /Odd +-1 ${data}`)));
    ctx.assign(PDFRef.of(80), PDFInvalidObject.of(bytesOf('<< /One 60 0 R')));
    pdf.catalog.set(N('Strange'), ctx.obj([PDFRef.of(70), PDFRef.of(80)]));
    renumber(pdf);
    const all = ctx.enumerateIndirectObjects();
    expect(all.map(([ref]) => ref.objectNumber)).toEqual(all.map((_, i) => i + 1));
    const now = (n: number) => all.find(([, o]) => o instanceof PDFDict && String(o.get(N('Was'))) === String(n))![0];
    const [strange, other] = all.filter(([, o]) => o instanceof PDFInvalidObject);
    const text = ([, o]: [PDFRef, PDFObject]) => {
      const bytes = new Uint8Array(o.sizeInBytes());
      o.copyBytesInto(bytes, 0);
      return Buffer.from(bytes).toString('latin1');
    };
    expect(text(strange)).toBe(`<< /Kids [ ${now(50)} ${now(60)} ] /Gone null /Self ${strange[0]} /Odd +-1 ${data}`);
    expect(text(other)).toBe(`<< /One ${now(60)}`);
    expect(String(pdf.catalog.get(N('Strange')))).toBe(`[ ${strange[0]} ${other[0]} ]`);
  });
});
