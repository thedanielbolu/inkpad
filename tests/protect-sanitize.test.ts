/**
 * Remove Hidden Information on PDFs with comments from another app. The command, its dialog, the export, pdf-lib and
 * pdf.js run as in the app. There is no canvas here, so for pages saved as images pdf.js only says what it would draw.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFObject, PDFRef, PDFStream, PDFString, StandardFonts } from 'pdf-lib';
import { App } from '../src/core/app';
import type { ExportOptions } from '../src/core/export';
import { loadPdf, pdfjs, type PDFPageProxy } from '../src/core/pdf';
import comments from '../src/features/comments';
import edit from '../src/features/edit';
import forms from '../src/features/forms';
import { flattenOptions } from '../src/features/pagetools/flatten';
import protect from '../src/features/protect';
import { REDACT } from '../src/features/protect/redact';

type Dict = Record<string, any>;
const N = (s: string) => PDFName.of(s);
const SAID = 'Too expensive';
const FILE = 'What it really costs';
const LINK = 'https://example.com/terms';
const AS_IMAGES = 'Some pages could not be saved as editable PDF content, so they were saved as images.';

/** A comment of another app. `draw` is its appearance. */
const comment = (Subtype: string, extra: Dict = {}, draw = `q 1 1 0 rg 0 0 100 20 re f BT /F0 9 Tf (${SAID}) Tj ET Q`) => ({ Subtype, extra, draw });
const onLayer = (name: string) => ({ OC: { Type: 'OCG', Name: PDFString.of(name) } });
const quads = { QuadPoints: [72, 715, 172, 715, 72, 695, 172, 695] };
const highlight = comment('Highlight', quads);
const attached = comment('FileAttachment', { Name: 'Paperclip' });

/**
 * A contract of three pages as another app wrote it. The first page has a field that is filled in, a link and the
 * comments, each with the window that shows its text. `tagged` adds tags for screen readers.
 */
async function contract(list: ReturnType<typeof comment>[], tagged = false) {
  const pdf = await PDFDocument.create();
  const ctx = pdf.context;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 3; i++) pdf.addPage([612, 792]).drawText(`Page ${i} of the contract`, { x: 72, y: 700, size: 18, font });
  const page = pdf.getPage(0);
  const add = (dict: Dict) => {
    const ref = ctx.register(ctx.obj({ Type: 'Annot', Rect: [72, 695, 172, 715], F: 4, P: page.ref, ...dict }));
    page.node.addAnnot(ref);
    return ref;
  };
  const field = pdf.getForm().createTextField('Name');
  field.addToPage(page, { x: 72, y: 500, width: 200, height: 24 });
  field.setText('Ada');
  const widget = page.node.Annots()!.get(0);
  const link = add({ Subtype: 'Link', Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of(LINK) } });
  const notes: PDFObject[] = [];
  for (const { Subtype, extra, draw } of list) {
    const dict: Dict = { Subtype, Contents: PDFString.of(SAID), T: PDFString.of('Grace'), C: [1, 1, 0], ...extra };
    if (draw) dict.AP = { N: ctx.register(ctx.stream(draw, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20], Resources: { Font: { F0: font.ref } } })) };
    // A reply, or its window, belongs to the link, to the field or to the first comment.
    for (const key of ['IRT', 'Parent']) if (extra[key]) dict[key] = { link, field: widget }[extra[key] as string] ?? notes[0];
    if (Subtype === 'FileAttachment') dict.FS = { Type: 'Filespec', F: PDFString.of('costs.txt'), EF: { F: ctx.register(ctx.stream(FILE, { Type: 'EmbeddedFile' })) } };
    const ref = add(dict);
    (ctx.lookup(ref) as PDFDict).set(N('Popup'), add({ Subtype: 'Popup', Parent: ref, Contents: PDFString.of(SAID) }));
    notes.push(ref);
  }
  if (tagged) {
    const root = ctx.nextRef(), body = ctx.nextRef();
    const tag = (S: string, K: unknown, extra: Dict = {}) => ctx.register(ctx.obj({ Type: 'StructElem', S, P: body, Pg: page.ref, K, ...extra } as Dict));
    const points = (Obj: PDFObject) => ({ Type: 'OBJR', Pg: page.ref, Obj });
    const tags = [
      tag('P', 0),
      tag('Link', [1, points(link)]),
      tag('Form', points(widget)),
      // The text that was marked, together with the comment on it, and a comment on its own.
      tag('Span', [2, points(notes[0])]),
      ...notes.slice(1).map((ref) => tag('Annot', ctx.register(ctx.obj(points(ref))), { Alt: PDFString.of(SAID) })),
    ];
    ctx.assign(body, ctx.obj({ Type: 'StructElem', S: 'Document', P: root, K: tags }));
    ctx.assign(root, ctx.obj({ Type: 'StructTreeRoot', K: body, ParentTree: { Nums: tags.flatMap((t, i) => [i, t]) } }));
    pdf.catalog.set(N('StructTreeRoot'), root);
    pdf.catalog.set(N('MarkInfo'), ctx.obj({ Marked: true }));
  }
  return pdf.save({ useObjectStreams: false });
}

