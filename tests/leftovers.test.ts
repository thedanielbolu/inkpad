/**
 * Pages that are not part of a file any more leave nothing in it, and what belongs to the other pages keeps working.
 * The commands, their dialogs, the export, pdf-lib and pdf.js run as in the app. There is no canvas here, so a page that
 * is saved as an image gets an empty one.
 */
import { inflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRef, PDFStream, PDFString, StandardFonts } from 'pdf-lib';
import { App } from '../src/core/app';
import type { ExportOptions } from '../src/core/export';
import { loadPdf, pdfjs, type PDFPageProxy } from '../src/core/pdf';
import edit from '../src/features/edit';
import forms from '../src/features/forms';
import { Bookmarks } from '../src/features/navigate/bookmarks';
import organize from '../src/features/organize';
import protect from '../src/features/protect';
import { REDACT } from '../src/features/protect/redact';

type Dict = Record<string, any>;
const N = (s: string) => PDFName.of(s);
const T = (s: string) => PDFString.of(s);

// ------------------------------------------------------------------ the document

/** A word that belongs to page `i`, such as TEXT_2_. */
const w = (what: string, i: number) => `${what}_${i}_`;

interface Tools {
  pdf: PDFDocument;
  ctx: PDFDocument['context'];
  cat: PDFDict;
  pages: PDFRef[];
  /** A dictionary by its reference. */
  get(ref: PDFObject): PDFDict;
  add(o: Dict | PDFObject): PDFRef;
  /** Put an annotation on page `i`. */
  annot(i: number, dict: Dict): PDFRef;
}

/**
 * A document of four pages. Everything that belongs to a page has a word with its number in it, wherever it is in the
 * file. `shared`: one list of fonts, images and so on for all pages, as LibreOffice writes it.
 */
async function book({ shared = false, tagged = true, change }: { shared?: boolean; tagged?: boolean; change?: (t: Tools) => unknown } = {}) {
  const pdf = await PDFDocument.create();
  const font = (await pdf.embedFont(StandardFonts.Helvetica)).ref;
  const { context: ctx, catalog: cat } = pdf;
  const all = [1, 2, 3, 4];
  const leaves = all.map(() => pdf.addPage([612, 792]));
  const pages = leaves.map((p) => p.ref);
  const add = (o: Dict | PDFObject) => ctx.register(ctx.obj(o as Dict));
  const get = (ref: PDFObject) => ctx.lookup(ref as PDFRef) as PDFDict;
  const each = <X,>(fn: (i: number, page: PDFRef) => X) => all.map((i) => fn(i, pages[i - 1]));
  const stream = (s: string, dict: Dict) => ctx.register(ctx.flateStream(s, dict));
  const form = (draw: string) => stream(draw, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20], Resources: { Font: { F0: font } } });
  const says = (s: string) => form(`BT /F0 9 Tf (${s}) Tj ET`);
  const everyone = (what: string) => T(each((i) => w(what, i)).join(' '));
  const image = (s: string) => stream(s, { Type: 'XObject', Subtype: 'Image', Width: s.length, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 });

  /** An action that goes to the page after page `i`. */
  const goes = (i: number) => ({ S: 'GoTo', D: T(w('PLACE', (i % 4) + 1)) });

  // What is on the pages, and in the lists of what they can draw with.
  const layers = each((i) => add({ Type: 'OCG', Name: T(w('LAYER', i)) }));
  const lists = each((i) => ({
    XObject: { [`Im${i}`]: image(w('IMAGE', i)), [`Fm${i}`]: says(w('FORM', i)) },
    Properties: { [`Layer${i}`]: layers[i - 1], [`Span${i}`]: { ActualText: T(w('SPAN', i)) } },
  }));
  const common = shared && add({ Font: { F0: font }, XObject: Object.assign({}, ...lists.map((l) => l.XObject)), Properties: Object.assign({}, ...lists.map((l) => l.Properties)) });
  each((i, page) => {
    const draw = [
      `/P <</MCID 0>> BDC BT /F0 18 Tf 72 700 Td (${w('TEXT', i)}) Tj ET EMC`,
      `/Figure <</MCID 1>> BDC q 100 0 0 20 72 600 cm /Im${i} Do Q EMC q 1 0 0 1 72 560 cm /Fm${i} Do Q`,
      `/OC /Layer${i} BDC BT /F0 9 Tf 72 540 Td (${w('ONLAYER', i)}) Tj ET EMC /Span /Span${i} BDC EMC`,
      `/TD <</MCID 2>> BDC BT /F0 9 Tf 72 520 Td (${w('ROW', i)}) Tj ET EMC`,
    ].join('\n');
    const leaf = get(page);
    leaf.set(N('Contents'), stream(draw, {}));
    leaf.set(N('Resources'), common || ctx.obj({ Font: { F0: font }, ...lists[i - 1] }));
    leaf.set(N('StructParents'), ctx.obj(i - 1));
    leaf.set(N('Thumb'), image(w('THUMB', i)));
    leaf.set(N('AA'), ctx.obj({ O: goes(i) }));
  });
  const onPage = each((): PDFRef[] => []);
  const annot = (i: number, dict: Dict) => {
    const list = onPage[i - 1];
    const ref = add({ Type: 'Annot', Rect: [72, 480 - list.length * 20, 172, 497 - list.length * 20], F: 4, P: pages[i - 1], ...dict });
    list.push(ref);
    return ref;
  };

  // Comments and fields. One field has a box on every page, and so does one group to choose from.
  const notes = each((i) => {
    const ref = annot(i, { Subtype: 'Highlight', Contents: T(w('NOTE', i)), T: T(w('AUTHOR', i)), AP: { N: says(w('DRAWN', i)) } });
    get(ref).set(N('Popup'), annot(i, { Subtype: 'Popup', Parent: ref, Contents: T(w('NOTE', i)) }));
    return ref;
  });
  const own = each((i) => annot(i, { Subtype: 'Widget', FT: 'Tx', T: T(w('FIELD', i)), V: T(w('VALUE', i)), TU: T(w('TIP', i)), DA: T('/F0 9 Tf 0 g'), AP: { N: says(w('VALUE', i)) }, AA: { Fo: goes(i) } }));
  const everywhere = add({ FT: 'Tx', T: T('everywhere'), V: T('same'), DA: T('/F0 9 Tf 0 g') });
  get(everywhere).set(N('Kids'), ctx.obj(each((i) => annot(i, { Subtype: 'Widget', Parent: everywhere, AP: { N: says('same') } }))));
  const choice = add({ FT: 'Btn', Ff: 49152, T: T('choice'), V: '2', Opt: each((i) => T(w('OPTION', i))) });
  get(choice).set(N('Kids'), ctx.obj(each((i) => annot(i, { Subtype: 'Widget', Parent: choice, AS: i === 3 ? '2' : 'Off', AP: { N: { [i - 1]: form('0 0 9 9 re f'), Off: form('') } } }))));
  cat.set(N('AcroForm'), add({ Fields: [...own, everywhere, choice], CO: own, DA: T('/F0 9 Tf 0 g'), DR: common || { Font: { F0: font } } }));

  // Links from every page to every page, in the ways there are, and one to the web.
  const links = each((i) => [
    ...each((to, page) => annot(i, { Subtype: 'Link', Border: [0, 0, 0], Contents: T(w('LINKTO', to)), Dest: [page, 'XYZ', 0, 700, null] })),
    ...each((to) => annot(i, { Subtype: 'Link', Border: [0, 0, 0], A: { S: 'GoTo', D: T(w('PLACE', to)) } })),
    ...each((to) => annot(i, { Subtype: 'Link', Border: [0, 0, 0], Dest: w('OLDPLACE', to) })),
    annot(i, { Subtype: 'Link', Border: [0, 0, 0], A: { S: 'URI', URI: T(`https://example.com/${w('URL', i)}`) } }),
  ]);
  each((i, page) => get(page).set(N('Annots'), ctx.obj(onPage[i - 1])));
  const place = (i: number) => [T(w('PLACE', i)), { D: [pages[i - 1], 'Fit'] }];
  const file = (i: number) => add({ Type: 'Filespec', F: T(w('FILENAME', i)), EF: { F: stream(w('FILE', i), { Type: 'EmbeddedFile' }) } });
  const files = each(file);
  each((i, page) => get(page).set(N('AF'), ctx.obj([files[i - 1]])));
  cat.set(N('Names'), add({
    Dests: { Kids: [[1, 2], [3, 4]].map(([a, b]) => add({ Limits: [T(w('PLACE', a)), T(w('PLACE', b))], Names: [...place(a), ...place(b)] })) },
    Pages: { Names: each((i, page) => [T(w('NAMED', i)), page]).flat() },
    EmbeddedFiles: { Names: [T('0'), file(0), ...each((i) => [T(w('ATTACHED', i)), files[i - 1]]).flat()] },
    URLS: { Names: [T('web'), { T: everyone('WEBPAGE') }] },
  }));
  cat.set(N('SpiderInfo'), ctx.obj({ C: [{ URL: everyone('WEBPAGE') }] }));
  cat.set(N('Dests'), add(Object.fromEntries(each((i, page) => [w('OLDPLACE', i), [page, 'Fit']]))));

  // Bookmarks: a chapter for each page, with sections on all pages.
  const bookmarks = (parent: PDFRef, items: PDFRef[], open = true) => {
    items.forEach((ref, k) => {
      get(ref).set(N('Parent'), parent);
      if (k) get(ref).set(N('Prev'), items[k - 1]);
      if (items[k + 1]) get(ref).set(N('Next'), items[k + 1]);
    });
    get(parent).set(N('First'), items[0]);
    get(parent).set(N('Last'), items.at(-1)!);
    get(parent).set(N('Count'), ctx.obj(open ? items.length : -items.length));
  };
  const outlines = add({ Type: 'Outlines' });
  bookmarks(outlines, each((i, page) => {
    const chapter = add({ Title: T(w('CHAPTER', i)), Dest: [page, 'Fit'] });
    bookmarks(chapter, each((to, at) => add({ Title: T(`${i}: ${w('SECTION', to)}`), A: { S: 'GoTo', D: [at, 'Fit'] } })), false);
    return chapter;
  }));
  cat.set(N('Outlines'), outlines);
  cat.set(N('PageMode'), N('UseOutlines'));

  // Things about the whole document.
  cat.set(N('OpenAction'), ctx.obj([pages[0], 'Fit']));
  cat.set(N('PageLabels'), ctx.obj({ Nums: each((i) => [i - 1, { S: 'D', St: 7, P: T(w('LABEL', i)) }]).flat() }));
  cat.set(N('OCProperties'), ctx.obj({ OCGs: layers, D: { Order: [T('Layers'), layers], ON: layers } }));
  cat.set(N('Metadata'), ctx.register(ctx.stream(`<x><xmp:CreatorTool>Maker</xmp:CreatorTool><xmp:Thumbnails><xmpGImg:image>${w('PICTURE', 1)}</xmpGImg:image></xmp:Thumbnails></x>`, { Type: 'Metadata', Subtype: 'XML' })));
  const article = add({ Type: 'Thread', I: { Title: everyone('ARTICLE') } });
  const parts = each((_, P) => add({ Type: 'Bead', T: article, P, R: [72, 72, 500, 700] }));
  parts.forEach((part, k) => {
    get(part).set(N('N'), parts[(k + 1) % 4]);
    get(part).set(N('V'), parts[(k + 3) % 4]);
    get(pages[k]).set(N('B'), ctx.obj([part]));
  });
  get(article).set(N('F'), parts[0]);
  cat.set(N('Threads'), ctx.obj([article]));
  for (const d of [cat, ...pages.map(get)]) d.set(N('PieceInfo'), ctx.obj({ Maker: { Private: everyone('PRIVATE') } }));
  cat.set(N('DPartRoot'), ctx.obj({ DPartRootNode: add({ DPM: { To: everyone('RECIPIENT') } }) }));

  if (tagged) {
    const root = ctx.nextRef(), body = ctx.nextRef(), table = ctx.nextRef();
    const tag = (S: string, P: PDFRef, dict: Dict) => add({ Type: 'StructElem', S, P, ...dict });
    const parents: [number, PDFObject][] = [];
    const ids: PDFObject[] = [];
    const rows: PDFRef[] = [];
    const texts: PDFRef[] = [];
    let key = 4;
    const sections = each((i, Pg) => {
      const section = ctx.nextRef();
      const p = tag('P', section, { Pg, K: 0, ID: T(w('ID', i)), T: T(w('TITLE', i)), ActualText: T(w('ACTUAL', i)) });
      const figure = tag('Figure', section, { K: { Type: 'MCR', Pg, MCID: 1 }, Alt: T(w('ALT', i)) });
      const cell = tag('TR', table, { Pg, K: 2, E: T(w('EXPANSION', i)) });
      const things = [notes[i - 1], own[i - 1], ...links[i - 1]].map((Obj) => {
        get(Obj).set(N('StructParent'), ctx.obj(key));
        const t = tag('Annot', section, { K: { Type: 'OBJR', Obj }, Alt: T(w('ALTANNOT', i)) });
        parents.push([key++, t]);
        return t;
      });
      parents.push([i - 1, ctx.obj([p, figure, cell])]);
      ids.push(T(w('ID', i)), p);
      rows.push(cell);
      texts.push(p);
      ctx.assign(section, ctx.obj({ Type: 'StructElem', S: 'Sect', P: body, T: T(w('PART', i)), K: [p, figure, ...things] }));
      return section;
    });
    texts.forEach((p, k) => get(p).set(N('Ref'), ctx.obj([texts[(k + 1) % 4]])));
    parents.sort((a, b) => a[0] - b[0]);
    ctx.assign(table, ctx.obj({ Type: 'StructElem', S: 'Table', P: body, Alt: everyone('SUMMARY'), A: { O: 'Table', Summary: everyone('SUMMARY') }, K: rows }));
    ctx.assign(body, ctx.obj({ Type: 'StructElem', S: 'Document', P: root, T: everyone('SUMMARY'), K: [...sections, table] }));
    ctx.assign(root, ctx.obj({ Type: 'StructTreeRoot', K: body, ParentTree: { Nums: parents.flat() }, IDTree: { Names: ids }, RoleMap: { Annot: 'Span' } }));
    cat.set(N('StructTreeRoot'), root);
    cat.set(N('MarkInfo'), ctx.obj({ Marked: true }));
  }
  await change?.({ pdf, ctx, cat, pages, get, add, annot: (i, dict) => (annot(i, dict), get(pages[i - 1]).set(N('Annots'), ctx.obj(onPage[i - 1])), onPage[i - 1].at(-1)!) });
  return pdf.save({ useObjectStreams: false });
}

