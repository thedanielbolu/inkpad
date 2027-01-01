/**
 * Links still work on pages that were inserted from another PDF, duplicated or combined, and no page is in the file twice.
 * The commands, the export, pdf-lib and pdf.js run as in the app. There is no canvas here, so a page that is saved as an
 * image gets an empty one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFObject, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { App } from '../src/core/app';
import { loadPdf, pdfjs, type PDFPageProxy } from '../src/core/pdf';
import organize from '../src/features/organize';
import { mergeFiles } from '../src/features/organize/pdfgen';

type Dict = Record<string, any>;
const N = (s: string) => PDFName.of(s);
const T = (s: string) => PDFString.of(s);

// ------------------------------------------------------------------ the documents

interface Tools {
  ctx: PDFDocument['context'];
  cat: PDFDict;
  pages: PDFRef[];
  get(ref: PDFObject): PDFDict;
  add(o: Dict): PDFRef;
  /** Put a link on page `on`. */
  link(on: number, dict: Dict): PDFRef;
  /** The tag of page `i`. */
  tag(i: number): PDFRef;
}

/** The ways a link can say which page it leads to. Viewers know the first four in every PDF. */
const WAYS: ((to: number, t: Tools) => Dict)[] = [
  (to, { pages }) => ({ Dest: [pages[to - 1], 'XYZ', 0, 100 * to, null] }),
  (to, { pages, add }) => ({ A: add({ S: 'GoTo', D: add([pages[to - 1], 'Fit']) }) }),
  (to) => ({ A: { S: 'GoTo', D: T(`place (${to})`) } }),
  (to) => ({ Dest: `old ${to}` }),
];
const RARE_WAYS: typeof WAYS = [
  (to) => ({ Dest: [to - 1, 'Fit'] }),
  (to, { tag }) => ({ A: { S: 'GoTo', SD: [tag(to), 'Fit'] } }),
  (to, { tag }) => ({ A: { S: 'GoTo', D: T(`place (${to})`), SD: [tag(to), 'Fit'] } }),
  (to, { tag }) => ({ A: { S: 'GoTo', D: T('unknown'), SD: [tag(to), 'Fit'] } }),
];

/**
 * A document of four pages, with links from each page to each page in all these ways. Page 1 is 201 points wide, page 2
 * is 202 points wide and so on, to tell them apart.
 */
async function book({ ways = WAYS, size = 4, width = 200, change }: { ways?: typeof WAYS; size?: number; width?: number; change?: (t: Tools) => unknown } = {}) {
  const pdf = await PDFDocument.create();
  const { context: ctx, catalog: cat } = pdf;
  const all = Array.from({ length: size }, (_, k) => k + 1);
  const leaves = all.map((i) => {
    const page = pdf.addPage([width + i, 500]);
    page.drawRectangle({ x: 10, y: 10, width: 90, height: 10 * i });
    return page;
  });
  const pages = leaves.map((p) => p.ref);
  const add = (o: Dict) => ctx.register(ctx.obj(o));
  const get = (ref: PDFObject) => ctx.lookup(ref as PDFRef) as PDFDict;

  const root = ctx.nextRef();
  const tags = pages.map((Pg, k) => add({ Type: 'StructElem', S: 'P', P: root, Pg, Alt: T(`TAG_${k + 1}_`) }));
  ctx.assign(root, ctx.obj({ Type: 'StructTreeRoot', K: tags }));
  cat.set(N('StructTreeRoot'), root);

  // One list of names is written in hex, the other one is of the older kind.
  const place = (i: number) => PDFHexString.of(Buffer.from(`place (${i})`).toString('hex'));
  cat.set(N('Names'), ctx.obj({ Dests: { Kids: all.map((i) => add({ Limits: [place(i), place(i)], Names: [place(i), { D: [pages[i - 1], 'Fit'] }] })) } }));
  // A name that is in both means the one in the first list.
  cat.set(N('Dests'), add(Object.fromEntries(all.flatMap((i) => [[`old ${i}`, [pages[i - 1], 'Fit']], [`place (${i})`, [pages[0], 'Fit']]]))));

  const link = (on: number, dict: Dict) => {
    const ref = add({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 90, 20], P: pages[on - 1], ...dict });
    leaves[on - 1].node.addAnnot(ref);
    return ref;
  };
  const tools: Tools = { ctx, cat, pages, get, add, link, tag: (i) => tags[i - 1] };
  for (const on of all) for (const way of ways) for (const to of all) link(on, way(to, tools));
  await change?.(tools);
  return pdf.save();
}

