import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import {
  boundsToCrop,
  clampCrop,
  contentBounds,
  cropFromMargins,
  diagonalAngle,
  displayToViewed,
  frameCss,
  isFullPage,
  makeFrame,
  marginsFromCrop,
  placeOnGrid,
  rotatedExtent,
  toUnit,
  fromUnit,
  viewedToDisplay,
} from '../src/features/pagetools/geometry';
import { formatBates, numberAt, previewApplies, selectPages, substituteTokens } from '../src/features/pagetools/tokens';
import {
  KEY_BATES,
  KEY_HEADERFOOTER,
  KEY_WATERMARK,
  batesItems,
  headerFooterItems,
  layoutSlots,
  layoutWatermark,
  measureText,
  normWatermark,
  pageFrame,
  watermarkItems,
  type DecorInput,
} from '../src/features/pagetools/model';
import { applyCrop, drawItems, placement } from '../src/features/pagetools/pdfdraw';
import { flattenOptions } from '../src/features/pagetools/flatten';

const info = { date: 'Dec 14, 2026', file: 'contract', title: 'Master agreement', author: 'Ada' };
const letter = { w: 612, h: 792, rotate: 0 as const, data: undefined as any };
const input = (extras: Record<string, any>, index: number, total: number, page: any = letter): DecorInput => ({ page, index, total, extras, info });
const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

// ------------------------------------------------------------------ tokens

describe('token substitution', () => {
  const v = { page: 3, pages: 10, ...info };
  it('replaces every token', () => {
    expect(substituteTokens('Page {page} of {pages}', v)).toBe('Page 3 of 10');
    expect(substituteTokens('{file} · {title} · {author} · {date}', v)).toBe('contract · Master agreement · Ada · Dec 14, 2026');
  });
  it('is case-insensitive and leaves unknown tokens alone', () => {
    expect(substituteTokens('{PAGE}/{Pages} {foo} {page', v)).toBe('3/10 {foo} {page');
  });
  it('does not re-expand substituted values', () => {
    expect(substituteTokens('{title}', { ...v, title: '{page}' })).toBe('{page}');
  });
});

describe('Bates formatting', () => {
  it('zero pads to the digit count with prefix and suffix', () => {
    expect(formatBates(42, { prefix: 'ABC', suffix: '', digits: 6 })).toBe('ABC000042');
    expect(formatBates(7, { prefix: 'X-', suffix: '-CONF', digits: 3 })).toBe('X-007-CONF');
  });
  it('never truncates numbers longer than the digit count', () => {
    expect(formatBates(123456, { prefix: '', suffix: '', digits: 3 })).toBe('123456');
  });
  it('clamps silly digit counts', () => {
    expect(formatBates(1, { prefix: '', suffix: '', digits: 0 })).toBe('1');
  });
});

