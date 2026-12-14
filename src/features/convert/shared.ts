/**
 * Shared pieces for Convert: the page-range chooser, a small options-dialog helper, and page
 * rendering either from an export of the working document (comments and edits included) or
 * straight from the source files (original pages, user rotation applied).
 */
import type { App } from '../../core/app';
import type { ExportOptions } from '../../core/export';
import { getPdfPage, loadPdf, pdfjs, type PDFDocumentProxy, type PDFPageProxy } from '../../core/pdf';
import { h } from '../../core/ui';
import type { Page } from '../../core/types';
import { parsePageRanges, stripExt } from '../../core/util';
import { safeScale } from './imagepage';

// ------------------------------------------------------------------ dialogs

export type PageScope = 'all' | 'current' | 'selected' | 'range';

export interface PageChooser {
  el: HTMLElement;
  /** 0-based indexes into the document's pages, or an error message. */
  value(): number[] | string;
  scope(): PageScope;
}

/** Radios: All / Current / Selected (when several thumbnails are selected) / Range. */
export function pageChooser(app: App, o: { initial?: PageScope; label?: string } = {}): PageChooser {
  const total = app.store.pages.length;
  const cur = Math.max(0, app.viewer?.currentPageIndex?.() ?? 0);
  const selIds = app.shell?.selectedPageIds?.() || [];
  const selected = selIds.map((id) => app.store.pageIndex(id)).filter((i) => i >= 0).sort((a, b) => a - b);
  const name = `convert-pages-${Math.random().toString(36).slice(2)}`;
  const radio = (value: PageScope, label: string, extra?: HTMLElement) => {
    const input = h('input', { type: 'radio', name, value });
    return { input, el: h('label', { class: 'convert-radio' }, input, h('span', null, label), extra || null) };
  };
  const range = h('input', { class: 'ui-input convert-range', type: 'text', placeholder: total > 1 ? `e.g. 1-${Math.min(3, total)}, ${total}` : '1', 'aria-label': 'Page range', spellcheck: false });
  const options = [
    radio('all', total === 1 ? 'All (1 page)' : `All ${total} pages`),
    radio('current', `Current page (${cur + 1})`),
    ...(selected.length > 1 ? [radio('selected', `Selected pages (${selected.length})`)] : []),
    radio('range', 'Pages', range),
  ];
  const initial = o.initial === 'selected' && selected.length <= 1 ? 'all' : o.initial || (selected.length > 1 ? 'selected' : 'all');
  for (const op of options) op.input.checked = op.input.value === initial;
  const rangeRadio = options[options.length - 1].input;
  range.addEventListener('focus', () => (rangeRadio.checked = true));
  range.addEventListener('input', () => (rangeRadio.checked = true));
  const el = h('div', { class: 'ui-field' }, h('span', null, o.label || 'Pages'), h('div', { class: 'convert-radios', role: 'radiogroup', 'aria-label': o.label || 'Pages' }, options.map((op) => op.el)));
  const scope = () => ((options.find((op) => op.input.checked)?.input.value as PageScope) || 'all');
  return {
    el,
    scope,
    value() {
      const s = scope();
      if (s === 'current') return [Math.min(cur, total - 1)];
      if (s === 'selected') return selected;
      if (s === 'range') {
        if (!range.value.trim()) return 'Enter the pages to use, for example 1-3, 5.';
        const r = parsePageRanges(range.value, total);
        if (!r || !r.length) return `“${range.value.trim()}” is not a valid page range. This document has ${total} page${total === 1 ? '' : 's'}.`;
        return r;
      }
      return Array.from({ length: total }, (_, i) => i);
    },
  };
}

/** A labelled control in the standard form layout. */
export function field(label: string, control: HTMLElement, help?: string): HTMLElement {
  return h('label', { class: 'ui-field' }, h('span', null, label), control, help ? h('small', { class: 'ui-help' }, help) : null);
}

export function selectEl(options: { value: string; label: string }[], value: string, aria?: string): HTMLSelectElement {
  const s = h('select', { class: 'ui-input', 'aria-label': aria }, options.map((op) => h('option', { value: op.value }, op.label)));
  s.value = options.some((op) => op.value === value) ? value : options[0].value;
  return s;
}

