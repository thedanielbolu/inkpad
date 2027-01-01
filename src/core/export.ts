/**
 * Export engine: turns the working document (sources + pages + objects) into PDF bytes with pdf-lib.
 *
 * Strategy
 *  - The primary source is loaded and modified in place, so its forms, bookmarks, metadata and
 *    links survive. Pages from other sources are copied in, with links that work (copypages.ts). Pages
 *    are re-ordered, rotated, duplicated and removed to match the working document. Nothing of removed
 *    pages stays (leftovers.ts).
 *  - Encrypted sources that no `prepareSource` hook could decrypt, pages a hook marks as 'raster'
 *    (e.g. redaction), and `rasterAll` exports are rendered by pdf.js and embedded as images.
 *  - Each object's ObjectType.export() draws it; then `decoratePage`, `finalizeDoc` and
 *    `postProcess` hooks run. The result is re-opened with pdf.js as a self-check; if pages lost
 *    content the export is retried with every page rasterised.
 *  - None of this happens when an `asIs` hook hands out finished bytes (a signed file without edits).
 */
import {
  LineCapStyle,
  PDFDocument,
  PDFFont,
  PDFImage,
  PDFName,
  PDFObject,
  PDFPage,
  PDFRef,
  StandardFonts,
  degrees,
  rgb,
  type Degrees,
  type RGB,
} from 'pdf-lib';
import type { App } from './app';
import { copyPages } from './copypages';
import { renumber } from './garbage';
import { removeLeftovers } from './leftovers';
import { detachPages } from './pagetree';
import { countOperators, loadPdf, pdfjs, renderPageCanvas } from './pdf';
import type { Page, Source } from './types';
import { dataUrlToBytes, hexToRgb01 } from './util';

export interface ExportOptions {
  purpose: 'save' | 'extract' | 'export' | 'print' | 'preview';
  /** Only these pages, in this order (default: all pages). */
  pageIds?: string[];
  /** Draw comments into the page content instead of keeping them as editable PDF annotations. */
  flattenAnnotations?: boolean;
  /** Rasterise every page. */
  rasterAll?: boolean;
  /** Pixels per point for rasterised pages (default 2.5 ≈ 180 dpi). */
  rasterScale?: number;
  /** Skip postProcess hooks (encryption, signatures, compression). */
  skipPostProcess?: boolean;
  /** Skip the self-check. */
  skipVerify?: boolean;
  /**
   * Set by a hook that takes annotations out on purpose: true for their subtypes ('Highlight', 'Stamp'...). Then the
   * self-check doesn't miss them, and pages saved as images don't show them.
   */
  removedAnnotations?: (subtype: string) => boolean;
  /** Set by a hook that takes something out of the document: delete what nothing needs any more. */
  cleanUp?: boolean;
  onProgress?: (fraction: number, text?: string) => void;
  /** Free-form options for features. */
  [key: string]: any;
}

export interface ExportResult {
  bytes: Uint8Array;
  warnings: string[];
  /** True if pages had to be rasterised as a fallback. */
  rasterized: boolean;
}

const written = new WeakMap<PDFDocument, Set<PDFObject>>();

/**
 * The annotations that a document got while it was being exported, for the objects on its pages (`ctx.addAnnotation`). All
 * others come from the opened files, whatever their names say.
 */
export const ownAnnotations = (pdf: PDFDocument): ReadonlySet<PDFObject> => written.get(pdf) ?? new Set();

export type FontFamily = 'helvetica' | 'times' | 'courier';

/** CSS font stacks matching the PDF standard fonts. Use these when rendering text objects in the DOM. */
export const FONT_CSS: Record<FontFamily, string> = {
  helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  times: '"Times New Roman", Times, "Liberation Serif", serif',
  courier: '"Courier New", Courier, "Liberation Mono", monospace',
};

