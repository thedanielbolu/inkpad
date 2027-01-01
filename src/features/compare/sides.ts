/**
 * The two documents being compared. A side is either a snapshot of the open document's pages (with the
 * user's page rotation) or a file loaded only for the comparison (never added to the document).
 */
import type { App } from '../../core/app';
import { getPdfPage, getPdfTextItems, pdfjs, withoutAnnotations } from '../../core/pdf';
import type { Rect, Rot, Source, TextItem } from '../../core/types';

export interface PageRef {
  src: Source;
  /** 0-based page index in the source. */
  index: number;
  /** User rotation on top of the source page's own rotation. */
  rotate: Rot;
  /** Size at scale 1 with source rotation, before user rotation. */
  bw: number;
  bh: number;
  /** Page id in the open document (text then includes OCR). */
  pageId?: string;
}

export interface Side {
  name: string;
  pages: PageRef[];
  /** Source loaded for the comparison only; destroyed when the comparison closes. */
  owned: Source | null;
}

/** Display size (user rotation applied). */
export function dispSize(p: PageRef): { w: number; h: number } {
  return p.rotate % 180 ? { w: p.bh, h: p.bw } : { w: p.bw, h: p.bh };
}

/** Map a rect from page coordinates before user rotation to the rotated display. */
export function rotateRect(r: Rect, p: PageRef): Rect {
  switch (p.rotate) {
    case 90:
      return { x: p.bh - (r.y + r.h), y: r.x, w: r.h, h: r.w };
    case 180:
      return { x: p.bw - (r.x + r.w), y: p.bh - (r.y + r.h), w: r.w, h: r.h };
    case 270:
      return { x: r.y, y: p.bw - (r.x + r.w), w: r.h, h: r.w };
    default:
      return r;
  }
}

/** Snapshot of the open document. */
export function currentSide(app: App): Side {
  const st = app.store;
  return {
    name: st.fileName || 'Untitled',
    owned: null,
    pages: st.pages.map((p) => ({ src: st.source(p.src), index: p.index, rotate: p.rotate, bw: p.w, bh: p.h, pageId: p.id })),
  };
}

/** Side for a file loaded only for the comparison. */
export async function sourceSide(src: Source, onPage?: (i: number, n: number) => Promise<boolean | void>): Promise<Side | null> {
  const pages: PageRef[] = [];
  for (let i = 0; i < src.numPages; i++) {
    const vp = (await getPdfPage(src, i)).getViewport({ scale: 1 });
    pages.push({ src, index: i, rotate: 0, bw: vp.width, bh: vp.height });
    if ((await onPage?.(i, src.numPages)) === false) return null;
  }
  return { name: src.name, owned: src, pages };
}

/** Text of a page: the app's text (PDF + OCR) for pages of the open document, pdf.js text otherwise. */
export async function pageText(app: App, p: PageRef): Promise<TextItem[]> {
  if (p.pageId && app.store.page(p.pageId)) return app.getTextItems(p.pageId);
  return getPdfTextItems(p.src, p.index);
}

/**
 * Render a page (user rotation included) into `canvas` at `scale` device pixels per point. Annotations that were
 * taken off the open document are only left out there, not in the other file. Resolves false when cancelled.
 */
export async function renderPage(app: App, p: PageRef, canvas: HTMLCanvasElement, scale: number, signal?: AbortSignal): Promise<boolean> {
  const page = await getPdfPage(p.src, p.index);
  if (signal?.aborted) return false;
  const viewport = page.getViewport({ scale, rotation: (page.rotate + p.rotate) % 360 });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  let task: ReturnType<typeof page.render> | undefined;
  const onAbort = () => task?.cancel();
  signal?.addEventListener('abort', onAbort);
  try {
    const leaveOut = p.pageId ? app.removedAnnotations : undefined;
    const operationsFilter = leaveOut && (await withoutAnnotations(p.src, p.index, leaveOut));
    if (signal?.aborted) return false;
    task = page.render({ canvas, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE, background: 'white', operationsFilter } as any);
    await task.promise;
    return true;
  } catch (err: any) {
    if (err?.name === 'RenderingCancelledException' || err instanceof pdfjs.RenderingCancelledException) return false;
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Free a side's own file (pdf.js worker memory). */
export function releaseSide(s: Side | null) {
  if (!s?.owned) return;
  const src = s.owned;
  s.owned = null;
  void Promise.resolve()
    .then(() => src.pdf.loadingTask.destroy())
    .catch(() => {});
}

/** Yield to the browser (works when the window is in the background too). */
export function yieldUi(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(fin);
    setTimeout(fin, 32);
  });
}