/** A saved file: what each page shows, and everything that is in the file. */
async function read(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const shown = await loadPdf(bytes);
  const pages: { text: string; has: string[]; link?: string; field?: string }[] = [];
  for (let i = 1; i <= shown.numPages; i++) {
    const page = await shown.getPage(i);
    const annots = await page.getAnnotations();
    pages.push({
      text: (await page.getTextContent()).items.map((t: any) => t.str).join(''),
      has: annots.map((a) => a.subtype).sort(),
      link: annots.find((a) => a.subtype === 'Link')?.url,
      field: annots.find((a) => a.subtype === 'Widget')?.fieldValue,
    });
  }
  await shown.loadingTask.destroy();
  return { pdf, pages, inside: Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1') };
}

const FIRST = { text: 'Page 1 of the contract', has: ['Link', 'Widget'], link: LINK, field: 'Ada' };
const plain = (i: number) => ({ text: `Page ${i} of the contract`, has: [], link: undefined, field: undefined });

let app: App;
let disk: Uint8Array | null;
/** The text on each page that was drawn as an image. */
let images: string[];
let proxy: PDFPageProxy;

/** Stands in for drawing: notes the text that would be on the image. */
function draw(this: PDFPageProxy, o: any) {
  const { showText, beginMarkedContent, beginMarkedContentProps, endMarkedContent } = pdfjs.OPS;
  const promise = this.getOperatorList({ annotationMode: o.annotationMode }).then((ops) => {
    let text = '';
    let layers = 0;
    ops.fnArray.forEach((fn, i) => {
      if (o.operationsFilter && !o.operationsFilter(i, ops)) return;
      if (fn === showText) text += ops.argsArray[i][0].map((g: any) => g.unicode ?? '').join('');
      if (fn === beginMarkedContent || fn === beginMarkedContentProps) layers++;
      if (fn === endMarkedContent) layers--;
    });
    images.push(layers ? `${text} (a layer was left open, and could hide what comes next)` : text);
  });
  return { promise, cancel() {} } as any;
}

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  proxy = Object.getPrototypeOf(await (await loadPdf(await contract([]))).getPage(1));
});
afterAll(() => {
  delete (globalThis as any).pdfjsWorker;
});

beforeEach(() => {
  app = new App();
  for (const id of ['comment', 'edit', 'fill', 'protect', 'tools']) app.registerMode({ id, label: id, order: 1 });
  for (const feature of [comments, forms, protect]) feature.install(app);
  disk = null;
  vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => {
    disk = o.bytes.slice();
    return { name: o.name, handle: o.handle };
  });
  images = [];
  vi.spyOn(proxy, 'render').mockImplementation(draw);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ save() {}, restore() {}, fillRect() {} } as any);
  // The start of a JPEG of one pixel, which is all pdf-lib reads.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 17, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9]);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done({ arrayBuffer: async () => jpeg.buffer } as Blob));
});
afterEach(() => {
  app.closeDocument();
  vi.restoreAllMocks();
  document.querySelectorAll('.ui-backdrop, .ui-toast').forEach((el) => el.remove());
});

const open = (bytes: Uint8Array) => app.openFiles([{ name: 'contract.pdf', bytes, handle: { createWritable() {} } }]);

/** Run the command. All boxes stay ticked, unless `only` names the ones to keep. Returns what each box said. */
async function removeHidden(only?: string[]) {
  const done = app.run('sanitize');
  const dialog = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>('.ui-dialog[aria-label="Remove Hidden Information"]');
    expect(el).toBeTruthy();
    return el!;
  });
  const boxes = [...dialog.querySelectorAll('label')].map((row) => ({ box: row.querySelector('input')!, name: row.querySelector('strong')!.textContent!, note: row.querySelector('.protect-found')!.textContent! }));
  if (only) for (const { box, name } of boxes) box.checked = only.includes(name);
  [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!.click();
  await done;
  return Object.fromEntries(boxes.map(({ name, note }) => [name, note.replace(' · ', '')]));
}