export interface TextDrawOptions {
  /** Top-left of the text box in display coordinates. */
  x: number;
  y: number;
  size: number;
  family?: FontFamily;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  opacity?: number;
  /** Line height multiplier (CSS line-height). Default 1.2. */
  lineHeight?: number;
  align?: 'left' | 'center' | 'right';
  /** Box width (needed for center/right alignment). */
  width?: number;
  /** Inner padding in points (same as the DOM box). Default 0. */
  padding?: number;
}

export interface ShapeStyle {
  fill?: string | null;
  stroke?: string | null;
  strokeWidth?: number;
  /** Applies to both fill and stroke unless overridden. */
  opacity?: number;
  fillOpacity?: number;
  strokeOpacity?: number;
  dash?: number[];
  lineCap?: 'butt' | 'round' | 'square';
}

export interface ExportCtx {
  app: App;
  opts: ExportOptions;
  out: PDFDocument;
  pdfPage: PDFPage;
  page: Page;
  /** 0-based position in the output. */
  index: number;
  total: number;
  mode: 'vector' | 'raster';
  /** Display size at scale 1. */
  w: number;
  h: number;
  /** Rotation to pass to pdf-lib draw calls so content appears upright. */
  rotate: Degrees;
  /** True when comments should be flattened into content. */
  flatten: boolean;
  /** Display point -> PDF user-space point. */
  toPdf(x: number, y: number): { x: number; y: number };
  /** Display rect -> PDF rect [llx, lly, urx, ury] (bounding box, rotation aware). */
  rectToPdf(x: number, y: number, w: number, h: number): [number, number, number, number];
  /** Display points -> flat [x1,y1,x2,y2,...] in PDF space (for QuadPoints, InkList, Vertices). */
  pointsToPdf(points: number[][]): number[];
  font(family?: FontFamily, bold?: boolean, italic?: boolean): Promise<PDFFont>;
  /** Embed an image by asset id, data: URL or bytes (PNG/JPEG; others converted to PNG). Cached. */
  image(src: string | Uint8Array, mime?: string): Promise<PDFImage>;
  color(hex: string | undefined): RGB;
  drawText(text: string, o: TextDrawOptions): Promise<void>;
  drawRect(x: number, y: number, w: number, h: number, s: ShapeStyle): void;
  drawEllipse(x: number, y: number, w: number, h: number, s: ShapeStyle): void;
  /** SVG path data in display coordinates. */
  drawPath(d: string, s: ShapeStyle): void;
  drawPolyline(points: number[][], s: ShapeStyle & { closed?: boolean }): void;
  drawImage(img: PDFImage, x: number, y: number, w: number, h: number, o?: { opacity?: number }): void;
  /**
   * Add a PDF annotation dictionary to this page. Plain JS values are converted with
   * `out.context.obj` (use PDFString/PDFHexString/PDFName from pdf-lib for strings and names).
   * /Type /Annot and /P are filled in. Returns the annotation's ref.
   */
  addAnnotation(dict: Record<string, any>): PDFRef;
}

const STD: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

const baselineCache = new Map<string, number>();
/** Distance from the top of a CSS line box to the baseline, as a fraction of font size. */
export function baselineRatio(family: FontFamily, lineHeight: number, bold = false, italic = false): number {
  const key = `${family}|${lineHeight}|${bold}|${italic}`;
  const hit = baselineCache.get(key);
  if (hit !== undefined) return hit;
  let r = (lineHeight - 1.117) / 2 + 0.905;
  try {
    const size = 100;
    const box = document.createElement('div');
    box.style.cssText = `position:absolute;left:-9999px;top:0;font:${italic ? 'italic ' : ''}${bold ? '700 ' : ''}${size}px/${lineHeight} ${FONT_CSS[family]};white-space:pre;`;
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:1px;height:0;vertical-align:baseline';
    box.append('Hg', probe);
    document.body.append(box);
    const top = box.getBoundingClientRect().top;
    const base = probe.getBoundingClientRect().top;
    box.remove();
    if (base > top) r = (base - top) / size;
  } catch {
    /* no DOM (tests) */
  }
  baselineCache.set(key, r);
  return r;
}