/** A document of two pages, 101 and 102 points wide, that have the same names as the first two pages of a book. */
const other = () => book({ size: 2, width: 100 });

// ------------------------------------------------------------------ reading files

/** The pages of a file as a viewer shows them: how wide each one is, and for every link the page it leads to. */
async function view(bytes: Uint8Array) {
  const pdf = await loadPdf(bytes);
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const links = (await page.getAnnotations()).filter((a) => a.subtype === 'Link');
    pages.push({
      width: page.view[2],
      links: await Promise.all(links.map(async (a) => {
        const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
        return dest?.[0] ? pdf.getPageIndex(dest[0]).then((k) => k + 1, () => null) : (a.url ?? null);
      })),
    });
  }
  await pdf.loadingTask.destroy();
  return pages;
}

/** A file as pdf-lib reads it. `at` says which page something is, counted from 1. */
async function raw(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages();
  const all = pdf.context.enumerateIndirectObjects();
  const annots = (i: number) => (pages[i - 1].node.Annots()?.asArray() ?? []).map((v) => pdf.context.lookup(v) as PDFDict);
  return {
    pdf,
    pages,
    annots,
    at: (v: PDFObject | undefined) => pages.findIndex((p) => p.ref === v) + 1 || null,
    /** The number of objects of a type or subtype. */
    objects: (type: string) => all.filter(([, o]) => ['Type', 'Subtype'].some((key) => (o instanceof PDFStream ? o.dict : (o as PDFDict)).get?.(N(key)) === N(type))).length,
  };
}

/** Every page is in the file once, and what is on a page says so. Only `images` pages were saved as images. */
async function check(bytes: Uint8Array, images = 0) {
  const { pages, annots, at, objects } = await raw(bytes);
  expect([objects('Page'), objects('Image')]).toEqual([pages.length, images]);
  for (let i = 1; i <= pages.length; i++) for (const a of annots(i)) expect(at(a.get(N('P')))).toBe(i);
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
  organize.install(app);
  disk = [];
  vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => {
    disk.push(o.bytes.slice());
    return { name: o.name, handle: o.handle };
  });
});
afterEach(() => {
  app.closeDocument();
  vi.restoreAllMocks();
  document.querySelectorAll('.ui-backdrop, .ui-toast').forEach((el) => el.remove());
});

const open = (bytes: Uint8Array) => app.openFiles([{ name: 'open.pdf', bytes, handle: { createWritable() {} } }]);
const id = (i: number) => app.store.pages[i - 1].id;

/** Insert Pages from File, which puts them after the first page here. */
async function insert(bytes: Uint8Array) {
  vi.spyOn(app.platform, 'pickFiles').mockResolvedValueOnce([{ name: 'other.pdf', bytes }]);
  await app.run('insert-pages');
}

async function save(images = 0) {
  expect(await app.save()).toBe(true);
  const file = disk.at(-1)!;
  await check(file, images);
  return file;
}

/** The same pages, `n` times over: once for each way to lead there. */
const times = (n: number, ...to: number[]) => Array(n).fill(to).flat();

/** Save pages as images, as if something on them was blacked out. */
function replaceByImage(...pages: string[]) {
  app.registerExportHook({ id: 'test', pageMode: (p) => (pages.includes(p.id) ? 'raster' : undefined) });
  vi.spyOn(proxy, 'render').mockReturnValue({ promise: Promise.resolve(), cancel() {} } as any);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as any);
  // The start of a JPEG of one pixel, which is all pdf-lib reads.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 17, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9]);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done({ arrayBuffer: async () => jpeg.buffer } as Blob));
}

// ------------------------------------------------------------------ tests

