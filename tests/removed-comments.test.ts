/**
 * What Remove Hidden Information takes off the screen. The app runs with its window, the command, its dialog, the export,
 * pdf-lib and pdf.js. There is no canvas here, so pdf.js only says what it would draw, and each canvas remembers that.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { App } from '../src/core/app';
import { installBuiltins } from '../src/core/builtins';
import { loadPdf, pdfjs, type PDFDocumentProxy, type PDFPageProxy } from '../src/core/pdf';
import comments from '../src/features/comments';
import compare from '../src/features/compare';
import edit from '../src/features/edit';
import forms from '../src/features/forms';
import navigate from '../src/features/navigate';
import organize from '../src/features/organize';
import pagetools from '../src/features/pagetools';
import { detectCrop } from '../src/features/pagetools/crop';
import { PagePreview } from '../src/features/pagetools/form';
import protect from '../src/features/protect';
import { Shell } from '../src/ui/shell';

type Dict = Record<string, any>;
const LINK = 'https://example.com/terms';
const COMMENTS = ['Highlight', 'Text', 'FileAttachment'];

/**
 * Two pages as another app wrote them. The first has a link and three comments, the second a stamp. Each comment draws the
 * name of its kind. With a form, the sticky note (Text) gets a canvas of its own, and pdf.js leaves the field to the page.
 */