// ------------------------------------------------------------------ reading files

/** Everything that can be read in a file without understanding it: its text, unpacked streams and decoded strings. */
function readable(bytes: Uint8Array): string {
  const file = Buffer.from(bytes);
  const raw = file.toString('latin1');
  const parts = [raw];
  for (const m of raw.matchAll(/(?<!end)stream\r?\n/g)) {
    const start = m.index + m[0].length;
    try {
      parts.push(inflateSync(file.subarray(start, raw.indexOf('endstream', start))).toString('latin1'));
    } catch {
      /* not packed */
    }
  }
  const text = parts.join('\n');
  const hex = [...text.matchAll(/<([\da-fA-F]{4,})>/g)].map((m) => Buffer.from(m[1], 'hex'));
  return [text, ...hex.map((b) => (b[0] === 0xfe && b.length % 2 === 0 ? b.swap16().toString('utf16le') : b.toString('latin1')))].join('\n');
}

/** The words of page `i` that are in a file. */
const wordsOf = (bytes: Uint8Array, i: number) => [...new Set([...readable(bytes).matchAll(new RegExp(`([A-Z]+)_${i}_`, 'g'))].map((m) => m[1]))].sort();

/** What a viewer makes of a file. Links and bookmarks say which page they lead to. */
async function view(bytes: Uint8Array) {
  const { paintImageXObject, paintInlineImageXObject } = pdfjs.OPS;
  const pdf = await loadPdf(bytes);
  const pageOf = async (d: any): Promise<number | null> => {
    const dest = typeof d === 'string' ? await pdf.getDestination(d) : d;
    return dest?.[0] ? pdf.getPageIndex(dest[0]).then((k) => k + 1, () => null) : null;
  };
  const read = async (items: any[] | null): Promise<any[]> => Promise.all((items ?? []).map(async (it) => [it.title, await pageOf(it.dest), ...(it.items.length ? [await read(it.items)] : [])]));
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const annots = await page.getAnnotations();
    const { items } = await page.getTextContent();
    pages.push({
      text: items.map((t: any) => t.str).filter((s) => s.trim()).join(' '),
      images: (await page.getOperatorList()).fnArray.filter((fn) => fn === paintImageXObject || fn === paintInlineImageXObject).length,
      links: await Promise.all(annots.filter((a) => a.subtype === 'Link').map(async (a) => a.url ?? (await pageOf(a.dest)))),
      fields: Object.fromEntries(annots.filter((a) => a.subtype === 'Widget').map((a) => [a.fieldName, a.fieldValue])),
    });
  }
  const res = { pages, bookmarks: await read(await pdf.getOutline()), labels: await pdf.getPageLabels() };
  await pdf.loadingTask.destroy();
  return res;
}

