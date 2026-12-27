/**
 * Saving keeps what pages inherit from the page tree, and one field that can't be drawn doesn't cost the whole form.
 * The export, the features it asks, pdf-lib and pdf.js run as in the app. There is no canvas here, so a page that is
 * saved as an image gets an empty one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString, StandardFonts, type PDFObject } from 'pdf-lib';
import { App } from '../src/core/app';
import type { ExportOptions } from '../src/core/export';
import { detachPages } from '../src/core/pagetree';
import { loadPdf, pdfjs, type PDFPageProxy } from '../src/core/pdf';
import comments from '../src/features/comments';
import edit from '../src/features/edit';
import forms from '../src/features/forms';
import markup from '../src/features/markup';
import organize from '../src/features/organize';
import protect from '../src/features/protect';
import { REDACT } from '../src/features/protect/redact';

type Dict = Record<string, any>;
const N = (s: string) => PDFName.of(s);
const T = (s: string) => PDFString.of(s);

let app: App;
let proxy: PDFPageProxy;

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  proxy = Object.getPrototypeOf(await (await loadPdf(await plain())).getPage(1));
});
afterAll(() => {
  delete (globalThis as any).pdfjsWorker;
});

beforeEach(() => {
  app = new App();
  for (const feature of [comments, markup, edit, forms, organize, protect]) feature.install(app);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // What a page that is saved as an image needs. The JPEG is the start of one, which is all pdf-lib reads.
  vi.spyOn(proxy, 'render').mockReturnValue({ promise: Promise.resolve(), cancel() {} } as any);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ save() {}, restore() {}, fillRect() {} } as any);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 17, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9]);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done({ arrayBuffer: async () => jpeg.buffer } as Blob));
});
afterEach(() => {
  app.closeDocument();
  vi.restoreAllMocks();
  document.querySelectorAll('.ui-backdrop, .ui-toast').forEach((el) => el.remove());
});

const open = (bytes: Uint8Array) => app.openFiles([{ name: 'test.pdf', bytes, handle: { createWritable() {} } }]);
const id = (i: number) => app.store.pages[i - 1].id;

/** The file that is saved, with pages that must not have become images. */
async function saved(opts: Partial<ExportOptions> = {}) {
  const res = (await app.exportPdf(opts))!;
  expect(res).toMatchObject({ rasterized: false, warnings: [] });
  return res.bytes;
}

/** A PDF with one page that is 500 points wide and high. */
async function plain() {
  const pdf = await PDFDocument.create();
  pdf.addPage([500, 500]).drawText('from elsewhere', { x: 20, y: 450, font: await pdf.embedFont(StandardFonts.Helvetica) });
  return pdf.save();
}

/** What a viewer shows of each page: which part of it, how it is turned, its text and how many images. */
async function view(bytes: Uint8Array) {
  const pdf = await loadPdf(bytes);
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const { items } = await page.getTextContent();
    const { fnArray } = await page.getOperatorList();
    pages.push({
      box: page.view.join(' '),
      turned: page.rotate,
      text: items.map((t: any) => t.str).filter((s) => s.trim()).join(' '),
      images: fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject).length,
    });
  }
  await pdf.loadingTask.destroy();
  return pages;
}

// ------------------------------------------------------------------ what pages inherit

interface Tree {
  pdf: PDFDocument;
  ctx: PDFDocument['context'];
  root: PDFDict;
  group: PDFDict;
  pages: PDFDict[];
  /** A list of the font and the image that the pages draw with. */
  list: PDFDict;
}

/**
 * Pages 1, 2 and 3 are in a group, and page 2 is in one more inside it. The groups have what these pages need: the list of
 * fonts and images, the size and the rotation. Page 4 is right below the root and has a list of its own. With their font,
 * every T is an A.
 */