/** A comment made in InkPad, with a reply. */
const addNote = () => app.store.addObj(app.store.pages[0].id, { id: 'mine', type: 'note', x: 300, y: 80, w: 20, h: 20, text: 'Signed today', author: 'Me', replies: [{ id: 'r1', author: 'Me', text: 'Filed', created: 1 }] });

const toasts = () => [...document.querySelectorAll('.ui-toast > span')].map((t) => t.textContent);

/** Save, and check that no page became an image. */
async function save() {
  expect(await app.save()).toBe(true);
  expect(toasts()).not.toContain(AS_IMAGES);
  expect(images).toEqual([]);
  return read(disk!);
}

/** Black out an area at the bottom of the first page, away from everything on it. That page is then saved as an image. */
const redact = () => {
  const area = { x: 72, y: 700, w: 100, h: 20 };
  app.store.addObj(app.store.pages[0].id, { id: 'black', type: REDACT, state: 'applied', color: '#000000', rects: [area], ...area });
};

describe('removing hidden information from a PDF with comments from another app', () => {
  it.each([
    ['a highlight', [highlight]],
    ['a mark without an appearance, which pdf.js draws itself', [comment('Underline', quads, '')]],
    ['a sticky note', [comment('Text', { Name: 'Comment' })]],
    ['a text box', [comment('FreeText', { DA: PDFString.of('/F0 9 Tf 0 g') })]],
    ['drawings on layers', [1, 2, 3].map((i) => comment('Ink', { InkList: [[80, 700, 160, 710]], ...onLayer(`Review ${i}`) }))],
    ['an attached file', [attached]],
    ['many of them', Array.from({ length: 40 }, () => highlight)],
    ['what is written about the link and the field', [comment('Text', { IRT: 'link' }), comment('FreeText', { IRT: 'link', RT: 'Group' }), comment('Highlight', { IRT: 'field' }), comment('Popup', { Parent: 'field' }, '')]],
  ])('keeps the text, the form and the link, and removes %s', async (_what, list) => {
    await open(await contract(list));
    await removeHidden();
    const { pages, inside } = await save();
    expect(pages).toEqual([FIRST, plain(2), plain(3)]);
    for (const s of [SAID, 'Grace', FILE, '/Popup']) expect(inside).not.toContain(s);
  });

  it('says how many there are, in all files and also hidden ones, and what else is attached', async () => {
    await open(await contract([highlight, comment('Text', { IRT: true }), comment('Stamp', { F: 32 }), attached]));
    await app.appendFile({ name: 'annex.pdf', bytes: await contract([highlight]) });
    addNote();
    edit.install(app);
    app.store.addObj(app.store.pages[0].id, { type: 'whiteout', x: 300, y: 120, w: 20, h: 20, comment: 'Hide the price' });
    expect(await removeHidden()).toMatchObject({ 'Comments and markups': '6 found', 'Attached files': '1 found' });
  });

  it('counts replies only if they don’t answer a comment that counts', async () => {
    await open(await contract([comment('Text', { IRT: 'link' }), comment('Highlight', { IRT: 'field' }), comment('Text', { IRT: true }), comment('FileAttachment', { IRT: true })]));
    expect(await removeHidden()).toMatchObject({ 'Comments and markups': '2 found', 'Attached files': '1 found' });
  });

  it('counts those on the pages that are there, and on a copied page again', async () => {
    await open(await contract([highlight, attached]));
    app.store.duplicatePages([app.store.pages[0].id]);
    expect(await removeHidden()).toMatchObject({ 'Comments and markups': '4 found', 'Attached files': '2 found' });
    app.store.undo();
    app.store.removePages([app.store.pages[0].id, app.store.pages[1].id]);
    expect(await removeHidden()).toMatchObject({ 'Comments and markups': 'none found', 'Attached files': 'none found' });
  });

  it('counts the others if those of one page can’t be read', async () => {
    const pdf = await PDFDocument.load(await contract([highlight, attached]));
    const list = pdf.context.register(pdf.context.obj([pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 9, 9] }))]));
    pdf.getPage(1).node.set(N('Annots'), list);
    // As in a damaged file, its table of objects leads to something else there.
    const n = String(list.objectNumber);
    const file = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1');
    await open(new Uint8Array(Buffer.from(file.replace(`\n${n} 0 obj`, `\n${'9'.repeat(n.length)} 0 obj`), 'latin1')));
    expect(await removeHidden()).toMatchObject({ 'Comments and markups': '2 found', 'Attached files': '1 found' });
  });

  it('says so when there are none', async () => {
    await open(await contract([]));
    expect(await removeHidden()).toMatchObject({ 'Comments and markups': 'none found', 'Attached files': 'none found' });
  });

  it('keeps comments when only attached files are removed', async () => {
    await open(await contract([highlight, attached]));
    await removeHidden(['Attached files']);
    const { pages, inside } = await save();
    expect(pages[0]).toEqual({ ...FIRST, has: ['Highlight', 'Link', 'Popup', 'Popup', 'Widget'] });
    expect(inside).toContain(SAID);
    expect(inside).not.toContain(FILE);
  });

  it('leaves them out of redacted pages, which are saved as images', async () => {
    await open(await contract([comment('Stamp', onLayer('Review')), highlight]));
    redact();
    await removeHidden();
    await app.save();
    expect(images).toEqual(['Page 1 of the contractAda']);
    const { pages, inside } = await read(disk!);
    expect(pages.slice(1)).toEqual([plain(2), plain(3)]);
    expect(inside).not.toContain(SAID);
  });

  it('shows them on redacted pages when they are not to be removed', async () => {
    await open(await contract([highlight, attached]));
    redact();
    await removeHidden(['Metadata', 'Attached files']);
    await app.save();
    expect(images).toEqual([`Page 1 of the contract${SAID}Ada`]); // pdf.js draws form fields last
  });

  it('leaves nothing of a comment that a click on the link shows', async () => {
    const pdf = await PDFDocument.load(await contract([highlight]));
    const [, link, note] = pdf.getPage(0).node.Annots()!.asArray();
    ((pdf.context.lookup(link) as PDFDict).get(N('A')) as PDFDict).set(N('Next'), pdf.context.obj({ S: 'Hide', T: note, H: false }));
    await open(await pdf.save());
    await removeHidden();
    const { pages, inside } = await save();
    expect(pages[0]).toEqual(FIRST);
    expect(inside).not.toContain(SAID);
  });

  it('keeps a note made in InkPad afterwards, with its reply', async () => {
    await open(await contract([highlight]));
    await removeHidden();
    addNote();
    const { pages, inside } = await save();
    expect(pages[0]).toEqual({ ...FIRST, has: ['Link', 'Popup', 'Text', 'Text', 'Widget'] });
    expect(inside).not.toContain(SAID);
  });

  it('doesn’t take the comments in a file that was saved before for InkPad’s own', async () => {
    await open(await contract([highlight]));
    await removeHidden();
    edit.install(app);
    addNote();
    app.store.addObj(app.store.pages[0].id, { id: 'cover', type: 'whiteout', x: 300, y: 120, w: 20, h: 20, comment: 'Hide the price', author: 'Me' });
    const OWN = ['Link', 'Popup', 'Text', 'Text', 'Text', 'Widget'];
    expect((await save()).pages[0].has).toEqual(OWN);
    // Somebody answers both, and the file is inserted into the same document.
    const answered = await PDFDocument.load(disk!);
    const { node } = answered.getPage(0);
    for (const ref of node.Annots()!.asArray()) {
      if ((answered.context.lookup(ref) as PDFDict).has(N('NM'))) node.addAnnot(answered.context.register(answered.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 9, 9], IRT: ref, Contents: PDFString.of(SAID) })));
    }
    await app.appendFile({ name: 'answered.pdf', bytes: await answered.save() });
    const { pages, inside } = await save();
    expect(pages.map((p) => p.has)).toEqual([OWN, [], [], ['Link', 'Widget'], [], []]);
    expect(inside).not.toContain(SAID);
    // Also with the note and the white-out on that page, as Replace Pages puts them there.
    app.store.transact('Replace page', (s) => void s.pages[3].objs.push(...s.pages[0].objs.splice(0)));
    const again = await save();
    expect(again.pages.map((p) => p.has)).toEqual([['Link', 'Widget'], [], [], OWN, [], []]);
    const notes = again.pdf.getPage(3).node.Annots()!.asArray().map((ref) => (again.pdf.context.lookup(ref) as PDFDict).get(N('Contents')) as PDFHexString | undefined);
    expect(notes.map((text) => text?.decodeText())).toContain('Hide the price');
    expect(again.inside).not.toContain(SAID);
  });

  it('leaves a comment on a white-out where it is in such a file if nothing is removed, instead of writing it twice', async () => {
    edit.install(app);
    await open(await contract([]));
    app.store.addObj(app.store.pages[0].id, { id: 'cover', type: 'whiteout', x: 300, y: 120, w: 20, h: 20, comment: 'Hide the price' });
    await save();
    await app.appendFile({ name: 'saved.pdf', bytes: disk! });
    app.store.transact('Replace page', (s) => void s.pages[3].objs.push(...s.pages[0].objs.splice(0)));
    expect((await save()).pages[3].has).toEqual(['Link', 'Text', 'Widget']);
  });

  it('keeps InkPad’s own note if two pages share one list of comments', async () => {
    const pdf = await PDFDocument.load(await contract([highlight]));
    const [one, two] = pdf.getPages().map((p) => p.node);
    const list = pdf.context.register(one.get(N('Annots'))!);
    for (const node of [one, two]) node.set(N('Annots'), list);
    await open(await pdf.save());
    await removeHidden();
    addNote();
    const { pages, inside } = await save();
    expect(pages[0].has).toEqual(['Link', 'Popup', 'Text', 'Text', 'Widget']);
    expect(inside).not.toContain(SAID);
  });

  it('keeps it in an extract, too', async () => {
    await open(await contract([highlight]));
    await removeHidden();
    app.store.addObj(app.store.pages[1].id, { type: 'note', x: 300, y: 80, w: 20, h: 20, text: 'Signed today' });
    const res = (await app.exportPdf({ purpose: 'extract', pageIds: [app.store.pages[1].id] }))!;
    expect((await read(res.bytes)).pages[0].has).toEqual(['Popup', 'Text']);
  });

  it('leaves the fields in their order, which other apps use for the Tab key', async () => {
    const pdf = await PDFDocument.load(await contract([highlight]));
    const page = pdf.getPage(0);
    const choice = pdf.getForm().createRadioGroup('Choice');
    for (const [i, name] of ['A', 'B'].entries()) choice.addOptionToPage(name, page, { x: 72 + i * 30, y: 400, width: 12, height: 12 });
    pdf.getForm().createTextField('Last').addToPage(page, { x: 72, y: 300, width: 200, height: 24 });
    const order = (file: PDFDocument) => file.getPage(0).node.Annots()!.asArray().map((ref) => ['Subtype', 'Rect'].map((key) => String((file.context.lookup(ref) as PDFDict).get(N(key)))).join(' '));
    const before = order(pdf);
    await open(await pdf.save());
    await removeHidden();
    expect(order((await save()).pdf)).toEqual(before.filter((what) => /Link|Widget/.test(what)));
  });

  it('finds comments that pages inherit, since pdf.js shows those too', async () => {
    const pdf = await PDFDocument.load(await contract([highlight]));
    const { node } = pdf.getPage(0);
    pdf.catalog.Pages().set(N('Annots'), node.get(N('Annots'))!);
    node.delete(N('Annots'));
    await open(await pdf.save());
    await removeHidden();
    const { pages, inside } = await save();
    expect(pages.flatMap((p) => p.has)).not.toContain('Highlight');
    expect(inside).not.toContain(SAID);
  });

  it('does the same for copied pages and for pages from another PDF', async () => {
    await open(await contract([highlight]));
    await app.appendFile({ name: 'annex.pdf', bytes: await contract([comment('Stamp', { Name: 'Draft' })]) });
    app.store.duplicatePages([app.store.pages[0].id]);
    await removeHidden();
    const { pages, inside } = await save();
    expect(pages.map((p) => p.text)).toEqual([1, 1, 2, 3, 1, 2, 3].map((i) => `Page ${i} of the contract`));
    for (const i of [0, 1, 4]) expect(pages[i].has).toEqual(['Link', 'Widget']);
    expect(inside).not.toContain(SAID);
  });

  it.each<[string, () => Partial<ExportOptions>, string]>([
    ['extracted', () => ({ purpose: 'extract', pageIds: [app.store.pages[0].id] }), 'Page 1 of the contract'],
    ['flattened', () => flattenOptions({ comments: true, forms: true }), 'Page 1 of the contractAda'],
    ['compressed', () => ({ purpose: 'export', skipPostProcess: true }), 'Page 1 of the contract'],
    ['printed', () => ({ purpose: 'print', skipPostProcess: true, flattenAnnotations: true }), 'Page 1 of the contract'],
  ])('keeps the text when pages are %s', async (_how, opts, text) => {
    await open(await contract([highlight, comment('Square'), comment('Stamp'), attached]));
    await removeHidden();
    const res = (await app.exportPdf(opts()))!;
    expect(res).toMatchObject({ rasterized: false, warnings: [] });
    const { pages, inside } = await read(res.bytes);
    expect(pages[0].text).toBe(text);
    expect(pages[0].link).toBe(LINK);
    expect(inside).not.toContain(SAID);
  });
});