/** The tags in a file, each with its words and what is in it. */
async function tagsOf(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const read = (v: PDFObject): any => {
    const o = pdf.context.lookup(v as PDFRef);
    if (!(o instanceof PDFDict) || !o.has(N('S'))) return 'content';
    const k = o.lookup(N('K'));
    const words = ['T', 'Alt', 'ActualText', 'E'].map((key) => o.lookup(N(key))).filter((x) => x).map((x) => (x as PDFString).asString());
    return [[o.get(N('S')), ...words].join(' ').slice(1), ...(k instanceof PDFArray ? k.asArray() : k ? [k] : []).map(read)];
  };
  const k = pdf.catalog.lookup(N('StructTreeRoot'), PDFDict).get(N('K'))!;
  const body = pdf.context.lookup(k as PDFRef);
  return read(body instanceof PDFArray ? body.get(0) : k);
}

/** References in a file to objects that are not there. */
async function broken(bytes: Uint8Array) {
  const { context } = await PDFDocument.load(bytes);
  const out: string[] = [];
  const walk = (o: PDFObject) => {
    if (o instanceof PDFRef) context.lookup(o) || out.push(String(o));
    else if (o instanceof PDFDict) o.values().forEach(walk);
    else if (o instanceof PDFArray) o.asArray().forEach(walk);
    else if (o instanceof PDFStream) walk(o.dict);
  };
  for (const [, o] of context.enumerateIndirectObjects()) walk(o);
  return out;
}

// ------------------------------------------------------------------ the app

let app: App;
/** The files that were saved. */
let disk: Uint8Array[];
let proxy: PDFPageProxy;

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  proxy = Object.getPrototypeOf(await (await loadPdf(await book())).getPage(1));
});
afterAll(() => {
  delete (globalThis as any).pdfjsWorker;
});

beforeEach(() => {
  app = new App();
  for (const feature of [edit, forms, organize, protect]) feature.install(app);
  disk = [];
  vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => {
    disk.push(o.bytes.slice());
    return { name: o.name, handle: o.handle };
  });
  vi.spyOn(app.platform, 'saveFiles').mockImplementation(async (files) => {
    disk.push(...files.map((f) => f.bytes.slice()));
    return files.length;
  });
});
afterEach(() => {
  app.closeDocument();
  vi.restoreAllMocks();
  document.querySelectorAll('.ui-backdrop, .ui-toast').forEach((el) => el.remove());
});

const open = (bytes: Uint8Array) => app.openFiles([{ name: 'book.pdf', bytes, handle: { createWritable() {} } }]);
const id = (i: number) => app.store.pages[i - 1].id;

/** Run a command, fill in the first text box of its dialog if there is one to fill in, and press its main button. */
async function command(name: string, title: string, text?: string) {
  const done = app.run(name);
  const dialog = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>(`.ui-dialog[aria-label="${title}"]`);
    expect(el).toBeTruthy();
    return el!;
  });
  if (text !== undefined) dialog.querySelector<HTMLInputElement>('input[type="text"], input[type="number"]')!.value = text;
  dialog.querySelector<HTMLButtonElement>('.ui-btn-primary')!.click();
  await done;
}

/** The file with only these pages, which must not have become images. */
async function only(pages: number[], opts: Partial<ExportOptions> = {}) {
  const res = (await app.exportPdf({ purpose: 'extract', pageIds: pages.map(id), ...opts }))!;
  expect(res).toMatchObject({ rasterized: false, warnings: [] });
  expect(await broken(res.bytes)).toEqual([]);
  return res.bytes;
}

/** Black out the top of a page. It is then saved as an image. */
function redact(i: number) {
  const area = { x: 72, y: 70, w: 200, h: 40 };
  app.store.addObj(id(i), { id: 'black', type: REDACT, state: 'applied', color: '#000000', rects: [area], ...area });
  vi.spyOn(proxy, 'render').mockReturnValue({ promise: Promise.resolve(), cancel() {} } as any);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ save() {}, restore() {}, fillRect() {} } as any);
  // The start of a JPEG of one pixel, which is all pdf-lib reads.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 17, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9]);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done({ arrayBuffer: async () => jpeg.buffer } as Blob));
}

// ------------------------------------------------------------------ tests

/** What a page that stays loses, because it also says something about other pages. */
const SHARED_WORDS = ['ARTICLE', 'PRIVATE', 'RECIPIENT', 'SUMMARY', 'WEBPAGE'];
/** What doesn't come along when a page is inserted into another document, such as bookmarks and the names of places. */
const ABOUT = ['ACTUAL', 'ALT', 'ALTANNOT', 'ATTACHED', 'CHAPTER', 'EXPANSION', 'ID', 'LABEL', 'NAMED', 'OLDPLACE', 'PART', 'PLACE', 'SECTION', 'TITLE'];

describe.each([['has its own list of fonts and images', false], ['shares one list with all pages', true]])('when each page %s, nothing of a missing page is in the file', (_how, shared) => {
  let source: Uint8Array;
  beforeEach(async () => open((source = await book({ shared }))));

  it('after extracting a page', async () => {
    for (const i of [1, 2, 3, 4]) expect(wordsOf(source, i).length).toBeGreaterThan(35);
    await command('extract-pages', 'Extract pages', '3');
    for (const i of [1, 2, 4]) expect(wordsOf(disk[0], i)).toEqual([]);
    expect(wordsOf(disk[0], 3)).toEqual(wordsOf(source, 3).filter((x) => !SHARED_WORDS.includes(x)));
    expect(await broken(disk[0])).toEqual([]);
  });

  it('after deleting pages and saving', async () => {
    await command('delete-pages', 'Delete pages', '1, 4');
    expect(await app.save()).toBe(true);
    for (const i of [1, 4]) expect(wordsOf(disk[0], i)).toEqual([]);
    for (const i of [2, 3]) expect(wordsOf(disk[0], i)).toEqual(wordsOf(source, i).filter((x) => !SHARED_WORDS.includes(x)));
  });

  it('after splitting', async () => {
    await command('split', 'Split document', '3');
    expect(disk.map((file) => [1, 2, 3, 4].filter((i) => wordsOf(file, i).length))).toEqual([[1, 2, 3], [4]]);
  });

  it('when only some pages of another PDF are inserted', async () => {
    app.closeDocument();
    const other = await PDFDocument.create();
    other.addPage();
    await open(await other.save());
    await app.appendFile({ name: 'book.pdf', bytes: source });
    app.store.removePages([id(2), id(3), id(5)]);
    expect(await app.save()).toBe(true);
    for (const i of [1, 2, 4]) expect(wordsOf(disk[0], i)).toEqual([]);
    expect(wordsOf(disk[0], 3)).toEqual(wordsOf(source, 3).filter((x) => ![...SHARED_WORDS, ...ABOUT].includes(x)));
    expect(await broken(disk[0])).toEqual([]);
  });

  it('when a page was redacted, except for what leads to it', async () => {
    redact(1);
    await app.save();
    expect(wordsOf(disk[0], 1)).toEqual(['CHAPTER', 'LABEL', 'LINKTO', 'OLDPLACE', 'PLACE', 'SECTION']);
    const { pages, bookmarks } = await view(disk[0]);
    expect(pages.map((p) => p.links.filter((to) => to === 1).length)).toEqual([0, 3, 3, 3]);
    expect(bookmarks.map((b) => b[1])).toEqual([1, 2, 3, 4]);
  });
});