describe('links on inserted pages', () => {
  it('lead to the pages that were inserted with them, in whatever way they say which', async () => {
    await open(await other());
    await insert(await book({ ways: [...WAYS, ...RARE_WAYS] }));
    const pages = await view(await save());
    expect(pages.map((p) => p.width)).toEqual([101, 201, 202, 203, 204, 102]);
    for (const i of [2, 3, 4, 5]) expect(pages[i - 1].links).toEqual(times(8, 2, 3, 4, 5));
    for (const i of [1, 6]) expect(pages[i - 1].links).toEqual(times(4, 1, 6)); // by the same names
  });

  it('keep the place on the page', async () => {
    await open(await other());
    await insert(await book());
    const { annots } = await raw(await save());
    expect(annots(4).slice(0, 5).map((a) => String((a.lookup(N('Dest')) ?? a.lookup(N('A'), PDFDict).lookup(N('D'))) as PDFArray).replace(/\d+ 0 R /, ''))).toEqual([
      '[ /XYZ 0 100 null ]', '[ /XYZ 0 200 null ]', '[ /XYZ 0 300 null ]', '[ /XYZ 0 400 null ]', '[ /Fit ]',
    ]);
  });

  it('follow their pages when these are moved, turned or put into a file of their own', async () => {
    await open(await other());
    await insert(await book());
    app.store.movePages([id(5)], 0);
    app.store.rotatePages([id(1)], 90);
    const moved = await view(await save());
    expect(moved.map((p) => p.width)).toEqual([204, 101, 201, 202, 203, 102]);
    for (const i of [1, 3, 4, 5]) expect(moved[i - 1].links).toEqual(times(4, 3, 4, 5, 1));
    const { bytes } = (await app.exportPdf({ purpose: 'extract', pageIds: [3, 4, 5, 1].map(id) }))!;
    await check(bytes);
    for (const page of await view(bytes)) expect(page.links).toEqual(times(4, 1, 2, 3, 4));
  });

  it('come with pages that draw the same as before, also with what they inherit from the page tree', async () => {
    const source = await book({ change: ({ ctx, cat, get, pages }) => {
      const form = (draw: string, dict: Dict = {}) => ctx.register(ctx.stream(draw, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 99, 99], ...dict }));
      const inner = form('0 0 9 9 re f '.repeat(20));
      const tree = get(cat.get(N('Pages'))!);
      tree.set(N('Resources'), ctx.obj({ XObject: { Outer: form('/Inner Do', { Resources: { XObject: { Inner: inner } } }) } }));
      tree.set(N('MediaBox'), ctx.obj([0, 0, 250, 500]));
      tree.set(N('Rotate'), ctx.obj(90));
      for (const key of ['Resources', 'MediaBox']) get(pages[2]).delete(N(key));
      get(pages[2]).set(N('Contents'), ctx.register(ctx.stream('/Outer Do')));
    } });
    const read = async (file: Uint8Array, i: number) => {
      const pdf = await loadPdf(file);
      const page = await pdf.getPage(i);
      const found = { box: page.view, turned: page.rotate, drawn: (await page.getOperatorList()).fnArray.length };
      await pdf.loadingTask.destroy();
      return found;
    };
    const before = await read(source, 3);
    expect(before).toMatchObject({ box: [0, 0, 250, 500], turned: 90 });
    expect(before.drawn).toBeGreaterThan(20);
    await open(await other());
    await insert(source);
    expect(await read(await save(), 4)).toEqual(before);
    expect(await read(await mergeFiles(app, [{ name: 'open.pdf', bytes: source }]), 3)).toEqual(before);
  });

  it('go if their page was not inserted, and the others stay', async () => {
    await open(await other());
    await insert(await book({ ways: [...WAYS, ...RARE_WAYS] }));
    app.store.removePages([id(3), id(5)]);
    const pages = await view(await save());
    expect(pages.map((p) => p.width)).toEqual([101, 201, 203, 102]);
    for (const i of [2, 3]) expect(pages[i - 1].links).toEqual(times(8, 2, 3));
  });

  it('stay if they are on several pages at once, and one of these was not inserted', async () => {
    await open(await other());
    await insert(await book({ ways: [], change: ({ link, get, pages }) => {
      const logo = link(1, { A: { S: 'URI', URI: T('https://example.com') } });
      for (const page of pages.slice(1)) get(page).set(N('Annots'), get(page).context.obj([logo]));
    } }));
    app.store.removePages([id(3)]);
    expect((await view((await app.exportPdf())!.bytes)).map((p) => p.links.length)).toEqual([8, 1, 1, 1, 8]);
  });

  it('lead to the image of a page that was replaced by one', async () => {
    await open(await other());
    await insert(await book());
    replaceByImage(id(4));
    const pages = await view(await save(1));
    expect(pages.map((p) => p.width)).toEqual([101, 201, 202, 203, 204, 102]);
    for (const i of [2, 3, 5]) expect(pages[i - 1].links).toEqual(times(4, 2, 3, 4, 5));
    expect(pages[3].links).toEqual([]);
  });

  it('work in buttons, in events and after other actions, or go from there', async () => {
    const source = await book({ ways: [], change: ({ link, add, pages, get, ctx }) => {
      const to = (i: number) => ({ S: 'GoTo', D: T(`place (${i})`) });
      const web = (Next?: any) => ({ S: 'URI', URI: T('https://example.com'), Next });
      const AP = { N: ctx.register(ctx.stream('0 0 9 9 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] })) };
      const field = add({ FT: 'Btn', Ff: 65536, T: T('buttons'), AA: { K: to(3) } });
      get(field).set(N('Kids'), ctx.obj([link(1, { Subtype: 'Widget', Parent: field, A: to(3), AP }), link(1, { Subtype: 'Widget', Parent: field, A: to(4), AP })]));
      get(pages[0]).set(N('AA'), ctx.obj({ O: to(3), C: to(4) }));
      link(1, { A: web(to(3)) });
      link(1, { A: web([to(4), to(3), web()]) });
      link(1, { A: { ...to(3), Next: web() } });
      link(1, { A: to(4), AP });
      link(1, { Dest: 'old 4', AP });
    } });
    /** What the actions of the inserted page 1 do. */
    const read = async (file: Uint8Array) => {
      const { annots, at, pages } = await raw(file);
      const act = (v: PDFObject | undefined): any => {
        const a = v instanceof PDFRef ? pages[0].doc.context.lookup(v) : v;
        if (a instanceof PDFArray) return a.asArray().map(act);
        if (!(a instanceof PDFDict)) return undefined;
        const what = a.lookup(N('S')) === N('GoTo') ? at(a.lookup(N('D'), PDFArray).get(0)) : 'web';
        return a.has(N('Next')) ? [what, act(a.get(N('Next')))] : what;
      };
      const [first, second] = annots(2);
      const events = pages[1].node.lookup(N('AA'), PDFDict);
      return {
        buttons: [first, second].map((b) => act(b.get(N('A')))),
        field: act((first.lookup(N('Parent'), PDFDict).lookup(N('AA'), PDFDict)).get(N('K'))),
        page: ['O', 'C'].map((key) => act(events.get(N(key)))),
        links: annots(2).slice(2).map((a) => act(a.get(N('A'))) ?? (a.has(N('Dest')) ? at(a.lookup(N('Dest'), PDFArray).get(0)) : undefined)),
      };
    };
    await open(await other());
    await insert(source);
    expect(await read(await save())).toEqual({ buttons: [4, 5], field: 4, page: [4, 5], links: [['web', 4], ['web', [5, 4, 'web']], [4, 'web'], 5, 5] });
    app.store.removePages([id(5)]);
    expect(await read(await save())).toEqual({ buttons: [4, undefined], field: 4, page: [4, undefined], links: [['web', 4], ['web', [4, 'web']], [4, 'web'], undefined, undefined] });
  });

  it('that led nowhere still do, and not to a page of the open document', async () => {
    const lost = (t: Tools) => {
      for (const key of ['Names', 'Dests']) t.cat.delete(N(key));
      t.link(1, { Dest: [9, 'Fit'] });
      t.link(1, { Dest: [null, 'Fit'] });
      t.link(1, { Dest: [t.ctx.nextRef(), 'Fit'] });
      t.link(1, { Subtype: 'Widget', A: { S: 'GoTo', D: T('place (1)') } });
    };
    await open(await other());
    await insert(await book({ change: lost }));
    const file = await save();
    expect((await view(file))[1].links).toEqual([...times(2, 2, 3, 4, 5), ...Array(8 + 3).fill(null)]);
    const button = (await raw(file)).annots(2).at(-1)!;
    expect(String(button.lookup(N('A'), PDFDict).get(N('D')))).toBe('[ null /Fit ]');
  });

  it('bring neither tags nor pages along that the other PDF did not show', async () => {
    await open(await other());
    await insert(await book({ ways: RARE_WAYS, change: ({ ctx, pages, get, link }) => {
      // InkPad 0.4.0 wrote such files: a link, and what is on a page, lead to a second copy that is not in the page tree.
      const second = ctx.register(get(pages[2]).clone(ctx));
      get(link(1, { Dest: [second, 'Fit'] })).set(N('P'), second);
      get(link(2, { A: { S: 'URI', URI: T('https://example.com') } })).set(N('P'), second);
      get(pages[1]).set(N('Thumb'), ctx.nextRef()); // an object that isn't there
    } }));
    expect(await app.save()).toBe(true);
    const { objects, pages } = await raw(disk[0]);
    expect([objects('Page'), pages.length]).toEqual([6, 6]);
    expect(objects('StructElem')).toBe(2); // those of the open document
    expect(pages[2].node.keys()).not.toContain(N('Thumb'));
    const shown = await view(disk[0]);
    expect(shown[1].links).toEqual([...times(4, 2, 3, 4, 5), null]);
    expect(shown[2].links).toEqual([...times(4, 2, 3, 4, 5), 'https://example.com/']);
  });
});

describe('links on duplicated pages', () => {
  it('lead to the pages of the document, or to the copies that were made along with theirs', async () => {
    await open(await book());
    app.store.duplicatePages([id(2), id(3)]);
    const pages = await view(await save());
    expect(pages.map((p) => p.width)).toEqual([201, 202, 202, 203, 203, 204]);
    for (const i of [1, 2, 4, 6]) expect(pages[i - 1].links).toEqual(times(4, 1, 2, 4, 6));
    for (const i of [3, 5]) expect(pages[i - 1].links).toEqual(times(4, 1, 3, 5, 6));
  });

  it('do the same for each of several copies, and in all the ways there are', async () => {
    await open(await book({ ways: RARE_WAYS }));
    app.store.duplicatePages([id(2)]);
    app.store.duplicatePages([id(2)]);
    const pages = await view(await save());
    expect(pages.map((p) => p.width)).toEqual([201, 202, 202, 202, 203, 204]);
    for (const i of [3, 4]) expect(pages[i - 1].links).toEqual(times(4, 1, i, 5, 6));
  });

  it('go if they lead to a page that was deleted, and lead to its image if it was replaced', async () => {
    await open(await book());
    app.store.duplicatePages([id(1), id(2)]);
    app.store.removePages([id(6)]);
    replaceByImage(id(1), id(2));
    const pages = await view(await save(2));
    expect(pages.map((p) => p.width)).toEqual([201, 201, 202, 202, 203]);
    expect(pages.map((p) => p.links)).toEqual([[], [], times(4, 1, 3, 5), times(4, 1, 4, 5), times(4, 1, 3, 5)]);
  });

  it('work for inserted pages as well', async () => {
    await open(await other());
    await insert(await book());
    app.store.duplicatePages([id(2), id(4)]);
    const pages = await view(await save());
    expect(pages.map((p) => p.width)).toEqual([101, 201, 201, 202, 203, 203, 204, 102]);
    for (const i of [2, 4, 5, 7]) expect(pages[i - 1].links).toEqual(times(4, 2, 4, 5, 7));
    for (const i of [3, 6]) expect(pages[i - 1].links).toEqual(times(4, 3, 4, 6, 7));
  });
});

describe('combining files into a new document', () => {
  it('keeps the links in each of them', async () => {
    const files = [await other(), await book({ ways: [...WAYS, ...RARE_WAYS] }), await book()];
    const file = await mergeFiles(app, files.map((bytes, k) => ({ name: `${k}.pdf`, bytes })));
    await check(file);
    const pages = await view(file);
    expect(pages.map((p) => p.links)).toEqual([
      ...Array(2).fill(times(4, 1, 2)),
      ...Array(4).fill(times(8, 3, 4, 5, 6)),
      ...Array(4).fill(times(4, 7, 8, 9, 10)),
    ]);
  });
});

describe('what inserted and combined pages draw with', () => {
  interface Parts { ctx: PDFDocument['context']; page: PDFDict; tree: PDFDict; font: PDFRef; image: PDFRef; spoil(o: PDFObject | undefined): void }

  /** A page that writes TEXT and draws an image. With the right font, each T is an A. `spoil`: pdf-lib can't read it, but viewers can. */
  async function letter(change: (p: Parts) => void) {
    const pdf = await PDFDocument.create();
    const { context: ctx } = pdf;
    for (let i = 0; i < 40; i++) ctx.register(ctx.obj({ Unused: i })); // so the numbers mean nothing in another file
    const page = pdf.addPage([300, 500]).node;
    page.set(N('Contents'), ctx.register(ctx.stream('BT /F0 20 Tf 50 300 Td (TEXT) Tj ET q 80 0 0 40 50 100 cm /Im0 Do Q')));
    change({
      ctx, page, tree: pdf.catalog.Pages(),
      font: ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier', Encoding: ctx.register(ctx.obj({ Type: 'Encoding', Differences: [84, 'A'] })) })),
      image: ctx.register(ctx.stream('12345678', { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })),
      spoil: (o) => ctx.lookup(o, PDFDict).set(N('Pad'), T('.......')),
    });
    const text = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1');
    return new Uint8Array(Buffer.from(text.replaceAll('/Pad (.......)', '/Pad  strange  '), 'latin1'));
  }

  const shows = async (file: Uint8Array, i: number) => {
    const pdf = await loadPdf(file);
    const page = await pdf.getPage(i);
    const { items } = await page.getTextContent();
    const { fnArray } = await page.getOperatorList();
    await pdf.loadingTask.destroy();
    return { text: items.map((t: any) => t.str).join(''), images: fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject).length };
  };
  const cases: [string, (p: Parts) => void][] = [
    ['the list of a page, if pdf-lib can not read it', ({ ctx, page, font, image, spoil }) => {
      const list = ctx.register(ctx.obj({ Font: { F0: font }, XObject: { Im0: image } }));
      spoil(list);
      page.set(N('Resources'), list);
    }],
    ['a font, if pdf-lib can not read it', ({ ctx, page, font, image, spoil }) => {
      spoil(font);
      page.set(N('Resources'), ctx.obj({ Font: { F0: font }, XObject: { Im0: image } }));
    }],
    ['the page tree, if a page has only a part in its own list', ({ ctx, page, tree, font, image }) => {
      tree.set(N('Resources'), ctx.obj({ Font: { F0: font } }));
      page.set(N('Resources'), ctx.obj({ XObject: { Im0: image } }));
    }],
  ];
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));

  it.each(cases)('comes along from %s', async (_what, change) => {
    const source = await letter(change);
    const whole = { text: 'AEXA', images: 1 };
    expect(await shows(source, 1)).toEqual(whole);
    await open(await other());
    await insert(source);
    expect(await shows(await save(1), 2)).toEqual(whole);
    expect(await shows(await mergeFiles(app, [{ name: 'a.pdf', bytes: await other() }, { name: 'b.pdf', bytes: source }]), 3)).toEqual(whole);
  });
});