/** FNV-1a hash of a string or byte array, used to cache embedded images. */
function hashKey(v: string | Uint8Array): string {
  let h = 0x811c9dc5;
  const n = v.length;
  for (let i = 0; i < n; i++) {
    h ^= typeof v === 'string' ? v.charCodeAt(i) : v[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${typeof v === 'string' ? 's' : 'b'}${n}:${(h >>> 0).toString(36)}`;
}

/** Cubic-bezier SVG path for an ellipse inscribed in a rect. */
export function ellipsePath(x: number, y: number, w: number, h: number) {
  const k = 0.5522847498;
  const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
  const ox = rx * k, oy = ry * k;
  return `M ${cx - rx} ${cy} C ${cx - rx} ${cy - oy} ${cx - ox} ${cy - ry} ${cx} ${cy - ry} C ${cx + ox} ${cy - ry} ${cx + rx} ${cy - oy} ${cx + rx} ${cy} C ${cx + rx} ${cy + oy} ${cx + ox} ${cy + ry} ${cx} ${cy + ry} C ${cx - ox} ${cy + ry} ${cx - rx} ${cy + oy} ${cx - rx} ${cy} Z`;
}

/** SVG path for a polyline. */
export function polylinePath(points: number[][], closed = false) {
  if (!points.length) return '';
  return points.map((p, i) => `${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ') + (closed ? ' Z' : '');
}

function capStyle(c?: string) {
  return c === 'round' ? LineCapStyle.Round : c === 'square' ? LineCapStyle.Projecting : c === 'butt' ? LineCapStyle.Butt : undefined;
}

/** Render one line of text to a PNG (fallback for characters the standard fonts cannot encode). */
function textToPng(text: string, size: number, family: FontFamily, bold: boolean, italic: boolean, color: string, lineHeight: number) {
  const k = 4;
  const c = document.createElement('canvas');
  const x = c.getContext('2d')!;
  const font = `${italic ? 'italic ' : ''}${bold ? '700 ' : ''}${size * k}px ${FONT_CSS[family]}`;
  x.font = font;
  const w = Math.ceil(x.measureText(text).width) + 2 * k;
  const h = Math.ceil(size * lineHeight * k);
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  x.font = font;
  x.fillStyle = color;
  x.textBaseline = 'alphabetic';
  x.fillText(text, k, baselineRatio(family, lineHeight, bold, italic) * size * k);
  return { url: c.toDataURL('image/png'), w: c.width / k, h: c.height / k };
}

async function toPngBytes(url: string): Promise<Uint8Array> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return dataUrlToBytes(c.toDataURL('image/png'));
}

interface Entry {
  page: Page;
  mode: 'vector' | 'raster';
  pdfPage?: PDFPage;
  /** Rotation of the source page (its own /Rotate). */
  srcRot: number;
}

/** Build the output PDF. */
export async function exportPdf(app: App, opts: ExportOptions): Promise<ExportResult> {
  for (const hk of app.registry.sortedHooks()) {
    const bytes = hk.asIs?.(opts, app);
    if (bytes) return { bytes, warnings: [], rasterized: false };
  }
  const warnings: string[] = [];
  try {
    const raster = new Set<string>();
    const bytes = await build(app, opts, warnings, raster);
    if (!opts.skipVerify && !opts.rasterAll) {
      const ok = await verify(app, opts, bytes, raster);
      if (!ok) {
        warnings.push('Some pages could not be saved as editable PDF content, so they were saved as images.');
        const again = await build(app, { ...opts, rasterAll: true }, warnings);
        return { bytes: await post(app, opts, again), warnings, rasterized: true };
      }
    }
    return { bytes: await post(app, opts, bytes), warnings, rasterized: !!opts.rasterAll };
  } catch (err) {
    if (opts.rasterAll) throw err;
    console.error('[inkpad] export failed, retrying with rasterised pages', err);
    warnings.push('This PDF has an unusual structure, so its pages were saved as images.');
    const bytes = await build(app, { ...opts, rasterAll: true }, warnings);
    return { bytes: await post(app, opts, bytes), warnings, rasterized: true };
  }
}

async function post(app: App, opts: ExportOptions, bytes: Uint8Array) {
  if (opts.skipPostProcess) return bytes;
  let out = bytes;
  for (const hk of app.registry.sortedHooks()) {
    if (hk.postProcess) out = await hk.postProcess(out, opts, app);
  }
  return out;
}

async function build(app: App, opts: ExportOptions, warnings: string[], rasterIds: Set<string> = new Set()): Promise<Uint8Array> {
  const store = app.store;
  const hooks = app.registry.sortedHooks();
  const progress = opts.onProgress || (() => {});
  for (const hk of hooks) await hk.beforeExport?.(opts, app);

  const pages = (opts.pageIds ? opts.pageIds.map((id) => store.page(id)).filter(Boolean) : store.state.pages) as Page[];
  if (!pages.length) throw new Error('Nothing to export');

  // 1. Prepare and load every source used (vector pages only).
  const used = new Map<string, Source>();
  for (const p of pages) used.set(p.src, store.source(p.src));
  const loaded = new Map<string, PDFDocument | null>();
  if (!opts.rasterAll) {
    for (const src of used.values()) {
      let bytes: Uint8Array = src.bytes;
      for (const hk of hooks) {
        if (!hk.prepareSource) continue;
        const r = await hk.prepareSource(src, bytes, opts, app);
        if (r) bytes = r;
      }
      try {
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false } as any);
        if (doc.isEncrypted) {
          loaded.set(src.id, null);
          warnings.push(`“${src.name}” is password-protected, so its pages were saved as images. Remove the protection (Protect › Remove password) to keep them editable.`);
        } else {
          detachPages(doc); // the page tree is built anew below
          loaded.set(src.id, doc);
        }
      } catch (err) {
        console.warn('[inkpad] pdf-lib could not load', src.name, err);
        loaded.set(src.id, null);
        warnings.push(`“${src.name}” could not be re-written, so its pages were saved as images.`);
      }
    }
  }

  // 2. Choose the output document: the primary source if it is usable and used.
  const primaryId = store.primarySourceId;
  const primaryDoc = primaryId && used.has(primaryId) ? loaded.get(primaryId) ?? null : null;
  const out = primaryDoc || (await PDFDocument.create());
  written.set(out, new Set());
  const originals = primaryDoc ? primaryDoc.getPages() : [];

  // 3. Decide mode per page and obtain pdf-lib pages.
  const entries: Entry[] = [];
  const usedOriginal = new Set<number>();
  const copyQueue = new Map<string, Entry[]>();
  for (const page of pages) {
    let mode: 'vector' | 'raster' = opts.rasterAll || !loaded.get(page.src) ? 'raster' : 'vector';
    for (const hk of hooks) {
      const m = hk.pageMode?.(page, opts, app);
      if (m === 'raster') mode = 'raster';
    }
    const entry: Entry = { page, mode, srcRot: 0 };
    entries.push(entry);
    if (mode === 'raster') {
      rasterIds.add(page.id);
      entry.pdfPage = PDFPage.create(out); // it gets its image later, but links can already lead to it
      entry.pdfPage.setSize(page.w, page.h);
    } else if (page.src === primaryId && primaryDoc && !usedOriginal.has(page.index)) {
      usedOriginal.add(page.index);
      entry.pdfPage = originals[page.index];
    } else {
      const list = copyQueue.get(page.src) || [];
      list.push(entry);
      copyQueue.set(page.src, list);
    }
  }
  for (const [srcId, list] of copyQueue) {
    const images = new Map<number, PDFRef>();
    for (const e of entries) if (e.page.src === srcId && e.mode === 'raster' && !images.has(e.page.index)) images.set(e.page.index, e.pdfPage!.ref);
    const copies = copyPages(out, loaded.get(srcId)!, list.map((e) => e.page.index), srcId === primaryId ? usedOriginal : undefined, images);
    list.forEach((e, i) => (e.pdfPage = copies[i]));
  }
  for (const e of entries) if (e.pdfPage) e.srcRot = e.pdfPage.getRotation().angle;
  // Are there pages that won't be in the file themselves? They were deleted, not asked for, or are replaced by images.
  const leftOut = [...loaded].some(([id, doc]) => {
    const kept = new Set(entries.filter((e) => e.page.src === id && e.mode === 'vector' && e.pdfPage).map((e) => e.page.index));
    return !!doc && kept.size < doc.getPageCount();
  });

  // 4. Rebuild the page tree in the new order.
  for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  const fontCache = new Map<string, PDFFont>();
  const imageCache = new Map<string, PDFImage>();
  const total = entries.length;
  const rasterScale = opts.rasterScale ?? 2.5;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const src = store.source(e.page.src);
    progress(i / total, `Page ${i + 1} of ${total}`);
    if (e.mode === 'vector' && e.pdfPage) {
      out.addPage(e.pdfPage);
      e.pdfPage.setRotation(degrees((((e.srcRot + e.page.rotate) % 360) + 360) % 360));
    } else {
      const canvas = await renderPageCanvas(src, e.page.index, rasterScale, { annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE, leaveOut: opts.removedAnnotations });
      const ctx2d = canvas.getContext('2d')!;
      for (const hk of hooks) await hk.rasterPaint?.(e.page, ctx2d, rasterScale, opts, app);
      const blob: Blob = await new Promise((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9));
      const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
      canvas.width = canvas.height = 0;
      const pg = out.addPage(e.pdfPage ?? [e.page.w, e.page.h]);
      pg.drawImage(img, { x: 0, y: 0, width: e.page.w, height: e.page.h });
      pg.setRotation(degrees(e.page.rotate));
      e.pdfPage = pg;
    }
    const ctx = await makeCtx(app, opts, out, e, i, total, src, fontCache, imageCache);
    for (const o of e.page.objs) {
      const type = app.registry.objectTypes.get(o.type);
      if (!type) {
        warnings.push(`Unknown object type “${o.type}” was skipped.`);
        continue;
      }
      try {
        await type.export(o as any, ctx);
      } catch (err) {
        console.error('[inkpad] export of object failed', o, err);
        warnings.push(`A ${type.label.toLowerCase()} on page ${i + 1} could not be saved.`);
      }
    }
    for (const hk of hooks) await hk.decoratePage?.(ctx);
  }

  // 5. Clean up form fields whose pages were removed, then document-level hooks.
  if (primaryDoc) pruneOrphanFields(out);
  const meta = store.state.meta;
  if (meta.title !== undefined) out.setTitle(meta.title);
  if (meta.author !== undefined) out.setAuthor(meta.author);
  if (meta.subject !== undefined) out.setSubject(meta.subject);
  if (meta.keywords !== undefined) out.setKeywords(meta.keywords.split(/[,;]\s*/).filter(Boolean));
  out.setProducer('InkPad');
  out.setModificationDate(new Date());
  for (const hk of hooks) await hk.finalizeDoc?.(out, opts, app);

  // 6. Leave nothing behind of pages that aren't in the file. After this, the document can only be saved.
  const cleanUp = leftOut || !!opts.cleanUp;
  if (cleanUp) {
    await out.flush(); // until then, new fonts and images are not among the objects
    const now = entries.map((e) => (primaryDoc && e.page.src === primaryId ? e.page.index : undefined));
    removeLeftovers(out, originals.map((p) => p.ref), now, leftOut);
    renumber(out);
  }
  progress(1, 'Writing file');
  // The forms feature has drawn the fields by now. pdf-lib would try those again that it can't draw, and fail.
  return out.save({ useObjectStreams: true, updateFieldAppearances: false });
}