describe('what belongs to the pages that stay keeps working', () => {
  it('for pages in another order, one of them twice and turned', async () => {
    await open(await book());
    app.store.duplicatePages([id(3)]);
    app.store.rotatePages([id(4)], 90);
    const file = await only([4, 2, 3]);
    const { pages, bookmarks, labels } = await view(file);
    expect(pages.map((p) => p.text)).toEqual([3, 2, 3].map((i) => ['TEXT', 'FORM', 'ONLAYER', 'ROW'].map((x) => w(x, i)).join(' ')));
    expect(pages.map((p) => p.images)).toEqual([1, 1, 1]);
    // The first of the two copies is the original.
    expect(pages[0].links).toEqual([2, 1, 2, 1, 2, 1, 'https://example.com/URL_3_']);
    expect(pages[1].links).toEqual([2, 1, 2, 1, 2, 1, 'https://example.com/URL_2_']);
    expect(pages[2].links).toEqual([2, 3, 2, 3, 2, 3, 'https://example.com/URL_3_']);
    expect(pages[0].fields).toEqual({ FIELD_3_: 'VALUE_3_', everywhere: 'same', choice: 'OPTION_3_' });
    expect(pages[1].fields).toEqual({ FIELD_2_: 'VALUE_2_', everywhere: 'same', choice: 'OPTION_3_' });
    expect(bookmarks).toEqual([
      ['1: SECTION_2_', 2],
      ['1: SECTION_3_', 1],
      ['CHAPTER_2_', 2, [['2: SECTION_2_', 2], ['2: SECTION_3_', 1]]],
      ['CHAPTER_3_', 1, [['3: SECTION_2_', 2], ['3: SECTION_3_', 1]]],
      ['4: SECTION_2_', 2],
      ['4: SECTION_3_', 1],
    ]);
    expect(labels).toEqual(['LABEL_3_7', 'LABEL_2_7', 'LABEL_3_7']);
  });

  it('and what was added in InkPad is in the file', async () => {
    await open(await book({ shared: true }));
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const { id: asset } = app.store.addAsset({ url: png, mime: 'image/png', w: 1, h: 1 } as any);
    const at = { x: 300, y: 300, w: 200, h: 24 };
    app.store.addObj(id(3), { ...at, type: 'image', asset, rotation: 0 });
    app.store.addObj(id(3), { ...at, type: 'link', target: id(4) });
    app.store.addObj(id(3), { ...at, type: 'link', target: id(1) });
    app.store.addObj(id(3), { ...at, type: 'formfield', kind: 'text', name: 'added', value: 'by hand', h: 24 });
    app.registerExportHook({ id: 'test', decoratePage: (ctx) => ctx.drawText('drawn on it', { x: 72, y: 700, size: 12 }) });
    const { pages } = await view(await only([3, 4]));
    expect(pages[0].text).toContain('drawn on it');
    expect(pages[0].images).toBe(2);
    expect(pages[0].links.at(-1)).toBe(2); // the link to page 1 is not in the file
    expect(pages[0].fields).toMatchObject({ added: 'by hand', FIELD_3_: 'VALUE_3_' });
  });

  it('for links and bookmarks that give a page by its number, or start with something else', async () => {
    await open(await book({ change: ({ annot, get, cat, ctx }) => {
      const tag = (i: number) => get(cat.get(N('StructTreeRoot'))!).lookup(N('IDTree'), PDFDict).lookup(N('Names'), PDFArray).get(2 * i - 1);
      annot(3, { Subtype: 'Link', Dest: [3, 'Fit'] });
      annot(3, { Subtype: 'Link', Dest: [0, 'Fit'] });
      annot(3, { Subtype: 'Link', A: { S: 'GoTo', SD: [tag(1), 'Fit'] } });
      annot(3, { Subtype: 'Link', A: { S: 'GoTo', SD: [tag(3), 'Fit'] } });
      annot(3, { Subtype: 'Link', A: { S: 'URI', URI: T('https://example.com/first'), Next: { S: 'GoTo', D: [0, 'Fit'] } } });
      annot(3, { Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: T('button'), A: { S: 'GoTo', D: [0, 'Fit'] }, AP: { N: ctx.register(ctx.stream('0 0 9 9 re f', { BBox: [0, 0, 9, 9] })) } });
      get(get(cat.get(N('Outlines'))!).get(N('First'))!).set(N('Dest'), ctx.obj([2, 'Fit']));
    } }));
    const file = await only([3, 4]);
    const { pages, bookmarks } = await view(file);
    // pdf.js doesn't follow the link to a tag, but it is there.
    expect(pages[0].links).toEqual([1, 2, 1, 2, 1, 2, 'https://example.com/URL_3_', 2, null, 'https://example.com/first']);
    const pdf = await PDFDocument.load(file);
    expect(pdf.getPage(0).node.Annots()!.asArray().filter((a) => (pdf.context.lookup(a) as PDFDict).lookupMaybe(N('A'), PDFDict)?.has(N('Next')))).toEqual([]);
    expect(pages[0].fields).toHaveProperty('button');
    expect(bookmarks[0].slice(0, 2)).toEqual(['CHAPTER_1_', 1]);
  });

  it('for a link that also draws something, which only stops leading anywhere', async () => {
    await open(await book({ change: ({ annot, pages, ctx }) => annot(3, { Subtype: 'Link', Dest: [pages[0], 'Fit'], AP: { N: ctx.register(ctx.stream('0 0 90 9 re f 0 0 80 9 re f 0 0 70 9 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20] })) } }) }));
    const { pages } = await view(await only([3]));
    expect(pages[0].links).toEqual([1, 1, 1, 'https://example.com/URL_3_', null]);
  });

  it('for bookmarks that are only headings, and shows as many as before', async () => {
    await open(await book({ change: ({ cat, get, add }) => {
      const root = get(cat.get(N('Outlines'))!);
      const [first, second] = [root.get(N('First'))!, get(root.get(N('First'))!).get(N('Next'))!];
      get(first).delete(N('Dest')); // a heading, with one bookmark left below it
      get(second).delete(N('Dest')); // a heading with nothing left below it
      const last = get(second).get(N('Last'))!;
      get(second).set(N('First'), get(get(last).get(N('Prev'))!).get(N('Prev'))!);
      get(second).set(N('Last'), get(second).get(N('First'))!);
      get(get(second).get(N('First'))!).delete(N('Next'));
      const web = add({ Title: T('web'), Parent: root, A: { S: 'URI', URI: T('https://example.com') }, Prev: root.get(N('Last')) });
      get(root.get(N('Last'))!).set(N('Next'), web);
      root.set(N('Last'), web);
    } }));
    const file = await only([3]);
    const { bookmarks } = await view(file);
    expect(bookmarks).toEqual([['CHAPTER_1_', null, [['1: SECTION_3_', 1]]], ['CHAPTER_3_', 1, [['3: SECTION_3_', 1]]], ['4: SECTION_3_', 1], ['web', null]]);
    const pdf = await PDFDocument.load(file);
    const count = (d: PDFDict) => String(d.lookup(N('Count')));
    const root = pdf.catalog.lookup(N('Outlines'), PDFDict);
    expect([count(root), count(root.lookup(N('First'), PDFDict))]).toEqual(['4', '-1']);
    expect(root.lookup(N('Last'), PDFDict).lookup(N('Prev'), PDFDict).lookup(N('Title'))).toEqual(T('4: SECTION_3_'));
  });

  it('for the document as a whole, unless it was about a missing page', async () => {
    await open(await book({ change: ({ get, cat, ctx, add, pages }) => {
      // Page 1 comes first. An article runs over pages 3 and 4. The file of page 1 belongs to the document as well.
      cat.set(N('Outlines'), add({ Type: 'Outlines' }));
      const first = add({ Title: T('first'), Parent: cat.get(N('Outlines')), Dest: [pages[0], 'Fit'] });
      for (const key of ['First', 'Last']) get(cat.get(N('Outlines'))!).set(N(key), first);
      const story = add({ Type: 'Thread', I: { Title: T('STORY_3_') } });
      const parts = [2, 3].map((k) => add({ Type: 'Bead', T: story, P: pages[k], R: [0, 0, 9, 9] }));
      parts.forEach((part, k) => {
        for (const key of ['N', 'V']) get(part).set(N(key), parts[1 - k]);
        get(pages[k + 2]).lookup(N('B'), PDFArray).push(part);
      });
      get(story).set(N('F'), parts[0]);
      cat.lookup(N('Threads'), PDFArray).push(story);
      cat.set(N('AF'), ctx.obj(get(pages[0]).lookup(N('AF'), PDFArray).asArray()));
    } }));
    const read = async (pages: number[]) => {
      const file = await only(pages);
      const pdf = await PDFDocument.load(file);
      return { file, catalog: pdf.catalog, articles: pdf.catalog.lookupMaybe(N('Threads'), PDFArray)?.size(), parts: pdf.getPages().map((p) => p.node.lookupMaybe(N('B'), PDFArray)?.size()) };
    };
    const without = await read([3, 4]);
    expect([without.catalog.has(N('OpenAction')), without.catalog.has(N('Outlines')), String(without.catalog.get(N('PageMode')))]).toEqual([false, false, '/UseNone']);
    expect([without.articles, without.parts, wordsOf(without.file, 3).includes('STORY')]).toEqual([1, [1, 1], true]);
    expect(wordsOf(without.file, 1)).toEqual(['ATTACHED', 'FILE', 'FILENAME']);
    const one = await read([1, 3]);
    expect([one.catalog.has(N('OpenAction')), one.catalog.has(N('Outlines')), String(one.catalog.get(N('PageMode')))]).toEqual([true, true, '/UseOutlines']);
    expect([one.articles, one.parts, wordsOf(one.file, 3).includes('STORY')]).toEqual([undefined, [undefined, undefined], false]);
  });

  it('for page labels, also when pages from elsewhere are in between', async () => {
    await open(await book({ change: ({ cat, ctx }) => {
      const nums = [0, { S: 'r' }, 2, { P: T('A-'), S: 'D', St: 8 }];
      cat.set(N('PageLabels'), ctx.obj({ Kids: [ctx.register(ctx.obj({ Nums: nums }))] }));
    } }));
    expect((await view(await only([1, 2, 3, 4]))).labels).toEqual(['i', 'ii', 'A-8', 'A-9']);
    expect((await view(await only([2, 4]))).labels).toEqual(['ii', 'A-9']);
    expect((await view(await only([4, 3, 2]))).labels).toEqual(['A-9', 'A-8', 'ii']);
    const file = await only([2, 3, 4]);
    expect((await view(file)).labels).toEqual(['ii', 'A-8', 'A-9']);
    const labels = (await PDFDocument.load(file)).catalog.lookup(N('PageLabels'), PDFDict).lookup(N('Nums'), PDFArray);
    expect(labels.size()).toBe(4); // the last page goes on counting
    await app.appendFile({ name: 'other.pdf', bytes: await book() });
    expect((await view(await only([2, 5, 6, 4]))).labels).toEqual(['ii', '2', '3', 'A-9']);
  });

  it('for inserted pages, and for links between them', async () => {
    await open(await book());
    await app.appendFile({ name: 'other.pdf', bytes: await book({ change: ({ annot }) => annot(3, { Subtype: 'Link', Dest: [0, 'Fit'] }) }) });
    const file = await only([1, 7, 8]);
    const { pages } = await view(file);
    expect(pages[0].links).toEqual([1, 1, 1, 'https://example.com/URL_1_']);
    expect(pages[1].links).toEqual([2, 3, 2, 3, 2, 3, 'https://example.com/URL_3_']);
    expect(pages[2].links).toEqual([2, 3, 2, 3, 2, 3, 'https://example.com/URL_4_']);
    expect(pages[1].fields).toMatchObject({ FIELD_3_: 'VALUE_3_', everywhere: 'same' });
    // What is on a page says so.
    const pdf = await PDFDocument.load(file);
    for (const page of pdf.getPages()) for (const a of page.node.Annots()!.asArray()) expect((pdf.context.lookup(a) as PDFDict).get(N('P'))).toBe(page.ref);
  });

  it('for a comment, even if its window or a second copy of its page is not shown', async () => {
    await open(await book({ change: ({ ctx, get, pages, annot }) => {
      const note = get(pages[2]).lookup(N('Annots'), PDFArray).get(0);
      annot(1, { Subtype: 'Popup', Parent: note });
      // InkPad 0.4.0 wrote such files when a page was inserted.
      get(note).set(N('P'), ctx.register(get(pages[2]).clone(ctx)));
    } }));
    const page = (await PDFDocument.load(await only([3]))).getPage(0);
    const note = page.node.Annots()!.lookup(0, PDFDict);
    expect([note.get(N('Subtype')), note.get(N('P'))]).toEqual([N('Highlight'), page.ref]);
  });

  it('for a field of an inserted page, without its boxes on other pages, even if they do not say where they are', async () => {
    await open(await book());
    await app.appendFile({ name: 'other.pdf', bytes: await book({ change: ({ get, pages }) => {
      // Only the fields connect these pages.
      for (const page of pages.map(get)) {
        const annots = page.lookup(N('Annots'), PDFArray);
        for (let k = annots.size() - 1; k >= 0; k--) get(annots.get(k)).get(N('Subtype')) === N('Link') ? annots.remove(k) : get(annots.get(k)).delete(N('P'));
        page.delete(N('B'));
      }
    } }) });
    const file = await only([7]);
    expect([1, 2, 4].flatMap((i) => wordsOf(file, i))).toEqual([]);
    expect(wordsOf(file, 3)).toContain('OPTION');
  });

  it('for an inserted page, without what the app that made it kept there about all its pages', async () => {
    await open(await book());
    await app.appendFile({ name: 'other.pdf', bytes: await book({ tagged: false, change: ({ get, pages }) => {
      for (const page of pages.map(get)) for (const key of ['Annots', 'B', 'AA', 'AF']) page.delete(N(key)); // nothing connects these pages
    } }) });
    const file = await only([7]);
    expect([1, 2, 4].flatMap((i) => wordsOf(file, i))).toEqual([]);
    expect(wordsOf(file, 3)).toEqual(expect.arrayContaining(['FORM', 'IMAGE', 'TEXT']));
  });

  it('for bookmarks that were edited in InkPad after a page was deleted', async () => {
    await open(await book());
    const bookmarks = new Bookmarks(app);
    app.store.removePages([id(1)]);
    const tree = await (bookmarks as any).editable();
    const heading = (title: string, children: any[] = []) => ({ id: title, title, children });
    app.store.setExtra('navigate', { outline: [...tree, heading('Still used', [tree[0]]), heading('Empty now', [heading('Below', [{ ...tree[0], children: [] }])]), heading('Note')] });
    const file = await only([2, 3]); // pages 3 and 4 of the book
    expect((await view(file)).bookmarks).toEqual([
      ['1: SECTION_3_', 1],
      ['1: SECTION_4_', 2],
      ['2: SECTION_3_', 1],
      ['2: SECTION_4_', 2],
      ['CHAPTER_3_', 1, [['3: SECTION_3_', 1], ['3: SECTION_4_', 2]]],
      ['CHAPTER_4_', 2, [['4: SECTION_3_', 1], ['4: SECTION_4_', 2]]],
      ['Still used', null, [['1: SECTION_3_', 1], ['1: SECTION_4_', 2]]],
      ['Note', null],
    ]);
    expect([...wordsOf(file, 1), ...wordsOf(file, 2)]).toEqual([]);
  });
});

describe('the tags of an accessible PDF', () => {
  /** The tags of a page: its text and image, then the comment, the field and `links` links. */
  const part = (i: number, links: number) => [`Sect ${w('PART', i)}`, [`P ${w('TITLE', i)} ${w('ACTUAL', i)}`, 'content'], [`Figure ${w('ALT', i)}`, 'content'], ...Array(2 + links).fill([`Annot ${w('ALTANNOT', i)}`, 'content'])];
  const row = (i: number) => [`TR ${w('EXPANSION', i)}`, 'content'];

  it('stay for the pages that stay, and those that span pages lose their words', async () => {
    const source = await book();
    expect((await tagsOf(source)).slice(1, 3)).toEqual([part(1, 13), part(2, 13)]);
    await open(source);
    const file = await only([2, 3]);
    // Links to pages 2 and 3 in three ways each, and one to the web.
    expect(await tagsOf(file)).toEqual(['Document', part(2, 7), part(3, 7), ['Table', row(2), row(3)]]);
    const root = (await PDFDocument.load(file)).catalog.lookup(N('StructTreeRoot'), PDFDict);
    expect(root.lookup(N('IDTree'), PDFDict).lookup(N('Names'), PDFArray).size()).toBe(4);
    // pdf.js finds the tags of a page through the page's own list.
    const pdf = await loadPdf(file);
    const first: any = await (await pdf.getPage(1)).getStructTree();
    expect(first.children[0].children[0].children.slice(0, 2).map((t: any) => t.alt)).toEqual(['ACTUAL_2_', 'ALT_2_']);
    await pdf.loadingTask.destroy();
  });

  it('that hold a text over two pages keep only their place', async () => {
    await open(await book({ change: ({ get, cat, pages, add, ctx }) => {
      const root = get(cat.get(N('StructTreeRoot'))!);
      const body = get(root.get(N('K'))!);
      const mcr = (page: number, MCID: number) => ({ Type: 'MCR', Pg: pages[page - 1], MCID });
      const file = add({ Type: 'Filespec', F: T('TABLE_1_') });
      const nested = add({ Type: 'StructElem', S: 'Span', E: T('PERHAPS_1_') });
      const nowhere = add({ Type: 'StructElem', S: 'Span', K: nested, ActualText: T('MAYBE_1_') });
      const split = add({
        Type: 'StructElem', S: 'P', P: root.get(N('K')), Pg: pages[0], K: [0, mcr(3, 0), nowhere],
        ActualText: T('BOTH_1_ and BOTH_3_'), Lang: T('en'), AF: [file],
        A: [
          ctx.register(ctx.stream('XML_1_', { O: 'XML-1.00' })),
          { O: 'Layout', TextAlign: 'Center' },
          { O: 'Table', Summary: T('ABOUT_1_'), ColSpan: 2 },
          { O: 'UserProperties', P: [{ N: T('Name'), V: T('USER_1_') }] },
        ],
      });
      (body.lookup(N('K')) as PDFArray).push(split);
      (get(cat.get(N('Names'))!).lookup(N('EmbeddedFiles'), PDFDict).lookup(N('Names')) as PDFArray).push(T('table'));
      (get(cat.get(N('Names'))!).lookup(N('EmbeddedFiles'), PDFDict).lookup(N('Names')) as PDFArray).push(file);
    } }));
    const file = await only([3]);
    expect(wordsOf(file, 1)).toEqual([]);
    const root = (await PDFDocument.load(file)).catalog.lookup(N('StructTreeRoot'), PDFDict);
    const kids = root.lookup(N('K'), PDFDict).lookup(N('K'), PDFArray);
    const tag = kids.lookup(kids.size() - 1, PDFDict);
    expect(tag.keys().map(String).sort()).toEqual(['/A', '/K', '/Lang', '/P', '/S', '/Type']);
    expect(String(tag.get(N('A')))).toBe('[ <<\n>> <<\n/O /Layout\n/TextAlign /Center\n>> <<\n/O /Table\n/ColSpan 2\n>> <<\n/O /UserProperties\n>> ]');
  });

  it('around a link that goes keep the text of the link, but not what was said about it', async () => {
    await open(await book({ change: ({ get, cat, pages, add, annot }) => {
      const root = get(cat.get(N('StructTreeRoot'))!);
      const note = add({ Type: 'StructElem', S: 'Annot', P: root.get(N('K')), K: { Type: 'OBJR', Obj: annot(3, { Subtype: 'Text' }) }, Alt: T('A remark') });
      (get(root.get(N('K'))!).lookup(N('K')) as PDFArray).push(note);
      const link = annot(3, { Subtype: 'Link', Dest: [pages[0], 'Fit'] });
      const span = add({ Type: 'StructElem', S: 'Link', Pg: pages[2], K: [0, { Type: 'OBJR', Obj: link }], Alt: T('go to TEXT_1_') });
      const figure = add({ Type: 'StructElem', S: 'Figure', P: root.get(N('K')), K: span, Alt: T('A map') });
      get(span).set(N('P'), figure);
      (get(root.get(N('K'))!).lookup(N('K')) as PDFArray).push(figure);
    } }));
    expect((await tagsOf(await only([3]))).slice(-2)).toEqual([['Annot A remark', 'content'], ['Figure A map', ['Link', 'content']]]);
  });

  it('go altogether when none is about a page that stays, or when they can not be read', async () => {
    await open(await book({ change: ({ cat, get }) => {
      const root = get(cat.get(N('StructTreeRoot'))!);
      const body = get(root.get(N('K'))!);
      body.set(N('K'), body.lookup(N('K'), PDFArray).get(0)); // only the part on page 1
    } }));
    const pdf = await PDFDocument.load(await only([3]));
    expect([pdf.catalog.has(N('StructTreeRoot')), pdf.catalog.has(N('MarkInfo'))]).toEqual([false, false]);
  });
});

describe('form fields', () => {
  it('keep each box with its own option when others go', async () => {
    await open(await book());
    const file = await only([2, 4]);
    const { pages } = await view(file);
    expect(pages.map((p) => p.fields.choice)).toEqual([null, null]); // page 3 had the chosen one
    const form = (await PDFDocument.load(file)).getForm();
    expect(form.acroForm.dict.lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict).has(N('F0'))).toBe(true);
    const choice = form.getRadioGroup('choice');
    expect(choice.getOptions()).toEqual(['OPTION_2_', 'OPTION_4_']);
    expect(choice.acroField.dict.has(N('V'))).toBe(false);
  });

  it('keep their value when the boxes that stay do not say what they look like', async () => {
    await open(await book({ change: ({ get, add, annot, cat }) => {
      const tick = add({ FT: 'Btn', T: T('tick'), V: 'Yes' });
      get(tick).set(N('Kids'), get(tick).context.obj([annot(1, { Subtype: 'Widget', Parent: tick }), annot(3, { Subtype: 'Widget', Parent: tick, AS: 'Yes' })]));
      (get(cat.get(N('AcroForm'))!).lookup(N('Fields')) as PDFArray).push(tick);
    } }));
    // The forms feature would draw the boxes first, and then they do say it.
    app.registry.exportHooks = app.registry.exportHooks.filter((hook) => hook.id !== 'forms');
    const field = (await PDFDocument.load(await only([3]))).getForm().getField('tick');
    expect(String(field.acroField.dict.get(N('V')))).toBe('/Yes');
  });

  it('go with the form when no page with a field is left', async () => {
    await open(await book({ tagged: false, change: ({ get, cat }) => {
      const fields = get(cat.get(N('AcroForm'))!).lookup(N('Fields')) as PDFArray;
      while (fields.size() > 2) fields.remove(2); // only those on pages 1 and 2
    } }));
    expect((await PDFDocument.load(await only([2, 3]))).getForm().getFields().map((f) => f.getName())).toEqual(['FIELD_2_']);
    expect((await PDFDocument.load(await only([3, 4]))).catalog.has(N('AcroForm'))).toBe(false);
  });

  it('are taken out of the order of calculation as well', async () => {
    await open(await book({ change: ({ get, add, annot, cat, ctx }) => {
      const sum = add({ FT: 'Tx', T: T('sum'), V: T('SUM_1_') });
      get(sum).set(N('Kids'), ctx.obj([annot(1, { Subtype: 'Widget', Parent: sum, AP: { N: ctx.register(ctx.stream('', { BBox: [0, 0, 9, 9] })) } })]));
      for (const key of ['Fields', 'CO']) (get(cat.get(N('AcroForm'))!).lookup(N(key)) as PDFArray).push(sum);
    } }));
    const file = await only([3]);
    expect(wordsOf(file, 1)).toEqual([]);
    expect((await PDFDocument.load(file)).catalog.lookup(N('AcroForm'), PDFDict).lookup(N('CO'), PDFArray).size()).toBe(1);
  });

  it('go with their last box, even if a button on another page resets them', async () => {
    await open(await book({ change: ({ get, add, annot, cat, ctx }) => {
      const group = add({ T: T('group') });
      const [first, both] = ['FIRST_1_', 'BOTH_9_'].map((V) => add({ FT: 'Tx', T: T(V), V: T(V), Parent: group }));
      get(group).set(N('Kids'), ctx.obj([first]));
      get(first).set(N('Kids'), ctx.obj([annot(1, { Subtype: 'Widget', Parent: first }), annot(2, { Subtype: 'Widget', Parent: first })]));
      get(both).delete(N('Parent'));
      get(both).set(N('Kids'), ctx.obj([annot(1, { Subtype: 'Widget', Parent: both }), annot(3, { Subtype: 'Widget', Parent: both })]));
      const reset = annot(3, { Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: T('reset'), A: { S: 'ResetForm', Fields: [first, group, both] } });
      for (const field of [group, both, reset]) (get(cat.get(N('AcroForm'))!).lookup(N('Fields')) as PDFArray).push(field);
    } }));
    const file = await only([3]);
    expect([wordsOf(file, 1), wordsOf(file, 9)]).toEqual([[], ['BOTH']]);
    expect(readable(file)).not.toContain('(group)');
  });

  it('take a signature with them, wherever else the document mentions it', async () => {
    await open(await book({ change: ({ get, add, annot, cat, ctx }) => {
      const signature = add({ Type: 'Sig', Name: T('SIGNER_1_'), Contents: T('CERTIFICATE_1_') });
      (get(cat.get(N('AcroForm'))!).lookup(N('Fields')) as PDFArray).push(annot(1, { Subtype: 'Widget', FT: 'Sig', T: T('signature'), V: signature }));
      cat.set(N('Perms'), ctx.obj({ DocMDP: signature }));
      cat.set(N('DSS'), ctx.obj({ Certs: [ctx.register(ctx.stream('CERTIFICATE_1_'))] }));
    } }));
    expect(wordsOf(await only([3]), 1)).toEqual([]);
    const all = (await app.exportPdf())!.bytes;
    for (const word of ['SIGNER', 'CERTIFICATE']) expect(wordsOf(all, 1)).toContain(word);
  });

  it('that were on no page before stay as they are', async () => {
    await open(await book({ change: ({ get, add, cat, ctx }) => {
      const loose = add({ Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 9, 9], FT: 'Tx', T: T('loose'), V: T('kept'), AP: { N: ctx.register(ctx.stream('', { BBox: [0, 0, 9, 9] })) } });
      // This one can't even be shown. pdf-lib would fail to draw it.
      const bare = add({ FT: 'Tx', T: T('bare'), V: T('kept, too') });
      for (const field of [loose, bare]) (get(cat.get(N('AcroForm'))!).lookup(N('Fields')) as PDFArray).push(field);
    } }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const form = (await PDFDocument.load(await only([3]))).getForm();
    expect(['loose', 'bare'].map((name) => form.getTextField(name).getText())).toEqual(['kept', 'kept, too']);
  });
});

describe('what a page draws with stays', () => {
  /** Page 3 shows these words by drawing with something unusual from the list that it shares with the other pages. */
  const shows = async (draw: string, change: (t: Tools, lists: Record<string, PDFDict>, form: (draw: string, dict?: Dict) => PDFRef) => unknown) => {
    await open(await book({ shared: true, change: (t) => {
      const { ctx, get, pages } = t;
      const lists = Object.fromEntries(['Font', 'XObject', 'Properties'].map((key) => [key, get(pages[2]).lookup(N('Resources'), PDFDict).lookup(N(key), PDFDict)]));
      const form = (s: string, dict: Dict = {}) => ctx.register(ctx.stream(s, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], ...dict }));
      change(t, lists, form);
      get(pages[2]).set(N('Contents'), ctx.obj([get(pages[2]).get(N('Contents')), ctx.register(ctx.stream(draw))]));
    } }));
    const file = await only([3]);
    const [page] = (await view(file)).pages;
    return { file, page };
  };

  it('when its name is written in another way', async () => {
    const { page } = await shows('/Odd#20N#61me Do', (_t, { XObject }, form) => XObject.set(PDFName.of('Odd Name'), form('BT /F0 9 Tf (Odd) Tj ET')));
    expect(page.text).toMatch(/Odd$/);
  });

  it('when a form without a list of its own picks from the list of the page', async () => {
    const { page, file } = await shows('/Outer Do', (_t, { XObject }, form) => {
      XObject.set(N('Outer'), form('/Inner Do'));
      XObject.set(N('Inner'), form('BT /F0 9 Tf (Inner) Tj ET /Im1 Do'));
      XObject.set(N('Unused'), form('BT (UNUSED_9_) Tj ET'));
    });
    expect([page.text.endsWith('Inner'), page.images]).toEqual([true, 2]);
    expect([wordsOf(file, 1), wordsOf(file, 2), wordsOf(file, 9)]).toEqual([['IMAGE'], [], []]);
  });

  it('when the letters of a font are drawings', async () => {
    const { file } = await shows('BT /Drawn 9 Tf (a) Tj ET', ({ add, ctx }, { Font }) => Font.set(N('Drawn'), add({
      Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 9, 9], FontMatrix: [1, 0, 0, 1, 0, 0], FirstChar: 97, LastChar: 97, Widths: [9],
      Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, CharProcs: { a: ctx.register(ctx.stream('9 0 d0 /Im2 Do')) },
    })));
    expect((await PDFDocument.load(file)).getPage(0).node.Resources()!.lookup(N('XObject'), PDFDict).keys().map(String).sort()).toEqual(['/Fm3', '/Im2', '/Im3']);
  });

  it('when a field draws with it and has no list', async () => {
    const { file } = await shows('', ({ annot, cat, get }, _lists, form) => {
      (get(cat.get(N('AcroForm'))!).lookup(N('Fields')) as PDFArray).push(annot(3, { Subtype: 'Widget', FT: 'Tx', T: T('logo'), AP: { N: form('/Im4 Do') } }));
    });
    expect(wordsOf(file, 4)).toEqual(['IMAGE']);
  });

  it('when only an outer list has it, where some viewers look too', async () => {
    const { file } = await shows('/Partly Do /Im4 Do', ({ cat, get, ctx }, { XObject }, form) => {
      XObject.set(N('Partly'), form('/Im1 Do /Im2 Do', { Resources: { XObject: { Im2: XObject.get(N('Im3')) } } }));
      const top = get(cat.get(N('Pages'))!);
      top.set(N('Resources'), ctx.obj({ XObject: { Im4: XObject.get(N('Im4')), Spare: form('BT (SPARE_9_) Tj ET') } }));
      XObject.delete(N('Im4'));
    });
    expect([1, 2, 4, 9].map((i) => wordsOf(file, i))).toEqual([['IMAGE'], [], ['IMAGE'], []]);
  });

  it('all of it, when what it draws can not be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const contents: ((ctx: Tools['ctx']) => PDFStream)[] = [
      (ctx) => ctx.stream('q Q', { Filter: 'FlateDecode' }), // not packed at all
      (ctx) => ctx.stream('q Q', { Filter: 'Unheard' }),
      (ctx) => ctx.flateStream('q Q', { DecodeParms: { Predictor: 12, Columns: 4 } }), // pdf-lib ignores the predictor
    ];
    const places: ((t: Tools, content: PDFStream) => unknown)[] = [
      ({ ctx, get, pages }, content) => get(pages[2]).set(N('Contents'), ctx.register(content)),
      ({ ctx, annot }, content) => {
        content.dict.set(N('BBox'), ctx.obj([0, 0, 9, 9]));
        annot(3, { Subtype: 'Stamp', AP: { N: ctx.register(content) } });
      },
    ];
    for (const [content, place] of contents.flatMap((c) => places.map((p) => [c, p] as const))) {
      const { file } = await shows('', (t) => place(t, content(t.ctx)));
      expect(wordsOf(file, 1)).toEqual(['FORM', 'IMAGE', 'LAYER', 'SPAN']);
      app.closeDocument();
    }
  });

  it('and not more, when a drawing that can not be read has a list of its own', async () => {
    const { file } = await shows('', ({ ctx, annot }) => {
      const N0 = ctx.register(ctx.stream('?', { Filter: 'Unheard', BBox: [0, 0, 9, 9], Resources: { XObject: { Own: ctx.register(ctx.stream('OWN_3_')) } } }));
      annot(3, { Subtype: 'Stamp', AP: { N: N0 } });
    });
    expect([1, 2, 4].flatMap((i) => wordsOf(file, i))).toEqual([]);
    expect(wordsOf(file, 3)).toContain('OWN');
  });

  it('all of it, when something unknown uses the list too', async () => {
    const { file } = await shows('', ({ cat, get, pages, ctx }) => cat.set(N('Strange'), ctx.obj({ Uses: get(pages[2]).get(N('Resources')) })));
    expect(wordsOf(file, 1)).toEqual(['FORM', 'IMAGE', 'LAYER', 'SPAN']);
  });

  it('and layers that others are sorted under, even if nothing is on them', async () => {
    await open(await book({ change: ({ cat, ctx, add }) => {
      const oc = cat.lookup(N('OCProperties'), PDFDict);
      const [one, two, three, four] = oc.lookup(N('OCGs'), PDFArray).asArray();
      const above = add({ Type: 'OCG', Name: T('above') });
      oc.lookup(N('OCGs'), PDFArray).push(above);
      oc.lookup(N('D'), PDFDict).set(N('Order'), ctx.obj([one, [two], above, [T('Label'), three], four]));
      oc.lookup(N('D'), PDFDict).set(N('AS'), ctx.obj([{ Event: 'View', OCGs: [one, three] }]));
    } }));
    const pdf = await PDFDocument.load(await only([3]));
    const nameOf = (v: PDFObject): any => { const o = pdf.context.lookup(v as PDFRef); return o instanceof PDFArray ? o.asArray().map(nameOf) : o instanceof PDFDict ? String(o.get(N('Name'))) : String(o); };
    const oc = pdf.catalog.lookup(N('OCProperties'), PDFDict);
    const config = oc.lookup(N('D'), PDFDict);
    expect(nameOf(config.get(N('Order'))!)).toEqual(['(above)', ['(Label)', '(LAYER_3_)']]);
    expect(nameOf(oc.get(N('OCGs'))!)).toEqual(['(LAYER_3_)', '(above)']);
    expect(nameOf((config.lookup(N('AS'), PDFArray).lookup(0) as PDFDict).get(N('OCGs'))!)).toEqual(['(LAYER_3_)']);
  });
});

describe('objects that pdf-lib can not read', () => {
  /** Make an object unreadable for pdf-lib, but not for viewers. It has to have /Pad (.......) in it. */
  const spoil = (bytes: Uint8Array) => {
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).toContain('/Pad (.......)');
    return new Uint8Array(Buffer.from(text.replaceAll('/Pad (.......)', '/Pad  strange  '), 'latin1'));
  };
  const pad = (d: PDFDict) => d.set(N('Pad'), T('.......'));
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));

  it('keep what they lead to', async () => {
    const source = spoil(await book({ change: ({ get, pages, ctx, add }) => {
      // The list of page 3 itself, and the font of page 2 in the list of that page.
      const lists = pages.map((page) => get(page).lookup(N('Resources'), PDFDict));
      pad(lists[2]);
      get(pages[2]).set(N('Resources'), ctx.register(lists[2]));
      const glyphs = add({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier', Encoding: add({ Type: 'Encoding', Differences: [84, 'A'] }) });
      pad(get(glyphs));
      lists[1].set(N('Font'), ctx.obj({ F0: glyphs }));
    } }));
    await open(source);
    const before = await view(source);
    const { pages } = await view(await only([2, 3]));
    for (const i of [0, 1]) expect(pages[i]).toMatchObject({ text: before.pages[i + 1].text, images: 1 });
    expect(pages[0].text).toMatch(/^AEXA_2_/); // each T is an A, says the font's encoding
  });

  it('are left out of bookmarks and tags, because nobody can tell what they are about', async () => {
    await open(spoil(await book({ change: ({ get, cat }) => {
      const first = get(get(cat.get(N('Outlines'))!).get(N('First'))!);
      pad(first);
      pad(get(get(get(cat.get(N('StructTreeRoot'))!).get(N('K'))!).lookup(N('K'), PDFArray).get(0)));
    } })));
    const file = await only([2, 3]);
    expect(wordsOf(file, 1)).toEqual([]);
    const { bookmarks } = await view(file);
    expect(bookmarks.map((b) => b[0])).toEqual(['CHAPTER_2_', 'CHAPTER_3_', '4: SECTION_2_', '4: SECTION_3_']);
    expect((await tagsOf(file)).map((t: any) => t[0])).toEqual(['D', 'Sect PART_2_', 'Sect PART_3_', 'Table']);
  });

  it('stay in the list of attached files if nothing else has to go from it', async () => {
    const source = spoil(await book({ change: ({ get, pages, cat, ctx, add }) => {
      const [name, file] = get(cat.get(N('Names'))!).lookup(N('EmbeddedFiles'), PDFDict).lookup(N('Names'), PDFArray).asArray();
      const part = add({ Limits: [name, name], Names: [name, file] });
      pad(get(part));
      get(cat.get(N('Names'))!).set(N('EmbeddedFiles'), ctx.obj({ Kids: [part] }));
      for (const page of pages) get(page).delete(N('AF'));
    } }));
    await open(source);
    expect(wordsOf(await only([3]), 0)).toEqual(['FILE', 'FILENAME']);
  });

  it('do not lead to missing pages', async () => {
    await open(spoil(await book({ change: ({ get, pages, cat, add }) => {
      const strange = add({ Page: pages[0], Comment: get(pages[0]).lookup(N('Annots'), PDFArray).get(0) });
      pad(get(strange));
      cat.set(N('Strange'), strange);
    } })));
    const res = (await app.exportPdf({ purpose: 'extract', pageIds: [id(3)] }))!;
    expect(wordsOf(res.bytes, 1)).toEqual([]);
    expect(readable(res.bytes)).toContain('strange');
  });
});

describe('other files', () => {
  it('are written as before when no page is missing', async () => {
    const source = await book({ shared: true, change: ({ add, get, pages }) => {
      add({ Forgotten: T('FORGOTTEN_9_') });
      get(pages[0]).lookup(N('Resources'), PDFDict).lookup(N('XObject'), PDFDict).set(N('Unused'), add({ Unused: T('UNUSED_9_') }));
    } });
    await open(source);
    for (const opts of [{}, { purpose: 'extract', pageIds: [4, 3, 2, 1].map(id) }] as Partial<ExportOptions>[]) {
      const { bytes } = (await app.exportPdf(opts))!;
      for (const i of [1, 2, 3, 4, 9]) expect(wordsOf(bytes, i)).toEqual(wordsOf(source, i));
    }
  });

  it('keep what is about all pages when hidden information is removed and no page is missing', async () => {
    const source = await book();
    await open(source);
    app.store.setExtra('protect', { sanitize: { bookmarks: true } });
    const file = (await app.exportPdf())!.bytes;
    for (const i of [1, 2, 3, 4]) expect(wordsOf(file, i)).toEqual(wordsOf(source, i).filter((x) => !['CHAPTER', 'SECTION'].includes(x)));
  });

  it('have their objects numbered without gaps when something was taken out', async () => {
    await open(await book({ change: ({ add }) => void Array.from({ length: 2000 }, (_, i) => add({ Nothing: i })) }));
    const objects = (await PDFDocument.load(await only([3]))).context.enumerateIndirectObjects();
    expect(objects.at(-1)![0].objectNumber).toBe(objects.length);
  });

  it('that InkPad 0.4.0 redacted are cleaned by Remove Hidden Information', async () => {
    // It replaced page 1 and emptied the original, but not the list of images that all pages share or the order of
    // calculation.
    const pdf = await PDFDocument.load(await book({ shared: true, tagged: false }));
    const [form, first] = [pdf.catalog.lookup(N('AcroForm'), PDFDict), pdf.getPage(0)];
    form.lookup(N('Fields'), PDFArray).remove(0);
    for (const key of ['Contents', 'Annots', 'Thumb']) first.node.delete(N(key));
    for (const key of ['Outlines', 'Names', 'Dests', 'OpenAction', 'PageLabels', 'Threads']) pdf.catalog.delete(N(key));
    for (const page of pdf.getPages()) for (const key of ['Annots', 'B', 'PieceInfo', 'AA', 'AF']) page.node.delete(N(key));
    const old = await pdf.save();
    const left = (file: Uint8Array) => wordsOf(file, 1).filter((x) => ['FIELD', 'FORM', 'IMAGE', 'SPAN', 'VALUE'].includes(x));
    expect(left(old)).toHaveLength(5);
    await open(old);
    await command('sanitize', 'Remove Hidden Information');
    expect(await app.save()).toBe(true);
    expect(left(disk[0])).toEqual([]);
    expect(wordsOf(disk[0], 2)).toEqual(expect.arrayContaining(['FORM', 'IMAGE', 'TEXT']));
  });

  it('that InkPad 0.4.0 extracted are cleaned by Remove Hidden Information', async () => {
    // What it did: take the other pages out of the page tree, and nothing else.
    const pdf = await PDFDocument.load(await book({ shared: true }));
    for (const i of [3, 1, 0]) pdf.removePage(i);
    const old = await pdf.save();
    expect(wordsOf(old, 1).length).toBeGreaterThan(35);
    await open(old);
    await command('sanitize', 'Remove Hidden Information');
    expect(await app.save()).toBe(true);
    // It left the page labels as they were, so page 3 had the one of page 1 since then.
    for (const i of [1, 2, 4]) expect(wordsOf(disk[0], i)).toEqual(i === 1 ? ['LABEL'] : []);
    expect(wordsOf(disk[0], 3)).toEqual(expect.arrayContaining(['ACTUAL', 'ALT', 'FIELD', 'FORM', 'IMAGE', 'TEXT', 'VALUE']));
  });
});