describe('page selection and numbering', () => {
  it('selects all, odd, even and ranges', () => {
    expect(selectPages({ which: 'all', range: '' }, 4)).toEqual([0, 1, 2, 3]);
    expect(selectPages({ which: 'odd', range: '' }, 5)).toEqual([0, 2, 4]);
    expect(selectPages({ which: 'even', range: '' }, 5)).toEqual([1, 3]);
    expect(selectPages({ which: 'range', range: '2-3, 5' }, 5)).toEqual([1, 2, 4]);
    expect(selectPages({ which: 'range', range: '9' }, 5)).toBeNull();
    expect(previewApplies({ which: 'range', range: '9' }, 5, 0)).toBe(true);
    expect(previewApplies({ which: 'even', range: '' }, 5, 0)).toBe(false);
  });
  it('never expands an empty or incomplete explicit page range to every page', () => {
    expect(selectPages({ which: 'range', range: '  ' }, 5)).toBeNull();
    expect(selectPages({ which: 'range', range: '-' }, 5)).toBeNull();
  });
  it('preserves spaced ranges when a later selected page has been deleted', () => {
    const pages = { which: 'range', range: '2 - 3, 8' };
    const extras = { [KEY_BATES]: { pages, prefix: 'B', digits: 2 } };
    expect(batesItems(input(extras, 0, 5))).toEqual([]);
    expect(batesItems(input(extras, 2, 5))[0]).toMatchObject({ text: 'B02' });
    expect(batesItems(input(extras, 3, 5))).toEqual([]);
  });
  it('numbers from the start value on the first selected page', () => {
    const sel = [1, 2, 3, 4];
    expect(numberAt(sel, 0, 1)).toBeNull();
    expect(numberAt(sel, 1, 1)).toEqual({ n: 1, last: 4 });
    expect(numberAt(sel, 4, 10)).toEqual({ n: 13, last: 13 });
  });
  it('header/footer {page} and {pages} follow the selection', () => {
    const hf = { slots: { fc: 'Page {page} of {pages}' }, start: 1, pages: { which: 'range', range: '2-' } };
    expect(headerFooterItems(input({ [KEY_HEADERFOOTER]: hf }, 0, 5))).toEqual([]);
    const items = headerFooterItems(input({ [KEY_HEADERFOOTER]: hf }, 2, 5));
    expect(items).toHaveLength(1);
    expect((items[0] as any).text).toBe('Page 2 of 4');
  });
  it('Bates numbers follow the output order', () => {
    const b = { prefix: 'ACME', digits: 4, start: 100, slot: 'fr' };
    const texts = [0, 1, 2].map((i) => (batesItems(input({ [KEY_BATES]: b }, i, 3))[0] as any).text);
    expect(texts).toEqual(['ACME0100', 'ACME0101', 'ACME0102']);
  });
  it('keeps surviving positions when the output is shorter than the original range', () => {
    const pages = { which: 'range' as const, range: '1,3-5,8' };
    expect(selectPages(pages, 2)).toBeNull(); // still rejected as new input
    const extras = { [KEY_BATES]: { pages, prefix: 'A', digits: 2 } };
    expect(batesItems(input(extras, 0, 2))[0]).toMatchObject({ text: 'A01' });
    expect(batesItems(input(extras, 1, 2))).toEqual([]);
    expect(batesItems(input(extras, 2, 3))[0]).toMatchObject({ text: 'A02' });
  });
});

// ------------------------------------------------------------------ layout