describe('comments in the tags of an accessible PDF', () => {
  /** The tags with what they point to, such as "Link: 1 Link". */
  function tagsOf(pdf: PDFDocument) {
    const look = (v: unknown) => pdf.context.lookup(v as PDFRef) as any;
    const kids = (d: PDFDict) => {
      const k = look(d.get(N('K')));
      return k === undefined ? [] : k instanceof PDFArray ? k.asArray().map(look) : [k];
    };
    const [body] = kids(look(pdf.catalog.get(N('StructTreeRoot'))));
    return kids(body).map((tag) => `${tag.get(N('S')).decodeText()}: ${kids(tag).map((k) => (k instanceof PDFDict ? look(look(k.get(N('Obj'))).get(N('Subtype'))).decodeText() : String(k))).join(' ')}`.trim());
  }

  /** References in the file to objects that are not there. */
  function broken({ context }: PDFDocument) {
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

  it('are gone too, and the other tags stay', async () => {
    const bytes = await contract([highlight, attached, comment('Text')], true);
    expect(tagsOf((await read(bytes)).pdf)).toEqual(['P: 0', 'Link: 1 Link', 'Form: Widget', 'Span: 2 Highlight', 'Annot: FileAttachment', 'Annot: Text']);
    await open(bytes);
    await removeHidden();
    const { pdf, pages, inside } = await save();
    expect(pages).toEqual([FIRST, plain(2), plain(3)]);
    expect(tagsOf(pdf)).toEqual(['P: 0', 'Link: 1 Link', 'Form: Widget', 'Span: 2', 'Annot:', 'Annot:']);
    for (const s of [SAID, 'Grace', FILE]) expect(inside).not.toContain(s);
    expect(broken(pdf)).toEqual([]);
  });

  it('are gone from an extract without their page', async () => {
    await open(await contract([highlight, attached], true));
    await removeHidden();
    const res = (await app.exportPdf({ purpose: 'extract', pageIds: [app.store.pages[1].id] }))!;
    const { pages, inside } = await read(res.bytes);
    expect(pages).toEqual([plain(2)]);
    for (const s of [SAID, 'Grace', FILE]) expect(inside).not.toContain(s);
  });
});

describe('the check after saving, with hidden information removed', () => {
  const drop = (pdf: PDFDocument, page: number, key: string) => pdf.getPage(page).node.delete(N(key));
  const subtype = (pdf: PDFDocument, ref: PDFObject) => String((pdf.context.lookup(ref as PDFRef) as PDFDict).get(N('Subtype')));

  it.each<[string, (pdf: PDFDocument) => unknown]>([
    ['the text of the page with the comments', (pdf) => drop(pdf, 0, 'Contents')],
    ['the text of another page', (pdf) => drop(pdf, 2, 'Contents')],
    ['a form field', (pdf) => {
      const page = pdf.getPage(0).node;
      page.removeAnnot(page.Annots()!.asArray().find((a) => subtype(pdf, a) === '/Widget') as PDFRef);
    }],
  ])('still notices that %s got lost', async (_what, lose) => {
    app.registerExportHook({ id: 'test', finalizeDoc: (pdf, opts) => void (opts.rasterAll || lose(pdf)) });
    await open(await contract([highlight, comment('Stamp')]));
    await removeHidden();
    addNote(); // what it draws must not make up for the loss
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = (await app.exportPdf())!;
    expect(res).toMatchObject({ rasterized: true, warnings: [AS_IMAGES] });
    expect(images).toEqual(['Page 1 of the contractAda', 'Page 2 of the contract', 'Page 3 of the contract']);
  });
});