export function checkbox(label: string, checked: boolean, help?: string): { el: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { type: 'checkbox', checked });
  return { input, el: h('div', null, h('label', { class: 'ui-check' }, input, h('span', null, label)), help ? h('small', { class: 'ui-help convert-help-indent' }, help) : null) };
}

/**
 * Modal with Cancel / OK. `validate` returns an error message to keep it open.
 * Resolves true when confirmed.
 */
export async function optionsDialog(app: App, o: { title: string; body: HTMLElement; ok: string; validate?: () => string | void; width?: number }): Promise<boolean> {
  const err = h('p', { class: 'ui-error', hidden: true, role: 'alert' });
  const body = h('div', { class: 'ui-form convert-form' }, o.body, err);
  const d = app.ui.dialog({
    title: o.title,
    body,
    width: o.width ?? 440,
    actions: [
      { label: 'Cancel', value: 'cancel' },
      {
        label: o.ok,
        primary: true,
        value: 'ok',
        run: () => {
          const msg = o.validate?.();
          if (msg) {
            err.textContent = msg;
            err.hidden = false;
            return false;
          }
        },
      },
    ],
  });
  return (await d.result) === 'ok';
}

/** Base name for exported files. */
export const baseName = (app: App) => stripExt(app.store.fileName || 'Untitled') || 'Untitled';

export function requireDoc(app: App): boolean {
  if (app.store.isOpen && app.store.pages.length) return true;
  app.ui.toast('Open a PDF first.', { kind: 'info' });
  return false;
}

// ------------------------------------------------------------------ rendering

export interface RenderPage {
  /** 1-based page number in the working document. */
  number: number;
  /** Displayed size in points (all rotation applied). */
  w: number;
  h: number;
  /** Render to a new canvas at `scale` pixels per point (clamped to canvas limits). */
  render(scale: number, signal?: AbortSignal): Promise<HTMLCanvasElement | null>;
}

export interface RenderSet {
  pages: RenderPage[];
  dispose(): void;
}

/** Paints extra content onto a rendered page, in the page's unrotated display space at `scale` px per point. */
type PagePaint = (ctx: CanvasRenderingContext2D, scale: number) => void | Promise<void>;

/**
 * Canvas transform from the page's display space (source /Rotate applied, at `scale` px per point)
 * to a canvas rendered with the user's extra clockwise rotation `rot` on top. Pure.
 */
export function userRotationTransform(rot: number, canvasW: number, canvasH: number): [number, number, number, number, number, number] {
  switch ((((rot % 360) + 360) % 360) as 0 | 90 | 180 | 270) {
    case 90:
      return [0, 1, -1, 0, canvasW, 0];
    case 180:
      return [-1, 0, 0, -1, canvasW, canvasH];
    case 270:
      return [0, -1, 1, 0, 0, canvasH];
    default:
      return [1, 0, 0, 1, 0, 0];
  }
}