describe('what is on a page that is not in the file', () => {
  /** Fields on page 2, and buttons on page 1 that reset or hide them. */
  const fields = ({ link, add, get, cat, ctx }: Tools) => {
    const says = (s: string) => ({ N: ctx.register(ctx.stream(`% ${s}`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] })) });
    const text = (name: string, dict: Dict = {}) => ({ FT: 'Tx', T: T(name), V: T(`VALUE_${name}`), ...dict });
    const apart = add(text('apart'));
    const box = link(2, { Subtype: 'Widget', Parent: apart, AP: says('VALUE_drawn') });
    get(apart).set(N('Kids'), ctx.obj([box]));
    const merged = link(2, text('merged', { Subtype: 'Widget' }));
    const silent = link(2, text('silent', { Subtype: 'Widget', P: null })); // it doesn't say which page it is on
    const button = (name: string, A: Dict) => link(1, { Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: T(name), A, AP: says(name) });
    const buttons = [button('reset', { S: 'ResetForm', Fields: [apart, merged, silent] }), button('hide', { S: 'Hide', T: [box, merged, silent] })];
    cat.set(N('AcroForm'), add({ Fields: [apart, merged, silent, ...buttons] }));
  };
  const values = async (file: Uint8Array) => {
    const all = await (await PDFDocument.load(file)).save({ useObjectStreams: false, updateFieldAppearances: false });
    return [...new Set(Buffer.from(all).toString('latin1').match(/VALUE_\w+/g))].sort();
  };

  it('stays behind when others are inserted, even if a button mentions it', async () => {
    await open(await other());
    await insert(await book({ ways: [], change: fields }));
    const ids = app.store.pages.map((p) => p.id);
    expect(await values((await app.exportPdf())!.bytes)).toEqual(['VALUE_apart', 'VALUE_drawn', 'VALUE_merged', 'VALUE_silent']);
    expect(await values((await app.exportPdf({ pageIds: ids.filter((_, k) => k !== 2) }))!.bytes)).toEqual([]);
    replaceByImage(ids[2]);
    const { bytes } = (await app.exportPdf())!;
    expect(await values(bytes)).toEqual([]);
    expect((await raw(bytes)).annots(2)).toHaveLength(2); // the buttons
  });

  it('goes when it was deleted and a page that mentions it is there twice', async () => {
    await open(await book({ ways: [], change: fields }));
    app.store.duplicatePages([id(1)]);
    expect(await values((await app.exportPdf())!.bytes)).toHaveLength(4);
    app.store.removePages([id(3)]);
    const file = await save();
    expect(await values(file)).toEqual([]);
    const { annots } = await raw(file);
    expect([1, 2, 3].map((i) => annots(i).length)).toEqual([2, 2, 0]); // the buttons, twice
  });
});