describe('layout', () => {
  it('measures with the PDF standard font metrics', () => {
    const m = measureText('Hello', 'helvetica', false, 12);
    expect(m.encodable).toBe(true);
    close(m.w, 27.336, 1e-3); // (722+556+222+222+556)/1000*12
  });
  it('anchors header/footer slots to the margins', () => {
    const f = makeFrame({ x: 0, y: 0, w: 612, h: 792 }, 0);
    const st = { family: 'helvetica' as const, size: 10, color: '#000000', bold: false };
    const items = layoutSlots({ hl: 'Left', hr: 'Right', fc: 'Mid' }, st, { top: 36, bottom: 36, left: 36, right: 36 }, f);
    const [l, r, c] = items;
    close(l.cx - l.w / 2, 36);
    close(l.cy - l.h / 2, 36);
    close(r.cx + r.w / 2, 612 - 36);
    expect(r.align).toBe('right');
    close(c.cx, 306);
    close(c.cy + c.h / 2, 792 - 36);
  });
  it('places a diagonal watermark at the centre and keeps edge positions inside the page', () => {
    const f = pageFrame(letter);
    const s = normWatermark({ text: 'DRAFT', size: 60, pos: 'mc' });
    const [it] = layoutWatermark(s, f);
    close(it.angle, diagonalAngle(612, 792));
    close(it.cx, 306);
    close(it.cy, 396);
    const [tl] = layoutWatermark({ ...s, pos: 'tl', diagonal: false, rotation: 30 }, f);
    const ext = rotatedExtent(tl.w, tl.h, 30);
    close(tl.cx - ext.w / 2, 0);
    close(tl.cy - ext.h / 2, 0);
    const p = placeOnGrid('br', 100, 50, 10, 10, 5, 2);
    expect(p).toEqual({ cx: 90, cy: 43 });
  });
  it('lays decorations out inside the crop box', () => {
    const page = { ...letter, data: { crop: { x: 50, y: 60, w: 400, h: 500 } } };
    const f = pageFrame(page);
    expect([f.W, f.H]).toEqual([400, 500]);
    const items = watermarkItems(input({ [KEY_WATERMARK]: { text: 'X', pos: 'tl', diagonal: false, rotation: 0 } }, 0, 1, page), f);
    const d = viewedToDisplay(f, items[0].cx - items[0].w / 2, items[0].cy - items[0].h / 2);
    expect(d).toEqual({ x: 50, y: 60 });
  });
  it('skips pages outside the watermark selection', () => {
    const wm = { text: 'X', pages: { which: 'even', range: '' } };
    expect(watermarkItems(input({ [KEY_WATERMARK]: wm }, 0, 3))).toEqual([]);
    expect(watermarkItems(input({ [KEY_WATERMARK]: wm }, 1, 3))).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ crop math

describe('margin to crop math', () => {
  it('crops an unrotated page', () => {
    expect(cropFromMargins(612, 792, 0, { top: 72, right: 36, bottom: 72, left: 36 })).toEqual({ x: 36, y: 72, w: 540, h: 648 });
  });
  it('interprets margins as the page is viewed when it is rotated', () => {
    // Rotated 90° clockwise: the viewed top is the display left; the viewed right is the display top.
    expect(cropFromMargins(612, 792, 90, { top: 10, left: 20, right: 30, bottom: 40 })).toEqual({ x: 10, y: 30, w: 562, h: 742 });
  });
  it('round-trips margins for every rotation', () => {
    const m = { top: 11, right: 22, bottom: 33, left: 44 };
    for (const rot of [0, 90, 180, 270]) {
      const c = cropFromMargins(600, 800, rot, m)!;
      expect(marginsFromCrop(600, 800, rot, c)).toEqual(m);
    }
  });
  it('rejects margins that leave nothing', () => {
    expect(cropFromMargins(612, 792, 0, { top: 400, right: 0, bottom: 400, left: 0 })).toBeNull();
    expect(cropFromMargins(612, 792, 0, { top: -1, right: 0, bottom: 0, left: 0 })).toBeNull();
  });
  it('clamps drag rectangles and detects full-page crops', () => {
    expect(clampCrop({ x: -10, y: 700, w: 100, h: 200 }, 612, 792)).toEqual({ x: 0, y: 700, w: 90, h: 92 });
    expect(clampCrop({ x: 10, y: 10, w: 5, h: 100 }, 612, 792)).toBeNull();
    expect(isFullPage({ x: 0, y: 0, w: 612, h: 792 }, 612, 792)).toBe(true);
  });
  it('finds content bounds in rendered pixels', () => {
    const w = 20, h = 10;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    const ink = (x: number, y: number) => data.set([0, 0, 0, 255], (y * w + x) * 4);
    ink(3, 2);
    ink(15, 7);
    expect(contentBounds(data, w, h)).toEqual({ x: 3, y: 2, w: 13, h: 6 });
    expect(contentBounds(new Uint8ClampedArray(w * h * 4).fill(255), w, h)).toBeNull();
    // 2 px per point, 1 pt padding.
    expect(boundsToCrop({ x: 40, y: 40, w: 100, h: 60 }, 2, 300, 300, 1)).toEqual({ x: 19, y: 19, w: 52, h: 32 });
  });
  it('converts units', () => {
    expect(toUnit(36, 'in')).toBe(0.5);
    expect(toUnit(72, 'mm')).toBe(25.4);
    close(fromUnit(10, 'mm'), 28.3464566929, 1e-6);
  });
});

// ------------------------------------------------------------------ rotation

/** pdf.js display -> PDF mapping at scale 1 for an origin-based page with /Rotate 90. */
const rot90ToPdf = (x: number, y: number) => ({ x: y, y: x });
const unrotToPdf = (h: number) => (x: number, y: number) => ({ x, y: h - y });

describe('rotation handling', () => {
  it('maps the viewed frame to display coordinates and back', () => {
    for (const rot of [0, 90, 180, 270]) {
      const f = makeFrame({ x: 10, y: 20, w: 300, h: 400 }, rot);
      for (const [u, v] of [[0, 0], [5, 7], [f.W, f.H]]) {
        const d = viewedToDisplay(f, u, v);
        const back = displayToViewed(f, d.x, d.y);
        close(back.u, u);
        close(back.v, v);
      }
    }
    const f = makeFrame({ x: 0, y: 0, w: 300, h: 400 }, 90);
    expect([f.W, f.H]).toEqual([400, 300]);
    expect(viewedToDisplay(f, 0, 0)).toEqual({ x: 0, y: 400 }); // viewed top-left = display bottom-left
    expect(frameCss(f, 2).transform).toBe('matrix(0, -1, 1, 0, 0, 800)');
  });
  it('keeps text upright on a source page with /Rotate 90', () => {
    const f = makeFrame({ x: 0, y: 0, w: 792, h: 612 }, 0); // display size of a 612×792 page rotated 90
    const p = placement(rot90ToPdf, f, { cx: 100, cy: 50, angle: 0 });
    close(p.angle, 90); // drawn at 90° in PDF space, the /Rotate turns it back upright
    const q = placement(rot90ToPdf, f, { cx: 100, cy: 50, angle: 45 });
    close(q.angle, 135); // 45° as viewed = 90° (page rotation) + 45° in PDF space
  });
  it('keeps text upright on pages the user rotated', () => {
    const f = makeFrame({ x: 0, y: 0, w: 612, h: 792 }, 90);
    close(placement(unrotToPdf(792), f, { cx: 10, cy: 10, angle: 0 }).angle, 90);
    const g = makeFrame({ x: 0, y: 0, w: 612, h: 792 }, 180);
    close(Math.abs(placement(unrotToPdf(792), g, { cx: 10, cy: 10, angle: 0 }).angle), 180);
  });
  it('writes rotated decorations and a crop box into a real PDF', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.setRotation(degrees(90));
    const fonts = new Map<string, any>();
    const ctx: any = {
      pdfPage: page,
      w: 792,
      h: 612,
      toPdf: rot90ToPdf,
      rectToPdf(x: number, y: number, w: number, h: number) {
        const a = rot90ToPdf(x, y), b = rot90ToPdf(x + w, y + h);
        return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
      },
      color: () => rgb(0, 0, 0),
      async font(family = 'helvetica', bold = false) {
        const name = bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
        if (!fonts.has(name)) fonts.set(name, await doc.embedFont(name));
        void family;
        return fonts.get(name);
      },
    };
    const pageModel = { w: 792, h: 612, rotate: 0 as const, data: { crop: { x: 100, y: 50, w: 200, h: 100 } } };
    const f = pageFrame(pageModel);
    const items = [
      ...headerFooterItems(input({ [KEY_HEADERFOOTER]: { slots: { hc: '{title}', fr: '{page}' } } }, 0, 1, pageModel), f),
      ...watermarkItems(input({ [KEY_WATERMARK]: { text: 'DRAFT' } }, 0, 1, pageModel), f),
    ];
    expect(items).toHaveLength(3);
    await drawItems(ctx, f, items);
    const box = applyCrop(ctx, pageModel.data.crop);
    expect(box).toEqual([50, 100, 150, 300]);
    const bytes = await doc.save();
    const back = (await PDFDocument.load(bytes)).getPage(0);
    expect(back.getCropBox()).toEqual({ x: 50, y: 100, width: 100, height: 200 });
    expect(back.getTrimBox()).toEqual({ x: 50, y: 100, width: 100, height: 200 });
    expect(back.getRotation().angle).toBe(90);
  });
});

describe('flatten', () => {
  it('maps choices to export options', () => {
    expect(flattenOptions({ comments: true, forms: false })).toEqual({ purpose: 'export', flattenAnnotations: true, flattenForms: false });
  });
});

describe('preview rendering', () => {
  it('renders text as text (never markup) inside a counter-rotated frame', async () => {
    const { renderItems, renderCrop } = await import('../src/features/pagetools/render');
    const host = document.createElement('div');
    const f = makeFrame({ x: 0, y: 0, w: 612, h: 792 }, 270);
    const items = layoutSlots({ hc: '<img src=x onerror=alert(1)>' }, { family: 'times', size: 12, color: '#123456', bold: true }, { top: 36, bottom: 36, left: 36, right: 36 }, f);
    renderItems(host, f, 2, items, () => undefined);
    const frame = host.firstElementChild as HTMLElement;
    expect(frame.style.transform).toBe('matrix(0, 1, -1, 0, 1224, 0)');
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toBe('<img src=x onerror=alert(1)>');
    renderCrop(host, 2, { x: 10, y: 20, w: 30, h: 40 });
    const c = host.firstElementChild as HTMLElement;
    expect([c.style.left, c.style.top, c.style.width, c.style.height]).toEqual(['20px', '40px', '60px', '80px']);
    renderCrop(host, 2, null);
    expect(host.childElementCount).toBe(0);
  });
});