async function renderProxy(
  page: PDFPageProxy,
  o: { scale: number; rotation: number; annotationMode: number; intent: 'display' | 'print'; userRotate?: number; paint?: PagePaint | null },
  signal?: AbortSignal,
): Promise<HTMLCanvasElement | null> {
  const base = page.getViewport({ scale: 1, rotation: o.rotation });
  const s = safeScale(base.width, base.height, o.scale);
  const viewport = page.getViewport({ scale: s, rotation: o.rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  // Print intent makes pdf.js honour the annotations' Print / NoView flags like other PDF apps do.
  const task = page.render({ canvas, viewport, annotationMode: o.annotationMode, intent: o.intent, background: 'white' } as any);
  const onAbort = () => task.cancel();
  signal?.addEventListener('abort', onAbort);
  try {
    await task.promise;
    if (o.paint) {
      const ctx = canvas.getContext('2d')!;
      ctx.save();
      ctx.setTransform(...userRotationTransform(o.userRotate ?? 0, canvas.width, canvas.height));
      try {
        await o.paint(ctx, s);
      } finally {
        ctx.restore();
      }
    }
    return canvas;
  } catch (err: any) {
    canvas.width = canvas.height = 0;
    if (err?.name === 'RenderingCancelledException' || err instanceof pdfjs.RenderingCancelledException) return null;
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Content that every output of a page must contain even when the user leaves out comments and
 * edits: what the export pipeline burns into pages it is forced to rasterise (applied redactions).
 * Null when the page has none.
 */
export function burnIn(app: App, page: Page, purpose: 'print' | 'export'): PagePaint | null {
  const opts = { purpose } as ExportOptions;
  const hooks = app.registry.sortedHooks();
  const painters = hooks.filter((hk) => hk.rasterPaint);
  if (!painters.length || !hooks.some((hk) => hk.pageMode?.(page, opts, app) === 'raster')) return null;
  return async (ctx, scale) => {
    for (const hk of painters) await hk.rasterPaint!(page, ctx, scale, opts, app);
  };
}

/** True when some of these pages have content that is always kept (see burnIn). */
export function hasBurnIn(app: App, indices?: number[]): boolean {
  const pages = indices ? indices.map((i) => app.store.pages[i]).filter(Boolean) : app.store.pages;
  return pages.some((p) => !!burnIn(app, p, 'export'));
}

/**
 * Pages to render. With `withEdits`, the working document is exported (comments flattened so they
 * print exactly as shown) and re-opened; otherwise the original source pages are used with the
 * user's rotation, plus applied redactions, which are never left out. Printing uses pdf.js's print
 * intent (annotation Print / NoView flags); image export matches the screen. Null when the export
 * failed.
 */
export async function preparePages(app: App, indices: number[], withEdits: boolean, purpose: 'print' | 'export', title: string): Promise<RenderSet | null> {
  const pages = indices.map((i) => app.store.pages[i]).filter(Boolean);
  const intent = purpose === 'print' ? 'print' : 'display';
  if (withEdits) {
    app.viewer?.commitEdits?.();
    const res = await app.exportPdf({ purpose, skipPostProcess: true, flattenAnnotations: true, pageIds: pages.map((p) => p.id) }, title);
    if (!res) return null;
    let pdf: PDFDocumentProxy;
    try {
      pdf = await loadPdf(res.bytes);
    } catch (err) {
      app.reportError('Could not prepare the pages', err);
      return null;
    }
    const out: RenderPage[] = [];
    for (let i = 0; i < pdf.numPages && i < pages.length; i++) {
      const proxy = await pdf.getPage(i + 1);
      const vp = proxy.getViewport({ scale: 1 });
      out.push({
        number: indices[i] + 1,
        w: vp.width,
        h: vp.height,
        render: (scale, signal) => renderProxy(proxy, { scale, rotation: proxy.rotate, annotationMode: pdfjs.AnnotationMode.ENABLE, intent }, signal),
      });
    }
    return { pages: out, dispose: () => void pdf.loadingTask.destroy().catch(() => {}) };
  }
  app.viewer?.commitEdits?.();
  const out: RenderPage[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const src = app.store.source(page.src);
    const proxy = await getPdfPage(src, page.index);
    const rotation = (((proxy.rotate + page.rotate) % 360) + 360) % 360;
    const vp = proxy.getViewport({ scale: 1, rotation });
    const paint = burnIn(app, page, purpose);
    out.push({
      number: indices[i] + 1,
      w: vp.width,
      h: vp.height,
      render: (scale, signal) => renderProxy(proxy, { scale, rotation, annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE, intent, userRotate: page.rotate, paint }, signal),
    });
  }
  return { pages: out, dispose: () => {} };
}

export function canvasToBytes(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? b.arrayBuffer().then((ab) => resolve(new Uint8Array(ab)), reject) : reject(new Error('The image could not be encoded (it may be too large).'))),
      type,
      quality,
    ),
  );
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The page image could not be created (it may be too large).'))), type, quality));
}

/** Yield so the progress overlay paints and the UI stays responsive. */
export const yieldUI = () => new Promise<void>((r) => setTimeout(r, 0));
