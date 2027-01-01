/**
 * pdf.js wrapper: loading, page access, rendering and text extraction.
 * pdf.js is used for everything visual; pdf-lib (see export.ts) for writing.
 */
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Source, TextItem } from './types';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };
export type { PDFDocumentProxy, PDFPageProxy, PageViewport };

function assetBase() {
  return new URL(`${import.meta.env.BASE_URL}pdfjs/`, location.href).href;
}

/** Thrown when a password is required or wrong. `wrong` is true when one was given but rejected. */
export class NeedPasswordError extends Error {
  constructor(public wrong: boolean) {
    super(wrong ? 'Incorrect password' : 'Password required');
    this.name = 'NeedPasswordError';
  }
}

/** Open PDF bytes with pdf.js. The input array is copied, never transferred. */
export async function loadPdf(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const base = assetBase();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    password,
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    iccUrl: base + 'iccs/',
    isEvalSupported: false,
    enableXfa: false,
  } as any);
  try {
    return await task.promise;
  } catch (err: any) {
    if (err?.name === 'PasswordException') throw new NeedPasswordError(err.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    throw err;
  }
}

/** True when pdf.js reports the document as encrypted. */
export async function detectEncryption(pdf: PDFDocumentProxy, bytes: Uint8Array): Promise<boolean> {
  try {
    const perms = await pdf.getPermissions();
    if (perms) return true;
  } catch {
    /* ignore */
  }
  // Fallback: look for an /Encrypt entry in the last 64 KB (trailer or xref stream dictionary).
  const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 65536)));
  return /\/Encrypt\s*\d+\s+\d+\s+R/.test(tail) || /\/Encrypt\s*<</.test(tail);
}

const pageCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<PDFPageProxy>>>();

/** pdf.js page proxy for a 0-based index (cached). */
export function getPdfPage(src: Source | PDFDocumentProxy, index: number): Promise<PDFPageProxy> {
  const pdf = 'pdf' in src ? src.pdf : src;
  let m = pageCache.get(pdf);
  if (!m) pageCache.set(pdf, (m = new Map()));
  let p = m.get(index);
  if (!p) m.set(index, (p = pdf.getPage(index + 1)));
  return p;
}

/** Viewport at the given scale (source rotation included). */
export async function getViewport(src: Source, index: number, scale = 1): Promise<PageViewport> {
  const page = await getPdfPage(src, index);
  return page.getViewport({ scale });
}

export interface RenderOptions {
  /** pdfjs.AnnotationMode value. Default ENABLE (annotation appearances drawn on the canvas). */
  annotationMode?: number;
  /** Annotations not to draw: true for their subtypes ('Highlight', 'Stamp'...). */
  leaveOut?: (subtype: string) => boolean;
  background?: string;
  /** Cancel signal. */
  signal?: AbortSignal;
}

/** Once a document is closed, pdf.js may leave a question about it, or a drawing, without an answer for good. */
function assertOpen(pdf: PDFDocumentProxy) {
  if (pdf.loadingTask.destroyed) throw new pdfjs.RenderingCancelledException('The document was closed');
}

/** What pdf.js tells about an annotation, as far as it is used here. */
export interface AnnotationInfo {
  id: string;
  /** 'Highlight', 'Stamp'... */
  subtype: string;
  pageIndex: number;
  inReplyTo?: string | null;
}

/**
 * All annotations on some pages, hidden ones too. `page.getAnnotations()` would also read what they show. If that isn't
 * compressed in the file, pdf.js reads it only once for everybody who wants the page at that moment. A drawing of the page
 * could then lose a part of it, and would stay like that.
 */
export async function allAnnotations(pdf: PDFDocumentProxy, indexes: number[]): Promise<AnnotationInfo[]> {
  const others = new Set(Array.from({ length: pdf.numPages }, (_, i) => i));
  // Asked for the ones to print, pdf.js lists all of a page and reads none. After that, it can give the whole list. One
  // page that it can't read must not hide those on the others.
  await Promise.all(indexes.map(async (i) => {
    try {
      await (await getPdfPage(pdf, i)).getAnnotations({ intent: 'print' });
      others.delete(i);
    } catch {
      /* it can't draw them either */
    }
  }));
  assertOpen(pdf);
  return ((await pdf.getAnnotationsByType(null as any, others)) ?? []) as AnnotationInfo[];
}

const subtypeCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<Map<string, string>>>>();

/** Subtypes of a page's annotations by the ids that a drawing has (cached). */
function annotationSubtypes(pdf: PDFDocumentProxy, index: number): Promise<Map<string, string>> {
  let m = subtypeCache.get(pdf);
  if (!m) subtypeCache.set(pdf, (m = new Map()));
  let p = m.get(index);
  if (!p) m.set(index, (p = allAnnotations(pdf, [index]).then((all) => new Map(all.map((a) => [a.id, a.subtype])))));
  return p;
}

