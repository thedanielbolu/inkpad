/**
 * Videos, sounds, icons and files of pages that are not part of a file any more. The document can also list them by name,
 * for scripts or for the user to open. The export, pdf-lib and pdf.js run as in the app.
 */
import { inflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { App } from '../src/core/app';
import { loadPdf, type PDFPageProxy } from '../src/core/pdf';
import forms from '../src/features/forms';
import protect from '../src/features/protect';
import { REDACT } from '../src/features/protect/redact';

type Dict = Record<string, any>;
const N = (s: string) => PDFName.of(s);
const T = (s: string) => PDFString.of(s);
/** A word that belongs to page `i`, such as VIDEO_2_. */
const w = (what: string, i: number) => `${what}_${i}_`;

interface Tools {
  ctx: PDFDocument['context'];
  cat: PDFDict;
  pages: PDFRef[];
  get(ref: PDFObject): PDFDict;
  add(o: Dict): PDFRef;
  /** A file that is embedded in the PDF, with a name and a content that end in the number of the page. */
  file(what: string, i: number): PDFRef;
  /** A video or sound that plays such a file. */
  rendition(file: PDFRef, title: string): PDFRef;
  /** Put an annotation on page `i`. */
  annot(i: number, dict: Dict): PDFRef;
  /** The annotation that shows the video of page `i`, and the video. */
  screens: PDFRef[];
  videos: PDFRef[];
  /** One of the document's lists of names: names and values in turn. */
  listed(key: string): PDFArray;
}

/** Three pages, each with a video, an interactive clip, a sound, a movie and a button with an icon. */
async function show(change?: (t: Tools) => unknown) {
  const pdf = await PDFDocument.create();
  const { context: ctx, catalog: cat } = pdf;
  const pages = [1, 2, 3].map(() => pdf.addPage([400, 300]).ref);
  const each = <X,>(fn: (i: number) => X) => [1, 2, 3].map(fn);
  const get = (ref: PDFObject) => ctx.lookup(ref as PDFRef) as PDFDict;
  const add = (o: Dict) => ctx.register(ctx.obj(o));
  const stream = (s: string, dict: Dict) => ctx.register(ctx.flateStream(s, dict));
  const file = (what: string, i: number) => add({ Type: 'Filespec', F: T(w(`${what}NAME`, i)), EF: { F: stream(w(what, i), { Type: 'EmbeddedFile' }) } });
  const rendition = (D: PDFRef, title: string) => add({ Type: 'Rendition', S: 'MR', N: T(title), C: { Type: 'MediaClip', S: 'MCD', CT: T('video/mp4'), D } });
  const onPage = each((): PDFRef[] => []);
  const annot = (i: number, dict: Dict) => {
    const ref = add({ Type: 'Annot', Rect: [10, 10, 90, 60], P: pages[i - 1], ...dict });
    onPage[i - 1].push(ref);
    get(pages[i - 1]).set(N('Annots'), ctx.obj(onPage[i - 1]));
    return ref;
  };

  const files = each((i) => file('VIDEO', i));
  const videos = each((i) => rendition(files[i - 1], w('TITLE', i)));
  const screens = each((i) => annot(i, { Subtype: 'Screen', T: T(w('SCREEN', i)) }));
  screens.forEach((AN, k) => get(AN).set(N('A'), ctx.obj({ S: 'Rendition', OP: 0, AN, R: videos[k] })));
  const clips = each((i) => {
    const Asset = file('CLIP', i);
    annot(i, { Subtype: 'RichMedia', RichMediaContent: { Assets: { Names: [T(w('ASSET', i)), Asset] }, Configurations: [add({ Instances: [add({ Asset })] })] } });
    return Asset;
  });
  each((i) => annot(i, { Subtype: 'Sound', Sound: stream(w('SOUND', i), { R: 8000 }) }));
  each((i) => annot(i, { Subtype: 'Movie', T: T(w('MOVIETITLE', i)), Movie: { F: file('MOVIE', i) } }));
  const icons = each((i) => stream(`BT (${w('ICON', i)}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 50] }));
  const buttons = each((i) => annot(i, { Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: T(w('BUTTON', i)), MK: { I: icons[i - 1] }, AP: { N: icons[i - 1] } }));
  cat.set(N('AcroForm'), add({ Fields: buttons }));
  const lists: Record<string, PDFObject> = {
    AP: ctx.obj(each((i) => [T(w('ICONLIST', i)), icons[i - 1]]).flat()),
    Renditions: ctx.obj(each((i) => [T(w('VIDEOLIST', i)), videos[i - 1]]).flat()),
    EmbeddedFiles: ctx.obj(each((i) => [T(w('FILELIST', i)), files[i - 1], T(w('CLIPLIST', i)), clips[i - 1]]).flat()),
  };
  cat.set(N('Names'), add(Object.fromEntries(Object.entries(lists).map(([key, Names]) => [key, { Names }]))));
  await change?.({ ctx, cat, pages, get, add, file, rendition, annot, screens, videos, listed: (key) => lists[key] as PDFArray });
  return pdf.save({ useObjectStreams: false });
}

/** The words of page `i` in a file, wherever they are. */
function wordsOf(bytes: Uint8Array, i: number) {
  const file = Buffer.from(bytes);
  const raw = file.toString('latin1');
  const parts = [...raw.matchAll(/(?<!end)stream\r?\n/g)].map((m) => {
    const start = m.index + m[0].length;
    try {
      return inflateSync(file.subarray(start, raw.indexOf('endstream', start))).toString('latin1');
    } catch {
      return ''; // not packed
    }
  });
  return [...new Set([...[raw, ...parts].join('\n').matchAll(new RegExp(`([A-Z]+)_${i}_`, 'g'))].map((m) => m[1]))].sort();
}

/** The names in one of the document's lists. */
async function namesIn(bytes: Uint8Array, key: string) {
  const list = (await PDFDocument.load(bytes)).catalog.lookup(N('Names'), PDFDict).lookupMaybe(N(key), PDFDict);
  return list?.lookup(N('Names'), PDFArray).asArray().filter((_, i) => i % 2 === 0).map((v) => (v as PDFString).asString());
}

let app: App;
let disk: Uint8Array;
let proxy: PDFPageProxy;

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  proxy = Object.getPrototypeOf(await (await loadPdf(await show())).getPage(1));
});
afterAll(() => {
  delete (globalThis as any).pdfjsWorker;
});
beforeEach(() => {
  app = new App();
  for (const feature of [forms, protect]) feature.install(app);
  vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => {
    disk = o.bytes.slice();
    return { name: o.name, handle: o.handle };
  });
});
afterEach(() => {
  app.closeDocument();
  vi.restoreAllMocks();
  document.querySelectorAll('.ui-toast').forEach((el) => el.remove());
});

const open = (bytes: Uint8Array) => app.openFiles([{ name: 'show.pdf', bytes, handle: { createWritable() {} } }]);
const id = (i: number) => app.store.pages[i - 1].id;

/** The file with only these pages, which must not have become images. */
async function only(...pages: number[]) {
  const res = (await app.exportPdf({ purpose: 'extract', pageIds: pages.map(id) }))!;
  expect(res).toMatchObject({ rasterized: false, warnings: [] });
  return res.bytes;
}

/** An annotation in a file by its place on the page. */
async function annotOf(bytes: Uint8Array, page: number, at: number) {
  const pdf = await PDFDocument.load(bytes);
  const annots = pdf.getPage(page - 1).node.Annots()!;
  return annots.lookup(at < 0 ? annots.size() + at : at, PDFDict);
}

describe('videos, sounds, icons and files that the document also lists by name', () => {
  const everything = ['ASSET', 'BUTTON', 'CLIP', 'CLIPLIST', 'CLIPNAME', 'FILELIST', 'ICON', 'ICONLIST', 'MOVIE', 'MOVIENAME', 'MOVIETITLE', 'SCREEN', 'SOUND', 'TITLE', 'VIDEO', 'VIDEOLIST', 'VIDEONAME'];

  it('leave an extract with their page', async () => {
    const source = await show();
    for (const i of [1, 2, 3]) expect(wordsOf(source, i)).toEqual(everything);
    await open(source);
    const file = await only(3);
    expect([1, 2, 3].map((i) => wordsOf(file, i))).toEqual([[], [], everything]);
  });

  it('leave the file when their page is deleted', async () => {
    await open(await show());
    app.store.removePages([id(1), id(2)]);
    expect(await app.save()).toBe(true);
    expect([1, 2, 3].map((i) => wordsOf(disk, i))).toEqual([[], [], everything]);
  });

  it('leave the file when their page is redacted', async () => {
    await open(await show());
    const area = { x: 10, y: 10, w: 90, h: 40 };
    app.store.addObj(id(1), { id: 'black', type: REDACT, state: 'applied', color: '#000000', rects: [area], ...area });
    vi.spyOn(proxy, 'render').mockReturnValue({ promise: Promise.resolve(), cancel() {} } as any);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ save() {}, restore() {}, fillRect() {} } as any);
    // The start of a JPEG of one pixel, which is all pdf-lib reads.
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 17, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9]);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done({ arrayBuffer: async () => jpeg.buffer } as Blob));
    expect(await app.save()).toBe(true);
    expect([1, 2, 3].map((i) => wordsOf(disk, i))).toEqual([[], everything, everything]);
  });

  it('stay with a page that uses them too', async () => {
    await open(await show(({ get, screens, videos }) => (get(screens[2]).lookup(N('A')) as PDFDict).set(N('R'), videos[0])));
    const file = await only(3);
    expect(wordsOf(file, 1)).toEqual(['FILELIST', 'TITLE', 'VIDEO', 'VIDEOLIST', 'VIDEONAME']);
    // Nothing plays the video of page 3 now. That was so before, and a script can still do it.
    expect(wordsOf(file, 3)).toEqual(everything);
  });

  it('go if only their file is used by a page that stays, but the file stays', async () => {
    await open(await show(({ get, videos }) => {
      const [first, , third] = videos.map((v) => get(v).lookup(N('C')) as PDFDict);
      third.set(N('D'), first.get(N('D'))!); // the same video with another title
    }));
    const file = await only(3);
    expect(wordsOf(file, 1)).toEqual(['FILELIST', 'VIDEO', 'VIDEONAME']);
    expect(await namesIn(file, 'Renditions')).toEqual(['VIDEOLIST_3_']);
    expect(await namesIn(file, 'EmbeddedFiles')).toEqual(['FILELIST_1_', 'FILELIST_3_', 'CLIPLIST_3_']);
  });

  it('stay when nothing uses them, because a script can, also with the file they play', async () => {
    await open(await show(({ file, rendition, listed }) => {
      const spare = file('SPARE', 9);
      listed('Renditions').push(T('spare'));
      listed('Renditions').push(rendition(spare, 'spare'));
      for (const [name, value] of [['spare', spare], ['manual', file('MANUAL', 9)]] as const) {
        listed('EmbeddedFiles').push(T(name));
        listed('EmbeddedFiles').push(value);
      }
    }));
    const file = await only(3);
    expect(wordsOf(file, 9)).toEqual(['MANUAL', 'MANUALNAME', 'SPARE', 'SPARENAME']);
    expect(await namesIn(file, 'Renditions')).toEqual(['VIDEOLIST_3_', 'spare']);
    expect(await namesIn(file, 'EmbeddedFiles')).toEqual(['FILELIST_3_', 'CLIPLIST_3_', 'spare', 'manual']);
  });

  it('go even if the lists describe them anew, unless a page that stays has them as well', async () => {
    await open(await show(({ get, add, annot, rendition, listed }) => {
      const files = listed('EmbeddedFiles');
      const videos = listed('Renditions');
      for (const [file, video] of [[1, 1], [9, 5]]) {
        files.set(file, add({ Type: 'Filespec', F: T('again'), EF: get(files.get(file)).get(N('EF')) }));
        videos.set(video, rendition(files.get(file) as PDFRef, 'again'));
      }
      const outside = add({ Type: 'Filespec', F: T(w('OUTSIDE', 1)) }); // a video that is not in the PDF
      annot(1, { Subtype: 'Screen', A: { S: 'Rendition', OP: 0, R: rendition(outside, 'outside') } });
      videos.push(T('outside'));
      videos.push(rendition(outside, 'again'));
    }));
    const file = await only(3);
    expect(wordsOf(file, 1)).toEqual([]);
    expect(await namesIn(file, 'EmbeddedFiles')).toEqual(['FILELIST_3_', 'CLIPLIST_3_']);
    expect(await namesIn(file, 'Renditions')).toEqual(['VIDEOLIST_3_']);
  });

  it('stay when something on another page that pdf-lib can not read leads to them', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = await show(({ annot, videos }) => annot(3, { Subtype: 'Link', A: { S: 'Rendition', OP: 0, R: videos[0] }, Pad: T('.......') }));
    await open(new Uint8Array(Buffer.from(Buffer.from(source).toString('latin1').replace('/Pad (.......)', '/Pad  strange  '), 'latin1')));
    const file = await only(3);
    expect(Buffer.from(file).toString('latin1')).toContain('strange');
    expect(wordsOf(file, 1)).toEqual(['FILELIST', 'TITLE', 'VIDEO', 'VIDEOLIST', 'VIDEONAME']);
  });

  /** Old files can also have their pages as a slideshow, for scripts to start. */
  const slideshow = ({ ctx, cat, get, add, listed }: Tools) => {
    const slides = [1, 2, 3].flatMap((i) => [T(w('SLIDE', i)), listed('EmbeddedFiles').get(4 * i - 3)]);
    get(cat.get(N('Names'))!).set(N('AlternatePresentations'), ctx.obj({ Names: [T('show'), add({ Type: 'SlideShow', Subtype: 'Embedded', Resources: { Names: slides }, StartResource: slides[0] })] }));
  };

  it('are untouched when no page is missing, like a slideshow of all pages, which goes otherwise', async () => {
    await open(await show((t) => {
      t.annot(3, { Subtype: 'Link', A: { S: 'Rendition', OP: 0, AN: t.screens[0], R: t.videos[0] } });
      slideshow(t);
    }));
    const { bytes } = (await app.exportPdf())!;
    for (const i of [1, 2, 3]) expect(wordsOf(bytes, i)).toEqual([...everything, 'SLIDE'].sort());
    expect((await annotOf(bytes, 3, -1)).has(N('A'))).toBe(true);
    const file = await only(3);
    expect([1, 2, 3].map((i) => wordsOf(file, i))).toEqual([[], [], everything]);
  });

  it('go with everything else that Remove Hidden Information takes out, but only with what uses them', async () => {
    await open(await show(slideshow));
    const without = async (...boxes: string[]) => {
      app.store.setExtra('protect', { sanitize: Object.fromEntries(boxes.map((box) => [box, true])) });
      const { bytes } = (await app.exportPdf())!;
      const [one, two, three] = [1, 2, 3].map((i) => wordsOf(bytes, i));
      expect([two, three]).toEqual([one, one]); // no page is missing
      return one;
    };
    expect(await without('metadata', 'bookmarks')).toEqual([...everything, 'SLIDE'].sort());
    const listed = ['ICONLIST', 'SLIDE', 'TITLE', 'VIDEOLIST'];
    expect(await without('scripts')).toEqual(everything.filter((word) => !listed.includes(word)));
    expect(await without('metadata', 'attachments', 'scripts', 'comments', 'bookmarks')).toEqual(['BUTTON', 'ICON']);
  });
});

describe('a button on a page that stays', () => {
  const button = (A: Dict) => ({ Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: T('remote'), A });

  it.each<[string, (t: Tools) => Dict]>([
    ['plays a video', ({ screens, videos }) => ({ S: 'Rendition', OP: 0, AN: screens[0], R: videos[0] })],
    ['plays a video that only the button knows', ({ screens, file, rendition, listed }) => {
      const own = rendition(file('OWN', 1), 'own');
      listed('Renditions').push(T('own'));
      listed('Renditions').push(own);
      return { S: 'Rendition', OP: 0, AN: screens[0], R: own };
    }],
    ['plays a clip', ({ get, pages }) => {
      const clip = get(pages[0]).lookup(N('Annots'), PDFArray).get(1);
      const [setup] = get(clip).lookup(N('RichMediaContent'), PDFDict).lookup(N('Configurations'), PDFArray).asArray();
      return { S: 'RichMediaExecute', TA: clip, TI: get(setup).lookup(N('Instances'), PDFArray).get(0) };
    }],
    ['plays a movie', ({ get, pages }) => ({ S: 'Movie', Annotation: get(pages[0]).lookup(N('Annots'), PDFArray).get(3), T: T('MOVIETITLE_1_') })],
    ['hides anything', ({ screens }) => ({ S: 'Hide', T: screens[0] })],
  ])('stays, but no longer %s on a missing page', async (_what, action) => {
    await open(await show((t) => t.annot(3, button(action(t)))));
    const file = await only(3);
    expect(wordsOf(file, 1)).toEqual([]);
    const annot = await annotOf(file, 1, -1);
    expect([String(annot.get(N('T'))), annot.has(N('A'))]).toEqual(['(remote)', false]);
  });

  const js = (code: string, Next?: unknown) => ({ S: 'JavaScript', JS: T(code), Next });
  const play = ({ screens, videos }: Tools, k: number, Next?: unknown) => ({ S: 'Rendition', OP: 0, AN: screens[k], R: videos[k], Next });
  /** What an action does in order, with '...' where it starts again. */
  const order = (v: PDFObject | undefined, seen: PDFObject[] = []): string[] => {
    if (!(v instanceof PDFDict)) return [];
    if (seen.includes(v)) return ['...'];
    const [next, code] = [v.lookup(N('Next')), v.lookup(N('JS'))];
    const then = next instanceof PDFArray ? next.asArray().map((_, i) => next.lookup(i)) : [next];
    return [code instanceof PDFString ? code.asString() : String(v.get(N('S'))), ...then.flatMap((x) => order(x, [...seen, v]))];
  };

  it('still does the rest of what it did, in the same order', async () => {
    await open(await show((t) => {
      const one = t.add(js('one', js('two')));
      const all = t.add(play(t, 0, [one, play(t, 1, [js('three'), js('four')]), { S: 'GoTo', D: [t.pages[1], 'Fit'] }, js('five')]));
      t.annot(3, button(all));
      t.annot(3, button(all)); // two buttons can do the same
      t.annot(3, button(one)); // or start in the middle
      t.annot(3, { ...button(js('six', play(t, 1, js('seven')))), AA: { E: play(t, 0), X: play(t, 0, js('eight')) } });
    }));
    const file = await only(3);
    const does = async (at: number) => order((await annotOf(file, 1, at)).lookup(N('A')));
    expect(await does(-4)).toEqual(['one', 'two', 'three', 'four', 'five']);
    expect(await does(-3)).toEqual(['one', 'two', 'three', 'four', 'five']);
    expect(await does(-2)).toEqual(['one', 'two']);
    expect(await does(-1)).toEqual(['six', 'seven']);
    const events = (await annotOf(file, 1, -1)).lookup(N('AA'), PDFDict);
    expect(events.keys().map(String)).toEqual(['/X']);
    expect(order(events.lookup(N('X')))).toEqual(['eight']);
    expect([1, 2].map((i) => wordsOf(file, i))).toEqual([[], []]);
  });

  it('or a link stays only if there is something left to do', async () => {
    await open(await show((t) => {
      t.annot(3, { Subtype: 'Link', Contents: T('only plays'), A: play(t, 0) });
      t.annot(3, { Subtype: 'Link', Contents: T('does more'), A: play(t, 0, js('more')) });
    }));
    const annots = (await PDFDocument.load(await only(3))).getPage(0).node.Annots()!;
    const links = annots.asArray().map((_, i) => annots.lookup(i, PDFDict)).filter((d) => d.get(N('Subtype')) === N('Link'));
    expect(links.map((d) => [String(d.get(N('Contents'))), order(d.lookup(N('A')))])).toEqual([['(does more)', ['more']]]);
  });

  it('can do things in a circle', async () => {
    await open(await show((t) => {
      const circle = (...actions: Dict[]) => {
        const refs = actions.map(t.add);
        refs.forEach((ref, k) => t.get(ref).set(N('Next'), refs[(k + 1) % refs.length]));
        t.annot(3, button(refs[0]));
      };
      circle(play(t, 0), js('one'), js('two'));
      circle(js('three'), play(t, 1), js('four'));
      circle(js('five'), js('six'));
    }));
    const file = await only(3);
    const does = async (at: number) => order((await annotOf(file, 1, at)).lookup(N('A')));
    expect(await does(-3)).toEqual(['one', 'two']);
    expect(await does(-2)).toEqual(['three', 'four', '...']);
    expect(await does(-1)).toEqual(['five', 'six', '...']);
    expect([1, 2].map((i) => wordsOf(file, i))).toEqual([[], []]);
  });

  it('keeps playing what is on its own page', async () => {
    await open(await show(({ annot, screens, videos }) => annot(3, button({ S: 'Rendition', OP: 0, AN: screens[2], R: videos[2] }))));
    const action = (await annotOf(await only(3), 1, -1)).lookup(N('A'), PDFDict);
    expect(['S', 'OP', 'AN', 'R'].every((key) => action.has(N(key)))).toBe(true);
  });
});

it('a bookmark or an opening action that plays something on a missing page goes', async () => {
  await open(await show(({ cat, ctx, add, get, screens, videos }) => {
    const play = (k: number, Next?: unknown) => ({ S: 'Rendition', OP: 0, AN: screens[k], R: videos[k], Next });
    const root = add({ Type: 'Outlines' });
    const marks = [0, 2].map((k) => add({ Title: T(w('MARK', k + 1)), Parent: root, A: play(k, { S: 'JavaScript', JS: T('more') }) }));
    get(marks[0]).set(N('Next'), marks[1]);
    get(marks[1]).set(N('Prev'), marks[0]);
    get(root).set(N('First'), marks[0]);
    get(root).set(N('Last'), marks[1]);
    cat.set(N('Outlines'), root);
    cat.set(N('OpenAction'), ctx.obj(play(0)));
  }));
  const file = await only(3);
  expect([wordsOf(file, 1), wordsOf(file, 3).includes('MARK')]).toEqual([[], true]);
  expect((await PDFDocument.load(file)).catalog.has(N('OpenAction'))).toBe(false);
  expect((await PDFDocument.load(await only(1, 3))).catalog.has(N('OpenAction'))).toBe(true);
});
