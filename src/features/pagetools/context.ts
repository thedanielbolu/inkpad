/** App glue shared by the page tools: document info, page layers, refresh and export hook. */
import type { App } from '../../core/app';
import type { ExportCtx } from '../../core/export';
import { stripExt, todayString } from '../../core/util';
import type { PageView } from '../../ui/viewer';
import type { PageLayer } from '../../core/registry';
import type { Page, Rect } from '../../core/types';
import { normUnit } from './geometry';
import { type DecorInput, type DocInfo, type DrawItem, batesItems, headerFooterItems, pageFrame, watermarkItems } from './model';
import { applyCrop, drawItems } from './pdfdraw';
import { renderCrop, renderItems } from './render';

let meta: { title: string; author: string } = { title: '', author: '' };

/** Read the primary file's Title/Author once per document (for {title} and {author}). */
export async function loadDocMeta(app: App) {
  meta = { title: '', author: '' };
  const id = app.store.primarySourceId;
  if (!id) return;
  try {
    const src = app.store.source(id);
    const info = ((await src.pdf.getMetadata()).info || {}) as Record<string, any>;
    if (id !== app.store.primarySourceId) return;
    meta = { title: typeof info.Title === 'string' ? info.Title : '', author: typeof info.Author === 'string' ? info.Author : '' };
  } catch {
    /* no metadata */
  }
}

export function docInfo(app: App): DocInfo {
  const m = app.store.state.meta;
  return {
    date: todayString('medium'),
    file: stripExt(app.store.fileName || 'Untitled'),
    title: m.title ?? meta.title,
    author: m.author ?? meta.author,
  };
}

export const unit = (app: App) => normUnit(app.settings.get('units', 'in'));

export const assetSize = (app: App) => (id: string) => {
  const a = app.store.asset(id);
  return a ? { w: a.w, h: a.h } : undefined;
};
export const assetUrl = (app: App) => (id: string) => app.store.asset(id)?.url;

export function decorInput(app: App, page: Page, index: number, total: number, extras = app.store.state.extras): DecorInput {
  return { page, index, total, extras, info: docInfo(app), assetSize: assetSize(app) };
}

export function needDoc(app: App) {
  if (app.store.isOpen) return true;
  app.ui.toast('Open a PDF first.', { kind: 'info' });
  return false;
}

/** The page the user is looking at. */
export function currentPage(app: App): Page | undefined {
  const id = app.viewer?.currentPageId;
  return (id && app.store.page(id)) || app.store.pages[0];
}

// ---------------------------------------------------------------- crop drafts (crop tool)

export const draft: { pageId: string | null; rect: Rect | null } = { pageId: null, rect: null };

// ---------------------------------------------------------------- page layers

type ItemsFn = (d: DecorInput) => DrawItem[];

function livePage(app: App, pv: PageView) {
  return app.store.page(pv.id) || pv.page;
}

/** This feature's layers, so they can be refreshed without re-running other features' layers. */
const mine: PageLayer[] = [];

function addLayer(app: App, layer: PageLayer) {
  mine.push(layer);
  app.registerPageLayer(layer);
}

function decorLayer(app: App, id: string, items: ItemsFn) {
  addLayer(app, {
    id,
    z: 35,
    render(el, pv) {
      const page = livePage(app, pv);
      const index = app.store.pageIndex(page.id);
      if (index < 0) return el.replaceChildren();
      const f = pageFrame(page);
      renderItems(el, f, pv.scale, items(decorInput(app, page, index, app.store.pages.length)), assetUrl(app));
    },
    destroy(el) {
      el.replaceChildren();
    },
  });
}

function renderMine(app: App, pv: PageView) {
  for (const layer of mine) {
    const el = pv.layers.get(layer.id);
    if (!el) continue;
    try {
      void layer.render(el, pv, app);
    } catch (err) {
      console.warn('[inkpad] pagetools layer failed', layer.id, err);
    }
  }
}

export function installLayers(app: App) {
  decorLayer(app, 'watermark', watermarkItems);
  decorLayer(app, 'headerfooter', headerFooterItems);
  decorLayer(app, 'bates', batesItems);
  addLayer(app, {
    id: 'crop',
    z: 45,
    render(el, pv) {
      const page = livePage(app, pv);
      renderCrop(el, pv.scale, page.data?.crop, draft.pageId === page.id ? draft.rect : null);
    },
    destroy(el) {
      el.replaceChildren();
    },
  });

  // The viewer refreshes visible layers after metadata/extras and structure changes only, and
  // re-renders a page's layers on scroll only when the zoom changed. Keep ours current: crops
  // live in page data, and numbering depends on page order.
  app.store.on('change', (c) => {
    if (!app.viewer || !app.store.isOpen || c.live) return;
    const broad = c.pages === 'all' || c.meta || c.structure;
    const ids = broad ? app.store.pages.map((p) => p.id) : (c.pages as string[] | undefined) || [];
    for (const id of ids) {
      const pv = app.viewer.pageView(id);
      if (!pv) continue;
      if (!pv.visible) pv.layerScale = 0;
      else if (!c.meta && !c.structure) renderMine(app, pv);
    }
  });
  app.store.on('doc', () => void loadDocMeta(app).then(() => app.store.isOpen && app.viewer?.refreshLayers()));
}

/** Re-render one page's crop layer only (cheap, used while dragging). */
export function refreshCropLayer(app: App, pageId: string) {
  const pv = app.viewer?.pageView(pageId);
  const el = pv?.layers.get('crop');
  if (!pv || !el) return;
  const page = livePage(app, pv);
  renderCrop(el, pv.scale, page.data?.crop, draft.pageId === page.id ? draft.rect : null);
}

// ---------------------------------------------------------------- export

export function installExport(app: App) {
  app.registerExportHook({
    id: 'pagetools',
    order: 100,
    async decoratePage(ctx: ExportCtx) {
      const page = ctx.page;
      const extras = app.store.state.extras;
      const f = pageFrame(page);
      const d = decorInput(app, page, ctx.index, ctx.total, extras);
      const items = [...watermarkItems(d, f), ...headerFooterItems(d, f), ...batesItems(d, f)];
      if (items.length) await drawItems(ctx, f, items);
      applyCrop(ctx, page.data?.crop);
    },
  });
}