async function makeCtx(
  app: App,
  opts: ExportOptions,
  out: PDFDocument,
  e: Entry,
  index: number,
  total: number,
  src: Source,
  fontCache: Map<string, PDFFont>,
  imageCache: Map<string, PDFImage>,
): Promise<ExportCtx> {
  const page = e.page;
  const pdfPage = e.pdfPage!;
  let toPdf: (x: number, y: number) => { x: number; y: number };
  let rotate: Degrees;
  if (e.mode === 'vector') {
    const pv = await (await src.pdf.getPage(page.index + 1)).getViewport({ scale: 1 });
    toPdf = (x, y) => {
      const [px, py] = pv.convertToPdfPoint(x, y);
      return { x: px, y: py };
    };
    rotate = degrees(e.srcRot);
  } else {
    toPdf = (x, y) => ({ x, y: page.h - y });
    rotate = degrees(0);
  }
  const rotAngle = rotate.angle;
  const color = (hex: string | undefined) => {
    const [r, g, b] = hexToRgb01(hex);
    return rgb(r, g, b);
  };
  const font = async (family: FontFamily = 'helvetica', bold = false, italic = false) => {
    const name = STD[family][(bold ? 1 : 0) + (italic ? 2 : 0)];
    let f = fontCache.get(name);
    if (!f) fontCache.set(name, (f = await out.embedFont(name)));
    return f;
  };
  const image = async (s: string | Uint8Array, mime?: string) => {
    const key = hashKey(s);
    const hit = imageCache.get(key);
    if (hit) return hit;
    let bytes: Uint8Array;
    let type = mime;
    if (typeof s === 'string') {
      const url = s.startsWith('data:') ? s : app.store.asset(s)?.url;
      if (!url) throw new Error('Missing image asset');
      type = url.slice(5, url.indexOf(';'));
      bytes = dataUrlToBytes(url);
      if (type !== 'image/png' && type !== 'image/jpeg') {
        bytes = await toPngBytes(url);
        type = 'image/png';
      }
    } else bytes = s;
    const img = type === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8) ? await out.embedJpg(bytes) : await out.embedPng(bytes);
    imageCache.set(key, img);
    return img;
  };
  const origin = toPdf(0, 0);
  const pathOpts = (s: ShapeStyle) => {
    const o: any = { x: origin.x, y: origin.y, rotate };
    if (s.fill) {
      o.color = color(s.fill);
      o.opacity = s.fillOpacity ?? s.opacity ?? 1;
    }
    if (s.stroke && (s.strokeWidth ?? 1) > 0) {
      o.borderColor = color(s.stroke);
      o.borderWidth = s.strokeWidth ?? 1;
      o.borderOpacity = s.strokeOpacity ?? s.opacity ?? 1;
      if (s.dash?.length) o.borderDashArray = s.dash;
      const cap = capStyle(s.lineCap);
      if (cap !== undefined) o.borderLineCap = cap;
    } else o.borderWidth = 0;
    return o;
  };
  const ctx: ExportCtx = {
    app,
    opts,
    out,
    pdfPage,
    page,
    index,
    total,
    mode: e.mode,
    w: page.w,
    h: page.h,
    rotate,
    flatten: !!opts.flattenAnnotations || e.mode === 'raster',
    toPdf,
    rectToPdf(x, y, w, h) {
      const pts = [toPdf(x, y), toPdf(x + w, y), toPdf(x, y + h), toPdf(x + w, y + h)];
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    },
    pointsToPdf(points) {
      return points.flatMap((p) => {
        const q = toPdf(p[0], p[1]);
        return [q.x, q.y];
      });
    },
    font,
    image,
    color,
    async drawText(text, o) {
      const family = o.family || 'helvetica';
      const lh = o.lineHeight ?? 1.2;
      const pad = o.padding ?? 0;
      const f = await font(family, !!o.bold, !!o.italic);
      const ratio = baselineRatio(family, lh, !!o.bold, !!o.italic);
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const top = o.y + pad + i * o.size * lh;
        let encodable = true;
        try {
          f.encodeText(line);
        } catch {
          encodable = false;
        }
        const lineWidth = encodable ? f.widthOfTextAtSize(line, o.size) : 0;
        if (encodable) {
          let lx = o.x + pad;
          if (o.width && o.align === 'center') lx = o.x + (o.width - lineWidth) / 2;
          else if (o.width && o.align === 'right') lx = o.x + o.width - pad - lineWidth;
          const b = toPdf(lx, top + ratio * o.size);
          pdfPage.drawText(line, { x: b.x, y: b.y, size: o.size, font: f, color: color(o.color), opacity: o.opacity ?? 1, rotate });
        } else {
          const png = textToPng(line, o.size, family, !!o.bold, !!o.italic, o.color || '#000000', lh);
          const img = await image(png.url);
          let lx = o.x + pad;
          if (o.width && o.align === 'center') lx = o.x + (o.width - png.w) / 2;
          else if (o.width && o.align === 'right') lx = o.x + o.width - pad - png.w;
          const b = toPdf(lx, top + png.h);
          pdfPage.drawImage(img, { x: b.x, y: b.y, width: png.w, height: png.h, opacity: o.opacity ?? 1, rotate });
        }
      }
    },
    drawRect(x, y, w, h, s) {
      pdfPage.drawSvgPath(`M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`, pathOpts(s));
    },
    drawEllipse(x, y, w, h, s) {
      pdfPage.drawSvgPath(ellipsePath(x, y, w, h), pathOpts(s));
    },
    drawPath(d, s) {
      pdfPage.drawSvgPath(d, pathOpts(s));
    },
    drawPolyline(points, s) {
      if (points.length < 2) return;
      pdfPage.drawSvgPath(polylinePath(points, s.closed), pathOpts(s));
    },
    drawImage(img, x, y, w, h, o = {}) {
      const b = toPdf(x, y + h);
      pdfPage.drawImage(img, { x: b.x, y: b.y, width: w, height: h, opacity: o.opacity ?? 1, rotate });
    },
    addAnnotation(dict) {
      const obj = out.context.obj({ Type: 'Annot', ...dict, P: pdfPage.ref } as any);
      const ref = out.context.register(obj);
      pdfPage.node.addAnnot(ref);
      written.get(out)?.add(ref);
      return ref;
    },
  };
  void rotAngle;
  return ctx;
}