/**
 * A filter for the operators of a page that skips what some annotations draw. Ask it about every operator in order,
 * since an annotation's own operators sit between a begin and an end.
 */
export async function withoutAnnotations(src: Source | PDFDocumentProxy, index: number, leaveOut: (subtype: string) => boolean) {
  const { beginAnnotation, endAnnotation } = pdfjs.OPS;
  const pdf = 'pdf' in src ? src.pdf : src;
  const subtypes = await annotationSubtypes(pdf, index);
  assertOpen(pdf);
  let skip = false;
  return (i: number, { fnArray, argsArray }: { fnArray: number[]; argsArray: any[] }): boolean => {
    if (fnArray[i] === beginAnnotation) skip = subtypes.has(argsArray[i][0]) && leaveOut(subtypes.get(argsArray[i][0])!);
    const use = !skip;
    if (fnArray[i] === endAnnotation) skip = false;
    return use;
  };
}

/**
 * Render a page into a canvas at `scale` (device pixels = scale * PDF points).
 * Resizes the canvas. Resolves false if cancelled.
 */
export async function renderToCanvas(src: Source, index: number, canvas: HTMLCanvasElement, scale: number, opts: RenderOptions = {}): Promise<boolean> {
  const page = await getPdfPage(src, index);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  let task: ReturnType<typeof page.render> | undefined;
  const onAbort = () => task?.cancel();
  opts.signal?.addEventListener('abort', onAbort);
  try {
    const operationsFilter = opts.leaveOut && (await withoutAnnotations(src, index, opts.leaveOut));
    if (opts.signal?.aborted) return false;
    task = page.render({
      canvas,
      viewport,
      annotationMode: opts.annotationMode ?? pdfjs.AnnotationMode.ENABLE,
      background: opts.background ?? 'white',
      operationsFilter,
    } as any);
    await task.promise;
    return true;
  } catch (err: any) {
    if (err?.name === 'RenderingCancelledException' || err instanceof pdfjs.RenderingCancelledException) return false;
    throw err;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/** Render a page to a new canvas whose size is `w*scale` x `h*scale` pixels. */
export async function renderPageCanvas(src: Source, index: number, scale: number, opts: RenderOptions = {}) {
  const canvas = document.createElement('canvas');
  await renderToCanvas(src, index, canvas, scale, opts);
  return canvas;
}

const textCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<TextItem[]>>>();

/** Text runs of a source page in display coordinates at scale 1 (cached). */
export function getPdfTextItems(src: Source, index: number): Promise<TextItem[]> {
  let m = textCache.get(src.pdf);
  if (!m) textCache.set(src.pdf, (m = new Map()));
  let p = m.get(index);
  if (!p) {
    p = (async () => {
      const page = await getPdfPage(src, index);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const out: TextItem[] = [];
      for (const it of tc.items as any[]) {
        if (typeof it.str !== 'string' || !it.str) {
          if (it.hasEOL && out.length) out[out.length - 1].eol = true;
          continue;
        }
        const tx = pdfjs.Util.transform(vp.transform, it.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]);
        const angle = Math.atan2(tx[1], tx[0]);
        const style = (tc.styles as any)[it.fontName] || {};
        const ascent = typeof style.ascent === 'number' && style.ascent > 0 ? style.ascent : style.descent ? 1 + style.descent : 0.8;
        const w = Math.abs(it.width) * vp.scale;
        // Top-left of the glyph box. In display space, up is (sin θ, -cos θ).
        const x = tx[4] + fontHeight * ascent * Math.sin(angle);
        const y = tx[5] - fontHeight * ascent * Math.cos(angle);
        out.push({
          str: it.str,
          x,
          y,
          w,
          h: fontHeight,
          fontSize: fontHeight,
          fontFamily: style.fontFamily,
          fontName: it.fontName,
          angle,
          origin: 'pdf',
          eol: !!it.hasEOL,
        });
      }
      return out;
    })();
    m.set(index, p);
  }
  return p;
}

/**
 * Number of drawing operators on a page; used to sanity-check exports. Annotations count with what they draw, except
 * for the subtypes ('Highlight', 'Stamp'...) that `leaveOut` returns true for.
 */
export async function countOperators(pdf: PDFDocumentProxy, index: number, leaveOut?: (subtype: string) => boolean): Promise<number> {
  const page = await pdf.getPage(index + 1);
  const ops = await page.getOperatorList();
  if (!leaveOut) return ops.fnArray.length;
  const uses = await withoutAnnotations(pdf, index, leaveOut);
  // An annotation on a layer sits between two marks of its own. Marks draw nothing, so here none of them count.
  const { beginMarkedContent, beginMarkedContentProps, endMarkedContent } = pdfjs.OPS;
  const marks = new Set([beginMarkedContent, beginMarkedContentProps, endMarkedContent]);
  return ops.fnArray.filter((fn, i) => uses(i, ops) && !marks.has(fn)).length;
}