describe('articles', () => {
  /** An article that runs over all pages, and a link that starts reading it. The first part says which article it is. */
  const article = ({ add, get, pages, ctx, cat, link }: Tools, says = true) => {
    const thread = add({ Type: 'Thread', I: { Title: T('STORY') } });
    if (says) link(1, { A: { S: 'Thread', D: thread } });
    cat.set(N('Threads'), ctx.obj([thread]));
    const parts = pages.map((P, k) => add({ Type: 'Bead', P, R: [0, 0, 9, 9], ...(says && !k ? { T: thread } : {}) }));
    parts.forEach((part, k) => {
      get(part).set(N('N'), parts[(k + 1) % 4]);
      get(part).set(N('V'), parts[(k + 3) % 4]);
      get(pages[k]).set(N('B'), ctx.obj([part]));
    });
    get(thread).set(N('F'), parts[0]);
  };

  it('run over the inserted pages, and go as a whole if one of these is missing', async () => {
    await open(await other());
    await insert(await book({ change: article }));
    const { pages, at, objects } = await raw(await save());
    const on = pages.map((p) => p.node.lookupMaybe(N('B'), PDFArray)?.lookup(0, PDFDict));
    expect(on.map((part) => at(part?.get(N('P'))))).toEqual([null, 2, 3, 4, 5, null]);
    expect(on.map((part) => on.indexOf(part?.lookupMaybe(N('N'), PDFDict)) + 1).slice(1, 5)).toEqual([3, 4, 5, 2]);
    expect(objects('Bead')).toBe(4);
    app.store.removePages([id(4)]);
    const less = await raw(await save());
    expect([less.objects('Bead'), less.objects('Thread'), less.pages.filter((p) => p.node.has(N('B'))).length]).toEqual([0, 0, 0]);
  });

  it('of the open document do the same, even if no part says which article it belongs to', async () => {
    await open(await book({ change: (t) => article(t, false) }));
    expect((await raw(await save())).objects('Bead')).toBe(4);
    app.store.removePages([id(3)]);
    const { pdf, objects } = await raw(await save());
    expect([pdf.catalog.has(N('Threads')), objects('Bead'), objects('Thread')]).toEqual([false, 0, 0]);
  });
});