/** Remove form fields whose widgets all sit on pages that are no longer in the document. */
function pruneOrphanFields(out: PDFDocument) {
  try {
    const acro = out.catalog.lookup(PDFName.of('AcroForm'));
    if (!acro) return;
    const live = new Set(out.getPages().map((p) => p.ref.toString()));
    const form = out.getForm();
    for (const field of form.getFields()) {
      const widgets = field.acroField.getWidgets();
      const onLive = widgets.some((w) => {
        const p = w.P();
        return p && live.has(p.toString());
      });
      const hasP = widgets.some((w) => !!w.P());
      if (hasP && !onLive) {
        try {
          // Drop the field from the AcroForm without touching (removed) pages.
          form.acroForm.removeField(field.acroField);
        } catch {
          /* ignore */
        }
      }
    }
  } catch (err) {
    console.warn('[inkpad] could not prune form fields', err);
  }
}

/** Re-open the output and check vector pages kept at least the operators of their source pages. */
async function verify(app: App, opts: ExportOptions, bytes: Uint8Array, rasterIds: Set<string>): Promise<boolean> {
  const pages = (opts.pageIds ? opts.pageIds.map((id) => app.store.page(id)).filter(Boolean) : app.store.state.pages) as Page[];
  let doc;
  try {
    doc = await loadPdf(bytes);
    if (doc.numPages !== pages.length) return false;
    const limit = Math.min(pages.length, 12);
    for (let i = 0; i < limit; i++) {
      const p = pages[i];
      if (rasterIds.has(p.id)) continue;
      const src = app.store.source(p.src);
      const [a, b] = await Promise.all([countOperators(src.pdf, p.index, opts.removedAnnotations), countOperators(doc, i, opts.removedAnnotations)]);
      if (b + 2 < a) {
        console.warn(`[inkpad] verify: page ${i + 1} lost content (${b} < ${a})`);
        return false;
      }
    }
    return true;
  } catch (err) {
    console.warn('[inkpad] verify failed', err);
    return false;
  } finally {
    doc?.loadingTask.destroy();
  }
}