async function contract({ form = true, name = 'Page' } = {}) {
  const pdf = await PDFDocument.create();
  const ctx = pdf.context;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const add = (page: number, Subtype: string, extra: Dict = {}) => {
    const draw = ctx.stream(`BT /F0 9 Tf (${Subtype}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20], Resources: { Font: { F0: font.ref } } });
    const AP = Subtype === 'Link' ? undefined : { N: ctx.register(draw) };
    pdf.getPage(page).node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype, Rect: [20, 100, 70, 120], F: 4, ...(AP && { AP }), ...extra })));
  };
  for (const i of [1, 2]) pdf.addPage([200, 200]).drawText(`${name} ${i}`, { x: 20, y: 150, size: 12, font });
  if (form) {
    const field = pdf.getForm().createTextField('Name');
    field.addToPage(pdf.getPage(0), { x: 20, y: 20, width: 100, height: 20 });
    field.setText('Ada');
  }
  add(0, 'Link', { Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of(LINK) } });
  add(0, 'Highlight', { QuadPoints: [20, 120, 70, 120, 20, 100, 70, 100], C: [1, 1, 0], T: PDFString.of('Grace') });
  add(0, 'Text', { Contents: PDFString.of('Check this') });
  add(0, 'FileAttachment', { FS: { Type: 'Filespec', F: PDFString.of('costs.txt'), EF: { F: ctx.register(ctx.stream('costs', { Type: 'EmbeddedFile' })) } } });
  add(1, 'Stamp');
  return pdf.save();
}

// ------------------------------------------------------------------ a screen without pixels

/** The words on each canvas. One without a size is empty. */
const ink = new WeakMap<HTMLCanvasElement, string[]>();
const on = (canvas: HTMLCanvasElement | null) => (canvas?.width && ink.get(canvas)) || [];
/** How often a page was drawn, what to wait for before a drawing is finished, and how many are waiting for that. */
let drawn = 0;
let hold: Promise<void> | null = null;
let held = 0;

/**
 * What pdf.js is doing with a page. When it reads a page twice at a time, it can mix up the comments. In the app that
 * happens if it has to fetch something for them, such as a Japanese font (HANDOFF.md, Known problems). Here, in one
 * process, it happens every time. So each page is read for one at a time.
 */
const busy = new WeakMap<PDFPageProxy, Promise<unknown>>();
function inTurn<T>(page: PDFPageProxy, read: () => Promise<T>) {
  const done = (busy.get(page) ?? Promise.resolve()).then(read, read);
  busy.set(page, done);
  return done;
}

/** Stands in for pdf.js drawing a page. Annotations with a canvas of their own go there if the caller collects those. */
function draw(this: PDFPageProxy, o: any) {
  const { beginAnnotation, endAnnotation, showText } = pdfjs.OPS;
  // Of a page whose document was closed, pdf.js never says that it is done.
  if (this.destroyed) return { promise: new Promise(() => {}), cancel() {} } as any;
  let stop!: (err: Error) => void;
  const cancelled = new Promise<never>((_, reject) => (stop = reject));
  const paint = async () => {
    const ops = await inTurn(this, () => this.getOperatorList({ annotationMode: o.annotationMode }));
    if (hold) held++;
    await hold;
    drawn++;
    let canvas = o.canvas;
    ink.set(canvas, []);
    ops.fnArray.forEach((fn, i) => {
      if (o.operationsFilter && !o.operationsFilter(i, ops)) return;
      const args = ops.argsArray[i];
      if (fn === beginAnnotation && args[4] && o.annotationCanvasMap) {
        canvas = document.createElement('canvas');
        ink.set(canvas, []);
        o.annotationCanvasMap.set(args[0], canvas);
      }
      if (fn === endAnnotation) canvas = o.canvas;
      if (fn === showText) on(canvas).push(args[0].map((g: any) => g.unicode ?? '').join(''));
    });
  };
  return { promise: Promise.race([paint(), cancelled]), cancel: () => stop(Object.assign(new Error(), { name: 'RenderingCancelledException' })) } as any;
}

/** Pixels that are the same only for the same words. */
function pixels(canvas: HTMLCanvasElement, width: number, height: number) {
  const shade = [...on(canvas).join()].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 200, 7);
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(shade) };
}

/** Whether a page is out of view, in all places, and everything that watches what is in view. */
let away = (_id: string) => false;
const watchers = new Set<{ see(): void }>();
/** Take pages out of view, and bring all others back. */
function scrollAwayFrom(...ids: string[]) {
  away = (id) => ids.includes(id);
  watchers.forEach((w) => w.see());
}

let app: App;
let disk: Uint8Array | null;
/** What all pages and all documents of pdf.js have in common. */
let proxy: PDFPageProxy;
let documents: PDFDocumentProxy;

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const pdf = await loadPdf(await contract());
  documents = Object.getPrototypeOf(pdf);
  proxy = Object.getPrototypeOf(await pdf.getPage(1));
  Object.assign(URL, { createObjectURL: (b: any) => `blob:${b.words.join()}`, revokeObjectURL() {} });
});
afterAll(() => {
  delete (globalThis as any).pdfjsWorker;
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class {
    private els = new Set<HTMLElement>();
    constructor(private notify: (entries: object[]) => void) {
      watchers.add(this);
    }
    see(els: Iterable<HTMLElement> = this.els) {
      const entries = [...els].map((target) => ({ target, isIntersecting: !away((target.dataset.pageId ?? target.dataset.id)!) }));
      queueMicrotask(() => this.notify(entries.filter((e) => this.els.has(e.target))));
    }
    observe(el: HTMLElement) {
      this.els.add(el);
      this.see([el]);
    }
    unobserve(el: HTMLElement) { this.els.delete(el); }
    disconnect() { this.els.clear(); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
  HTMLElement.prototype.scrollTo = HTMLElement.prototype.scrollIntoView = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const ctx: Dict = {
      canvas: this,
      drawImage: (from: HTMLCanvasElement) => ink.set(this, [...on(from)]),
      getImageData: (_x: number, _y: number, w: number, h: number) => pixels(this, w, h),
      createImageData: (w: number, h: number) => pixels(this, w, h),
      measureText: () => ({ width: 1, fontBoundingBoxAscent: 1, fontBoundingBoxDescent: 0 }),
    };
    return new Proxy(ctx, { get: (c, key) => c[key as string] ?? (() => {}) }) as any;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done) {
    done({ words: on(this) } as any);
  });
  vi.spyOn(proxy, 'render').mockImplementation(draw);
  const { getAnnotations } = proxy;
  vi.spyOn(proxy, 'getAnnotations').mockImplementation(function (this: PDFPageProxy, ...args) {
    return inTurn(this, () => getAnnotations.apply(this, args));
  });
  drawn = held = 0;
  hold = disk = null;
  away = () => false;
  watchers.clear();

  app = new App();
  installBuiltins(app);
  for (const feature of [comments, forms, organize, navigate, protect, pagetools, compare]) feature.install(app);
  app.shell = new Shell(app);
  app.shell.mount(document.body);
  app.setMode('view');
  app.emit('ready');
  vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => {
    disk = o.bytes.slice();
    return { name: o.name, handle: o.handle };
  });
});
afterEach(() => {
  app.closeDocument();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const file = (bytes: Uint8Array, name = 'contract.pdf') => ({ name, bytes, handle: { createWritable() {} } });
const find = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll<T>(selector)];
const canvases = (selector: string, root?: ParentNode) => find<HTMLCanvasElement>(selector, root).map(on);

/** The pages in the viewer. A canvas that lies on top of a page counts for as long as it shows. */
const pages = () => app.store.pages.map(({ id }) => {
  const pv = app.viewer.pageView(id)!;
  const own = find('.forms-canvas-host', pv.el).filter((el) => !el.hidden).flatMap((el) => on(el.querySelector('canvas')));
  return [...on(pv.canvas), ...own];
});

/** Everything that shows pages or comments. */
const screen = () => ({
  pages: pages(),
  sidebar: canvases('.navigate-thumb-canvas'),
  organize: find('.organize-img').map((img) => img.getAttribute('src')?.replace('blob:', '').split(',') ?? []),
  list: find('.comments-card-title').map((el) => el.textContent),
});

/** The kinds of annotations that a file has. */
async function kinds(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const annots = pdf.getPages().flatMap((p) => p.node.Annots()?.asArray() ?? []);
  return annots.map((ref) => String((pdf.context.lookup(ref) as PDFDict).get(PDFName.of('Subtype')))).sort();
}

const soon = <T>(check: () => T) => vi.waitFor(check, { timeout: 8000, interval: 20 });

/** Wait until the screen shows the two pages with these comments, and nothing else. */
async function see(first: string[], second: string[], { form = true, name = 'Page' } = {}) {
  const one = [`${name} 1`, ...first];
  const two = [`${name} 2`, ...second];
  // pdf.js draws the field where nobody else does.
  const field = form ? ['Ada'] : [];
  // A note with a canvas of its own lies on top of the page.
  const onPage = form ? [...one.filter((w) => w !== 'Text'), ...one.filter((w) => w === 'Text')] : one;
  const titles: Dict = { Highlight: 'Highlight', Text: 'Note', FileAttachment: 'Attachment', Stamp: 'Stamp' };
  await soon(() => expect(screen()).toEqual({
    pages: [onPage, two],
    sidebar: [[...one, ...field], two],
    organize: [[...one, ...field], two],
    list: [...first, ...second].map((kind) => titles[kind]),
  }));
}

/** Open a file and look at everything once: Organize, the page view and the list of comments. */
async function open(bytes: Uint8Array) {
  await app.openFiles([file(bytes)]);
  app.setMode('organize');
  app.setMode('view');
  app.shell.showRight('comments');
}

/** Run the command. All boxes stay ticked, unless `only` names the ones to keep. */
async function removeHidden(only?: string[], button = 'Remove') {
  const done = app.run('sanitize');
  const dialog = await soon(() => {
    const el = document.querySelector<HTMLElement>('.ui-dialog[aria-label="Remove Hidden Information"]');
    expect(el).toBeTruthy();
    return el!;
  });
  if (only) for (const row of find('label', dialog)) row.querySelector('input')!.checked = only.includes(row.querySelector('strong')!.textContent!);
  find<HTMLButtonElement>('button', dialog).find((b) => b.textContent === button)!.click();
  await done;
}

/** Stop every drawing before it is finished, take some steps, then let them all go on. */
async function duringDrawing(...steps: [step: () => Promise<unknown>, starts: number][]) {
  let go!: () => void;
  hold = new Promise((done) => (go = done));
  for (const [step, starts] of steps) {
    held = 0;
    await step();
    // The next step comes when all of these drawings are under way.
    await soon(() => expect(held).toBe(starts));
  }
  await new Promise((done) => setTimeout(done, 100));
  expect(held).toBe(steps.at(-1)![1]); // and no others
  hold = null;
  go();
}
const undo = () => app.run('undo');
const redo = () => app.run('redo');

// ------------------------------------------------------------------ tests

describe('comments from another app', () => {
  it.each([{ form: true }, { form: false }])('leave every place on screen at once, and come back with Undo and Turn Off ($form)', async (kind) => {
    await open(await contract(kind));
    await see(COMMENTS, ['Stamp'], kind);
    await removeHidden();
    await see([], [], kind);
    expect(find('.comments-empty')).toHaveLength(1);
    await undo();
    await see(COMMENTS, ['Stamp'], kind);
    await redo();
    await see([], [], kind);
    await removeHidden(undefined, 'Turn Off');
    await see(COMMENTS, ['Stamp'], kind);
  });

  it('stay when only attached files are removed, whose icons go', async () => {
    await open(await contract());
    await removeHidden(['Attached files']);
    await see(['Highlight', 'Text'], ['Stamp']);
    await removeHidden(['Comments and markups']);
    await see([], []);
  });

  it.each([true, false])('leave no old picture behind on pages that are out of view (known at the time: %s)', async (known) => {
    await open(await contract());
    await see(COMMENTS, ['Stamp']);
    const { id } = app.store.pages[1];
    if (known) scrollAwayFrom(id);
    else away = (page) => page === id; // the browser reports it a moment later
    await removeHidden();
    const first = ['Page 1', 'Ada'];
    await soon(() => expect(screen()).toMatchObject({ sidebar: [first, []], organize: [first, []] }));
    scrollAwayFrom();
    await see([], []);
  });

  it('stay when neither is removed, and nothing is drawn again', async () => {
    await open(await contract());
    await see(COMMENTS, ['Stamp']);
    const before = drawn;
    await removeHidden(['Metadata', 'JavaScript and actions', 'Bookmarks']);
    await new Promise((done) => setTimeout(done, 200));
    expect(drawn).toBe(before);
    await see(COMMENTS, ['Stamp']);
  });

  it('are gone from the saved file and from the screen alike', async () => {
    await open(await contract());
    await removeHidden();
    await see([], []);
    expect(await app.save()).toBe(true);
    await see([], []);
    expect(await kinds(disk!)).toEqual(['/Link', '/Widget']);
    // What is saved now shows the same when it is opened again.
    await open(disk!);
    await see([], []);
  });

  it('go together with what was written in InkPad about a white-out, which stays', async () => {
    edit.install(app);
    await open(await contract());
    const cover = { id: 'cover', type: 'whiteout', x: 100, y: 80, w: 20, h: 20, color: '#ffffff' };
    app.store.addObj(app.store.pages[0].id, { ...cover, comment: 'Hide the price', author: 'Grace', replies: [{ id: 'r1', author: 'Ada', text: 'Done', created: 1 }] });
    const list = ['Highlight', 'Note', 'Attachment', 'White-out', 'Stamp'];
    await soon(() => expect(screen().list).toEqual(list));
    await removeHidden();
    await soon(() => expect(screen().list).toEqual([]));
    expect(app.store.obj('cover')).toMatchObject(cover);
    expect(await app.save()).toBe(true);
    expect(await kinds(disk!)).toEqual(['/Link', '/Widget']);
    await undo();
    await soon(() => expect(screen().list).toEqual(list));
  });

  it('leave the replies to an attached file in the list if only that is removed, because they are still in the file', async () => {
    const pdf = await PDFDocument.load(await contract({ form: false }));
    const { node } = pdf.getPage(0);
    const attachment = node.Annots()!.asArray().at(-1)!;
    node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [20, 100, 70, 120], F: 4, IRT: attachment, T: PDFString.of('Ada'), Contents: PDFString.of('See sheet 2') })));
    await open(await pdf.save());
    const list = () => find('.comments-card').map((card) => card.getAttribute('aria-label')!.replace('unknown author, ', '')).sort();
    const others = ['Highlight by Grace, page 1', 'Note by page 1', 'Stamp by page 2'];
    await soon(() => expect(list()).toEqual(['Attachment by page 1, 1 reply', ...others]));
    await removeHidden(['Attached files']);
    const left = ['Highlight by Grace, page 1', 'Note by Ada, page 1', 'Note by page 1', 'Stamp by page 2'];
    await soon(() => expect(list()).toEqual(left));
    expect(await app.save()).toBe(true);
    await open(disk!);
    await soon(() => expect(list()).toEqual(left));
    await removeHidden();
    await soon(() => expect(list()).toEqual([]));
  });

  it('show again in the next document', async () => {
    await open(await contract());
    await removeHidden();
    await see([], []);
    app.store.markSaved();
    await open(await contract({ name: 'Annex' }));
    await see(COMMENTS, ['Stamp'], { name: 'Annex' });
  });

  it('are not shown on pages that are inserted later, because they are not saved either', async () => {
    await open(await contract());
    await removeHidden();
    await app.appendFile(file(await contract({ form: false, name: 'Annex' }), 'annex.pdf'));
    await soon(() => expect(pages()).toEqual([['Page 1'], ['Page 2'], ['Annex 1'], ['Annex 2']]));
    await soon(() => expect(canvases('.navigate-thumb-canvas').slice(2)).toEqual([['Annex 1'], ['Annex 2']]));
    app.shell.showRight('comments');
    await new Promise((done) => setTimeout(done, 200));
    expect(screen().list).toEqual([]);
  });

  it('do not take a comment with them that is made in InkPad afterwards', async () => {
    await open(await contract());
    await removeHidden();
    app.store.addObj(app.store.pages[0].id, { type: 'note', x: 100, y: 80, w: 20, h: 20, text: 'Signed today', replies: [] });
    await soon(() => expect(screen().list).toEqual(['Note: “Signed today”']));
    expect(find('.obj-note', app.viewer.el)).toHaveLength(1);
    expect(pages()[0]).toEqual(['Page 1']);
  });
});

describe('the form and the links', () => {
  const field = () => app.viewer.el.querySelector<HTMLInputElement>('.textWidgetAnnotation input')!;

  it('stay, and a field can still be filled in and saved', async () => {
    await open(await contract());
    const input = await soon(() => (expect(field()).toBeTruthy(), field()));
    await removeHidden();
    await see([], []);
    expect(field()).toBe(input); // not built anew, so that what was typed and the cursor stay
    expect(find('.linkAnnotation a', app.viewer.el).map((a) => a.title)).toEqual([LINK]);
    input.value = 'Mary';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Bytes from pdf.js are of another kind here than the ones pdf-lib knows.
    const { pdf } = app.store.source(app.store.primarySourceId!);
    const write = pdf.saveDocument.bind(pdf);
    pdf.saveDocument = async () => new Uint8Array(await write());
    expect(await app.save()).toBe(true);
    expect((await PDFDocument.load(disk!)).getForm().getTextField('Name').getText()).toBe('Mary');
  });

  it('show at once when a file is opened, and are drawn anew when InkPad knows the form', async () => {
    const seen: string[][] = [];
    app.viewer.on('rendered', (id) => id === app.store.pages[0].id && seen.push(pages()[0]));
    // The form is found while the viewer and the sidebar draw the first page.
    let find!: () => void;
    const found = new Promise<void>((done) => (find = done));
    const { getFieldObjects } = documents;
    vi.spyOn(documents, 'getFieldObjects').mockImplementation(async function (this: PDFDocumentProxy) {
      await found;
      return getFieldObjects.call(this);
    });
    const bytes = await contract();
    await duringDrawing([() => app.openFiles([file(bytes)]), 2], [async () => (find(), soon(() => expect(field()).toBeTruthy())), 0]);
    await soon(() => expect(seen).toEqual([['Page 1', ...COMMENTS, 'Ada'], ['Page 1', 'Highlight', 'FileAttachment', 'Text']]));
  });

  it('are there without the comments on a page that comes into view later', async () => {
    away = () => true;
    await app.openFiles([file(await contract())]);
    await removeHidden();
    expect(pages()).toEqual([[], []]);
    scrollAwayFrom();
    await soon(() => expect(pages()).toEqual([['Page 1'], ['Page 2']]));
    expect((await soon(() => (expect(field()).toBeTruthy(), field()))).value).toBe('Ada');
    await undo();
    await soon(() => expect(pages()).toEqual([['Page 1', 'Highlight', 'FileAttachment', 'Text'], ['Page 2', 'Stamp']]));
  });
});

describe('a change that comes while pages are still being drawn', () => {
  it('is what the screen shows in the end', async () => {
    await open(await contract());
    await see(COMMENTS, ['Stamp']);
    const { sidebar, organize } = screen();
    // The viewer and the sidebar draw one page at a time, and Organize two. They finish those before they draw again, or
    // pdf.js would have to read a page for two at once.
    const shown: string[][] = [];
    app.viewer.on('rendered', (id) => id === app.store.pages[0].id && shown.push(pages()[0]));
    new MutationObserver(() => shown.push(screen().organize[0])).observe(find('.organize-img')[0], { attributeFilter: ['src'] });
    const before = drawn;
    await duringDrawing([removeHidden, 4], [undo, 0]);
    await soon(() => expect(drawn - before).toBe(4 + 6)); // these four, then both pages in all three places
    await see(COMMENTS, ['Stamp']);
    expect(shown.filter((words) => !words.includes('Highlight'))).toEqual([]); // not even for a moment
    // Nothing turns blank until the new pictures are ready.
    await duringDrawing([redo, 4], [async () => (expect(screen()).toMatchObject({ sidebar, organize }), undo()), 0], [redo, 0]);
    await see([], []);
  });

  it('does not stop the thumbnails when the document is closed', async () => {
    await open(await contract());
    await removeHidden();
    await see([], []);
    // The sidebar draws a page of another file. While it asks pdf.js about the comments there, the document is closed.
    let answer!: () => void;
    let asked = 0;
    const answered = new Promise<void>((done) => (answer = done));
    const ask = vi.mocked(proxy.getAnnotations).getMockImplementation()!;
    vi.mocked(proxy.getAnnotations).mockImplementation(async function (this: PDFPageProxy, ...args) {
      const all = await ask.apply(this, args);
      if (args[0]?.intent === 'print') {
        asked++;
        await answered;
      }
      return all;
    });
    await app.appendFile(file(await contract({ form: false, name: 'Third' })));
    await soon(() => expect(asked).toBeGreaterThan(0));
    app.store.markSaved();
    await app.openFiles([file(await contract({ name: 'Annex' }))]);
    answer();
    await soon(() => expect(canvases('.navigate-thumb-canvas')).toEqual([['Annex 1', ...COMMENTS, 'Ada'], ['Annex 2', 'Stamp']]));
  });
});

describe('Compare', () => {
  const sides = () => find('.compare-pane').map((pane) => canvases('.compare-canvas', pane));
  const count = () => document.querySelector('.compare-count')!.textContent;
  const press = (selector: string, text = '') => find<HTMLButtonElement>(selector).find((b) => b.textContent!.includes(text))!.click();
  const all = (name: string) => [[`${name} 1`, ...COMMENTS, 'Ada'], [`${name} 2`, 'Stamp']];
  const none = (name: string) => [[`${name} 1`, 'Ada'], [`${name} 2`]];

  /** Open a file, remove what is hidden, and compare it with another one that has the same comments. */
  async function compareWith(name: string) {
    await open(await contract());
    await removeHidden();
    vi.spyOn(app.platform, 'pickFiles').mockResolvedValue([file(await contract({ name }), 'other.pdf')]);
    await app.run('compare');
    await soon(() => expect(sides()).toEqual([none('Page'), all(name)]));
  }

  it('leaves them out of the open document, but not of the other file', async () => {
    await compareWith('Sheet');
    await soon(() => expect(count()).toBe('2 changes'));
    press('.compare-icon-btn[aria-label^="Next"]');
    expect(count()).toBe('1 of 2 changes');
    await undo();
    await soon(() => expect(sides()).toEqual([all('Page'), all('Sheet')]));
    await redo();
    await soon(() => expect(sides()).toEqual([none('Page'), all('Sheet')]));
    expect(count()).toBe('1 of 2 changes'); // the words are the same, so nothing there starts over
  });

  it('looks for differences again when the open document changes', async () => {
    await compareWith('Page');
    press('.compare-seg button', 'Visual');
    await soon(() => expect(count()).toBe('2 differences'));
    await undo();
    await soon(() => expect(count()).toBe('No differences'));
    await soon(() => expect(sides()).toEqual([all('Page'), all('Page')]));
    // Also when it is still at it. Two rows and the search for differences draw then, besides the places behind.
    // These three start over with the next step.
    const steps: string[] = [];
    const progress = () => ({ set: (_: number, text: string) => steps.push(text), close() {}, cancelled: false });
    Object.assign(app, { ui: { ...app.ui, progress } });
    await duringDrawing([redo, 3 + 4], [undo, 3]);
    await soon(() => expect(count()).toBe('No differences'));
    await soon(() => expect(sides()).toEqual([all('Page'), all('Page')]));
    expect(steps).toEqual(['Page 1 of 2', 'Page 1 of 2', 'Page 2 of 2']); // the first search stops where it is
  });
});

describe('page tools', () => {
  it('go by what is left on the page', async () => {
    await open(await contract({ form: false }));
    await removeHidden();
    const looked: string[][] = [];
    const ctx = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!;
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, ...args: any[]) {
      if (args[1]?.willReadFrequently) looked.push(on(this));
      return ctx.apply(this, args as any);
    });
    await detectCrop(app, app.store.pages[0]);
    expect(looked).toEqual([['Page 1']]);
    const preview = new PagePreview(app, () => {});
    await soon(() => expect(canvases('canvas', preview.el)).toEqual([['Page 1']]));
  });
});