async function tree(change?: (t: Tree) => unknown) {
  const pdf = await PDFDocument.create();
  const { context: ctx } = pdf;
  const [rootRef, groupRef, innerRef] = [pdf.catalog.get(N('Pages'))!, ctx.nextRef(), ctx.nextRef()];
  const add = (o: Dict) => ctx.register(ctx.obj(o));
  const list = ctx.obj({
    Font: { F0: add({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier', Encoding: { Type: 'Encoding', Differences: [84, 'A'] } }) },
    XObject: { Im0: ctx.register(ctx.stream('12345678', { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })) },
  });
  const pages = [groupRef, innerRef, groupRef, rootRef].map((Parent, i) =>
    add({ Type: 'Page', Parent, Contents: ctx.register(ctx.stream(`BT /F0 12 Tf 30 50 Td (TEXT ${i + 1}) Tj ET q 50 0 0 50 30 90 cm /Im0 Do Q`)), ...(i === 3 ? { Resources: list.clone(ctx) } : {}) }));
  ctx.assign(innerRef, ctx.obj({ Type: 'Pages', Parent: groupRef, Kids: [pages[1]], Count: 1, MediaBox: [0, 0, 200, 200] }));
  ctx.assign(groupRef, ctx.obj({ Type: 'Pages', Parent: rootRef, Kids: [pages[0], innerRef, pages[2]], Count: 3, MediaBox: [0, 0, 300, 400], CropBox: [10, 10, 290, 390], Rotate: 90, Resources: list }));
  const get = (ref: PDFRef) => ctx.lookup(ref, PDFDict);
  const root = pdf.catalog.Pages();
  for (const [key, v] of Object.entries({ Kids: [groupRef, pages[3]], Count: 4, MediaBox: [0, 0, 600, 800] })) root.set(N(key), ctx.obj(v as any));
  await change?.({ pdf, ctx, root, group: get(groupRef), pages: pages.map(get), list });
  return pdf.save({ useObjectStreams: false, addDefaultPage: false });
}

/** What a viewer shows of these pages. */
const PAGES = [
  { box: '10 10 290 390', turned: 90, text: 'AEXA 1', images: 1 },
  { box: '10 10 200 200', turned: 90, text: 'AEXA 2', images: 1 },
  { box: '10 10 290 390', turned: 90, text: 'AEXA 3', images: 1 },
  { box: '0 0 600 800', turned: 0, text: 'AEXA 4', images: 1 },
];
const [p1, p2, p3, p4] = PAGES;

describe('what pages inherit from the page tree', () => {
  it('stays when a file is saved', async () => {
    const source = await tree();
    expect(await view(source)).toEqual(PAGES);
    await open(source);
    expect(await view(await saved())).toEqual(PAGES);
  });

  it('stays with pages in another order, one of them twice and one turned', async () => {
    await open(await tree());
    app.store.duplicatePages([id(2)]);
    app.store.movePages([id(5)], 0);
    app.store.rotatePages([id(2)], 90);
    expect(await view(await saved())).toEqual([p4, { ...p1, turned: 180 }, p2, p2, p3]);
  });

  it('stays when other pages go', async () => {
    await open(await tree());
    expect(await view(await saved({ purpose: 'extract', pageIds: [id(3), id(2)] }))).toEqual([p3, p2]);
  });

  it('comes along into another PDF', async () => {
    await open(await plain());
    await app.appendFile({ name: 'tree.pdf', bytes: await tree() });
    expect((await view(await saved())).slice(1)).toEqual(PAGES);
  });

  it('is in the file once if it is a list of fonts and images', async () => {
    await open(await tree(({ root, list, ctx }) => root.set(N('Resources'), ctx.obj({ Font: list.get(N('Font')) }))));
    const pdf = await PDFDocument.load(await saved());
    const [one, two, three] = pdf.getPages().map((p) => p.node.get(N('Resources')));
    expect(one).toBeInstanceOf(PDFRef);
    expect([two, three]).toEqual([one, one]);
  });

  /** The page has a list of images, and the nodes above it have what else there is. */
  const spread = ({ group, root, pages, list, ctx }: Tree) => {
    pages[0].set(N('Resources'), ctx.obj({ XObject: list.get(N('XObject')) }));
    group.set(N('Resources'), ctx.obj({ XObject: { Im0: ctx.obj({}) }, Properties: { Span: { ActualText: T('from the group') } } }));
    root.set(N('Resources'), ctx.obj({ Font: list.get(N('Font')), Properties: { Span: { ActualText: T('from the root') } } }));
  };

  it('is put together if several nodes have a list, and the nearest one counts', async () => {
    const source = await tree(spread);
    expect((await view(source))[0]).toEqual(p1);
    await open(source);
    const file = await saved();
    expect((await view(file))[0]).toEqual(p1);
    const list = (await PDFDocument.load(file)).getPage(0).node.lookup(N('Resources'), PDFDict);
    expect(list.keys().map(String).sort()).toEqual(['/Font', '/Properties', '/XObject']);
    expect(String(list.lookup(N('Properties'), PDFDict).lookup(N('Span'), PDFDict).get(N('ActualText')))).toBe('(from the group)');
  });

  it('is still there after something was drawn on the page', async () => {
    await open(await tree(spread));
    app.store.addObj(id(1), { type: 'whiteout', x: 300, y: 200, w: 20, h: 20, color: '#ffffff' });
    expect((await view(await saved()))[0]).toEqual(p1);
  });

  it('is not for pages that come from elsewhere, or that are replaced by an image', async () => {
    // The root crops its pages.
    const source = await tree(({ root, pages, ctx }) => {
      root.set(N('CropBox'), ctx.obj([100, 100, 200, 200]));
      pages[3].set(N('MediaBox'), ctx.obj([0, 0, 400, 400]));
    });
    expect((await view(source))[3].box).toBe('100 100 200 200');
    await open(source);
    await app.appendFile({ name: 'plain.pdf', bytes: await plain() });
    const area = { x: 20, y: 20, w: 50, h: 20 };
    app.store.addObj(id(1), { id: 'black', type: REDACT, state: 'applied', color: '#000000', rects: [area], ...area });
    const pages = await view(await saved());
    expect(pages.map((p) => p.box)).toEqual(['0 0 380 280', p2.box, p3.box, '100 100 200 200', '0 0 500 500']);
    expect(pages[4].text).toBe('from elsewhere');
  });

  it('comes from the root if a page does not say what is above it, and an entry that leads nowhere does not count', async () => {
    const pdf = await PDFDocument.load(await tree(({ pages, group, ctx }) => {
      pages[0].delete(N('Parent'));
      pages[1].set(N('Resources'), ctx.nextRef());
      pages[1].set(N('CropBox'), ctx.register(ctx.obj(null as any)));
      group.set(N('Parent'), pages[2].get(N('Parent'))!); // it says that it is above itself
    }), { throwOnInvalidObject: false } as any);
    detachPages(pdf);
    const [one, two, three] = pdf.getPages().map((p) => p.node);
    expect([String(one.get(N('MediaBox'))), one.has(N('Resources'))]).toEqual(['[ 0 0 600 800 ]', false]);
    expect(two.lookup(N('Resources'))).toBeInstanceOf(PDFDict);
    expect(String(two.get(N('CropBox')))).toBe('[ 10 10 290 390 ]');
    expect(String(three.get(N('MediaBox')))).toBe('[ 0 0 300 400 ]');
  });
});

// ------------------------------------------------------------------ fields

interface Form {
  ctx: PDFDocument['context'];
  acro: PDFDict;
  fields: PDFArray;
  add(o: Dict): PDFRef;
  /** A box on the page, for a field. */
  box(o?: Dict): PDFRef;
}

/** A page with some text and a form. The first field has a value, but nobody has drawn it yet. */
async function form(change: (f: Form) => unknown) {
  const pdf = await PDFDocument.create();
  const { context: ctx } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([300, 300]);
  page.drawText('Text on the page', { x: 20, y: 250, size: 12, font });
  const add = (o: Dict) => ctx.register(ctx.obj(o));
  const boxes = ctx.obj([]);
  const box = (o: Dict = {}) => {
    const ref = add({ Type: 'Annot', Subtype: 'Widget', Rect: [20, 20 + 30 * boxes.size(), 180, 40 + 30 * boxes.size()], F: 4, P: page.ref, ...o });
    boxes.push(ref);
    return ref;
  };
  const fields = ctx.obj([box({ FT: 'Tx', T: T('normal'), V: T('filled in'), DA: T('/Helv 9 Tf 0 g') })]);
  page.node.set(N('Annots'), boxes);
  const acro = ctx.obj({ Fields: fields, DA: T('/Helv 9 Tf 0 g'), DR: { Font: { Helv: font.ref } } });
  pdf.catalog.set(N('AcroForm'), ctx.register(acro));
  await change({ ctx, acro, fields, add, box });
  return pdf.save({ useObjectStreams: false });
}

const decode = (v: PDFObject | undefined) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : v === undefined ? undefined : String(v));

/** The fields in a file by name: their value, and which of their boxes are drawn. */
async function fieldsOf(bytes: Uint8Array) {
  const { catalog, context } = await PDFDocument.load(bytes);
  const out: Record<string, { value?: string; drawn: boolean[] }> = {};
  const dicts = (v: PDFObject | undefined) => (v instanceof PDFArray ? v.asArray() : []).map((x) => context.lookup(x)).filter((x): x is PDFDict => x instanceof PDFDict);
  const seen = new Set<PDFDict>();
  const read = (d: PDFDict) => {
    if (!d.has(N('T')) || seen.has(d)) return;
    seen.add(d);
    const kids = dicts(d.lookup(N('Kids')));
    kids.forEach(read);
    const isDrawn = (b: PDFDict) => !!b.lookupMaybe(N('AP'), PDFDict)?.has(N('N'));
    if (!kids.some((k) => k.has(N('T')))) out[decode(d.lookup(N('T')))!] = { value: decode(d.lookup(N('V'))), drawn: (kids.length ? kids : [d]).map(isDrawn) };
  };
  dicts(catalog.lookupMaybe(N('AcroForm'), PDFDict)?.lookup(N('Fields'))).forEach(read);
  return out;
}

const normal = { value: 'filled in', drawn: [true] };
const bare = (value?: string) => ({ value, drawn: [false] });
const TEXT = 'Text on the page';

describe('a form with a field that can not be drawn', () => {
  const kinds: [string, (f: Form) => unknown, Record<string, unknown>][] = [
    ['a text without a box', ({ fields, add }) => fields.push(add({ FT: 'Tx', T: T('bare'), V: T('kept') })), { bare: bare('kept') }],
    ['a check box without a box', ({ fields, add }) => fields.push(add({ FT: 'Btn', T: T('bare'), V: 'Yes' })), { bare: bare('/Yes') }],
    ['a group to choose from without a box', ({ fields, add }) => fields.push(add({ FT: 'Btn', Ff: 49152, T: T('bare'), V: 'A' })), { bare: bare('/A') }],
    ['a button without a box', ({ fields, add }) => fields.push(add({ FT: 'Btn', Ff: 65536, T: T('bare') })), { bare: bare() }],
    ['a dropdown without a box', ({ fields, add }) => fields.push(add({ FT: 'Ch', Ff: 131072, T: T('bare'), V: T('b'), Opt: [T('a'), T('b')] })), { bare: bare('b') }],
    ['a list without a box', ({ fields, add }) => fields.push(add({ FT: 'Ch', T: T('bare'), V: T('b'), Opt: [T('a'), T('b')] })), { bare: bare('b') }],
    ['a box that is half there', ({ fields, add }) => fields.push(add({ FT: 'Tx', T: T('bare'), V: T('kept'), Rect: [0, 0] })), { bare: bare('kept') }],
    ['a box with a word in it', ({ fields, add }) => fields.push(add({ FT: 'Tx', T: T('bare'), V: T('kept'), Rect: [0, 0, 'Wide', 20] })), { bare: bare('kept') }],
    ['a box that is not there', ({ fields, add, ctx }) => fields.push(add({ FT: 'Tx', T: T('bare'), V: T('kept'), Kids: [ctx.nextRef()] })), { bare: bare('kept') }],
    ['a field without a type', ({ fields, add }) => fields.push(add({ T: T('bare'), V: T('kept') })), { bare: bare('kept') }],
    ['a field that is not there', ({ fields, ctx }) => fields.push(ctx.nextRef()), {}],
    ['nothing in the place of a field', ({ fields, ctx }) => fields.push(ctx.obj(null as any)), {}],
  ];

  it.each(kinds)('%s: the pages stay text, and the fields keep their names and values', async (_kind, change, others) => {
    const source = await form(change);
    expect((await fieldsOf(source)).normal).toEqual({ ...normal, drawn: [false] });
    await open(source);
    const file = await saved();
    expect((await view(file))[0].text).toBe(TEXT);
    expect(await fieldsOf(file)).toEqual({ normal, ...others });
  });

  it.each(kinds)('%s: the others can be made part of the page', async (_kind, change, others) => {
    await open(await form(change));
    const file = await saved({ purpose: 'export', flattenForms: true });
    expect((await view(file))[0].text).toBe(`${TEXT} filled in`);
    expect(await fieldsOf(file)).toEqual(others);
  });

  it('keeps the values that were typed in InkPad', async () => {
    await open(await form(kinds[0][1]));
    const src = app.store.source(app.store.primarySourceId!);
    const [box] = (await src.pdf.getFieldObjects())!.get('normal') as { id: string }[];
    app.formRecovery!.restore(src, [{ id: box.id, value: 'typed' }]);
    // Without a worker, these bytes are not what pdf-lib takes for a Uint8Array.
    const write = src.pdf.saveDocument.bind(src.pdf);
    vi.spyOn(src.pdf, 'saveDocument').mockImplementation(async () => new Uint8Array(await write()));
    expect(await fieldsOf(await saved())).toEqual({ normal: { value: 'typed', drawn: [true] }, bare: bare('kept') });
  });

  it('can get more fields', async () => {
    await open(await form(({ fields, ctx }) => fields.push(ctx.nextRef())));
    app.store.addObj(id(1), { type: 'formfield', kind: 'text', name: 'normal', value: 'by hand', x: 200, y: 20, w: 80, h: 20 });
    // The name is taken, so the new one gets another.
    expect(await fieldsOf(await saved())).toEqual({ normal, normal_2: { value: 'by hand', drawn: [true] } });
  });

  /** A field with three boxes. Only the last one is on a page. */
  const three = ({ fields, add, box, ctx }: Form) => {
    const field = ctx.nextRef();
    const nowhere = add({ Type: 'Annot', Subtype: 'Widget', Parent: field });
    ctx.assign(field, ctx.obj({ FT: 'Tx', T: T('three'), V: T('everywhere'), DA: T('/Helv 9 Tf 0 g'), Kids: [nowhere, ctx.nextRef(), box({ Parent: field })] }));
    fields.push(field);
  };

  it('has the boxes drawn that can be, even if another one of the same field can not', async () => {
    await open(await form(three));
    expect(await fieldsOf(await saved())).toEqual({ normal, three: { value: 'everywhere', drawn: [false, true] } });
    const file = await saved({ purpose: 'export', flattenForms: true });
    expect((await view(file))[0].text).toBe(`${TEXT} filled in everywhere`);
    expect(await fieldsOf(file)).toEqual({});
  });

  it('stays as it is if pdf-lib can not read it at all', async () => {
    const text = Buffer.from(await form(({ acro }) => acro.set(N('Pad'), T('.......')))).toString('latin1');
    // Viewers don't mind this.
    await open(new Uint8Array(Buffer.from(text.replace('/Pad (.......)', '/Pad  strange  '), 'latin1')));
    for (const flattenForms of [false, true]) {
      const file = await saved({ flattenForms });
      const pdf = await loadPdf(file);
      expect((await pdf.getFieldObjects())!.get('normal')).toMatchObject([{ value: 'filled in' }]);
      await pdf.loadingTask.destroy();
      expect((await view(file))[0].text).toBe(TEXT);
    }
  });

  it('has the other fields of the same group drawn', async () => {
    await open(await form(({ fields, add, box, ctx }) => {
      const group = ctx.nextRef();
      const good = box({ FT: 'Tx', T: T('good'), V: T('here'), DA: T('/Helv 9 Tf 0 g'), Parent: group });
      ctx.assign(group, ctx.obj({ T: T('group'), Kids: [add({ T: T('no type'), V: T('kept'), Parent: group }), good, group] }));
      fields.push(group);
    }));
    expect(await fieldsOf(await saved())).toMatchObject({ normal, 'no type': bare('kept'), good: { value: 'here', drawn: [true] } });
  });

  it('has a field drawn again if nobody can tell what it looks like', async () => {
    await open(await form(({ fields, box }) => fields.push(box({ FT: 'Tx', T: T('blank'), V: T('here'), DA: T('/Helv 9 Tf 0 g'), AP: {} }))));
    expect(await fieldsOf(await saved())).toEqual({ normal, blank: { value: 'here', drawn: [true] } });
  });

  it('leaves the drawing to the viewer if a value has letters that pdf-lib has no font for', async () => {
    await open(await form(({ fields, box }) => fields.push(box({ FT: 'Tx', T: T('greek'), V: PDFHexString.fromText('Ωμέγα'), DA: T('/Helv 9 Tf 0 g') }))));
    const file = await saved();
    expect(await fieldsOf(file)).toEqual({ normal, greek: { value: 'Ωμέγα', drawn: [true] } });
    const acro = (await PDFDocument.load(file)).catalog.lookup(N('AcroForm'), PDFDict);
    expect(String(acro.get(N('NeedAppearances')))).toBe('true');
  });
});
