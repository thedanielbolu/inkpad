/** Crop pages: drag tool, dialog (margins, white-margin detection, page scope) and removal. */
import { Crop } from 'lucide-static';
import type { App } from '../../core/app';
import { renderToCanvas } from '../../core/pdf';
import type { Tool } from '../../core/registry';
import type { Page, Rect } from '../../core/types';
import { h } from '../../core/ui';
import { nextFrame, rectFromPoints } from '../../core/util';
import { currentPage, draft, needDoc, refreshCropLayer, unit } from './context';
import { checkbox, field, layout, lengthInput, PagePreview, section, selectInput, textInput, unitLabel } from './form';
import { type Margins, boundsToCrop, clampCrop, contentBounds, cropFromMargins, isFullPage, marginsFromCrop } from './geometry';
import { renderCrop } from './render';
import { selectPages } from './tokens';

export const CROP_TOOL = 'pagetools-crop';

export const hasCrop = (p: Page) => !!p.data?.crop;
export const anyCrop = (app: App) => app.store.pages.some(hasCrop);

/** Set (or clear with null) the crop of several pages as one undo step. */
export function setCrops(app: App, crops: Map<string, Rect | null>, label: string) {
  if (!crops.size) return;
  app.store.transact(label, (s) => {
    for (const p of s.pages) {
      if (!crops.has(p.id)) continue;
      const c = crops.get(p.id);
      const data = { ...(p.data || {}) };
      if (c && !isFullPage(c, p.w, p.h)) data.crop = c;
      else delete data.crop;
      p.data = data;
    }
  }, { pages: [...crops.keys()] });
}

export function removeCrop(app: App, pages = app.store.pages) {
  const list = pages.filter(hasCrop);
  if (!list.length) return;
  setCrops(app, new Map(list.map((p) => [p.id, null])), list.length === 1 ? 'Remove crop' : 'Remove crops');
  app.ui.toast(list.length === 1 ? 'Crop removed.' : `Crop removed from ${list.length} pages.`, { kind: 'success' });
}

/** Apply the same margins (as viewed) to pages. */
function cropsFromMargins(pages: Page[], m: Margins) {
  const out = new Map<string, Rect | null>();
  for (const p of pages) {
    const c = cropFromMargins(p.w, p.h, p.rotate, m);
    if (c) out.set(p.id, c);
  }
  return out;
}

/** Crop that removes the white margins of a page (rendered content plus InkPad objects). */
export async function detectCrop(app: App, page: Page): Promise<Rect | null> {
  const scale = Math.min(1.5, 1600 / Math.max(page.w, page.h));
  const canvas = document.createElement('canvas');
  try {
    const ok = await renderToCanvas(app.store.source(page.src), page.index, canvas, scale, { leaveOut: app.removedAnnotations });
    if (!ok) return null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = contentBounds(img.data, canvas.width, canvas.height);
    let rect = px ? boundsToCrop(px, scale, page.w, page.h) : null;
    for (const o of page.objs) {
      const r = { x: o.x - 4, y: o.y - 4, w: o.w + 8, h: o.h + 8 };
      rect = rect ? rectFromPoints(Math.min(rect.x, r.x), Math.min(rect.y, r.y), Math.max(rect.x + rect.w, r.x + r.w), Math.max(rect.y + rect.h, r.y + r.h)) : r;
    }
    return rect ? clampCrop(rect, page.w, page.h) : null;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// ---------------------------------------------------------------- tool

export function cropTool(app: App): Tool {
  let cancelled = false;
  const clear = (pageId: string | null) => {
    draft.pageId = null;
    draft.rect = null;
    if (pageId) refreshCropLayer(app, pageId);
  };
  return {
    id: CROP_TOOL,
    mode: 'edit',
    label: 'Crop',
    icon: Crop,
    order: 70,
    shortcut: 'Shift+C',
    cursor: 'crosshair',
    hint: 'Drag across a page to crop it. Press Esc to cancel. Use Crop pages… for exact margins.',
    deactivate() {
      cancelled = true;
      clear(draft.pageId);
    },
    keyDown(ev) {
      if (ev.key !== 'Escape' || !draft.pageId) return false;
      cancelled = true;
      clear(draft.pageId);
      return true;
    },
    pointerDown(e) {
      const page = app.store.page(e.page.id);
      if (!page) return false;
      e.ev.preventDefault();
      cancelled = false;
      const x0 = Math.max(0, Math.min(page.w, e.x)), y0 = Math.max(0, Math.min(page.h, e.y));
      draft.pageId = page.id;
      draft.rect = { x: x0, y: y0, w: 0, h: 0 };
      const rectTo = (x: number, y: number) => rectFromPoints(x0, y0, Math.max(0, Math.min(page.w, x)), Math.max(0, Math.min(page.h, y)));
      e.drag(
        (x, y) => {
          if (cancelled) return;
          draft.rect = rectTo(x, y);
          refreshCropLayer(app, page.id);
        },
        (x, y) => {
          const r = cancelled ? null : clampCrop(rectTo(x, y), page.w, page.h);
          clear(page.id);
          if (!r) return;
          setCrops(app, new Map([[page.id, r]]), 'Crop page');
          const m = marginsFromCrop(page.w, page.h, page.rotate, r);
          if (app.store.pages.length > 1)
            app.ui.toast('Page cropped.', {
              kind: 'success',
              ms: 6000,
              action: { label: 'Apply to all pages', run: () => {
                if (app.store.page(page.id)) setCrops(app, cropsFromMargins(app.store.pages, m), 'Crop pages');
              } },
            });
        },
      );
      return true;
    },
  };
}

// ---------------------------------------------------------------- dialog

type Scope = 'current' | 'all' | 'range';

export async function openCropDialog(app: App) {
  if (!needDoc(app)) return;
  const u = unit(app);
  const total = app.store.pages.length;
  const start = currentPage(app)!;
  const m0 = marginsFromCrop(start.w, start.h, start.rotate, start.data?.crop);

  const top = lengthInput(m0.top, u, 'Top');
  const bottom = lengthInput(m0.bottom, u, 'Bottom');
  const left = lengthInput(m0.left, u, 'Left');
  const right = lengthInput(m0.right, u, 'Right');
  const auto = checkbox('Remove white margins', false);
  const scope = selectInput<Scope>([{ value: 'current', label: 'Current page' }, { value: 'all', label: 'All pages' }, { value: 'range', label: 'Page range' }], 'current', 'Apply to');
  const range = textInput('', { placeholder: 'e.g. 1-3, 8', label: 'Page range' });
  range.hidden = true;
  const error = h('p', { class: 'ui-error', hidden: true, role: 'alert' });
  const marginInputs = [top.input, bottom.input, left.input, right.input];

  const margins = (): Margins => ({ top: top.get(0), bottom: bottom.get(0), left: left.get(0), right: right.get(0) });
  const detected = new Map<string, Rect | null>();
  let detectToken = 0;

  const preview = new PagePreview(app, (host, page, _index, sc) => {
    let r: Rect | null | undefined;
    if (auto.input.checked) {
      r = detected.get(page.id);
      if (r === undefined) {
        const t = ++detectToken;
        void detectCrop(app, page).then((c) => {
          detected.set(page.id, c);
          if (t === detectToken) preview.update();
        });
      }
    } else r = cropFromMargins(page.w, page.h, page.rotate, margins());
    renderCrop(host, sc, r ?? null);
  }, start);

  function changed() {
    error.hidden = true;
    range.hidden = scope.value !== 'range';
    for (const i of marginInputs) i.disabled = auto.input.checked;
    preview.update();
  }
  for (const el of [...marginInputs, auto.input, scope, range]) {
    el.addEventListener('input', changed);
    el.addEventListener('change', changed);
  }
  scope.addEventListener('change', () => scope.value === 'range' && range.focus());

  const targets = (): Page[] | null => {
    const pages = app.store.pages;
    if (scope.value === 'all') return pages;
    if (scope.value === 'range') {
      const idx = selectPages({ which: 'range', range: range.value }, total);
      return idx && idx.length ? idx.map((i) => pages[i]) : null;
    }
    return preview.page ? [preview.page] : null;
  };

  const body = layout(
    preview.el,
    section(`Margins (${unitLabel(u)})`, h('div', { class: 'pagetools-grid4' }, field('Top', top.input), field('Bottom', bottom.input), field('Left', left.input), field('Right', right.input)), auto.el,
      h('p', { class: 'pagetools-note' }, 'Remove white margins finds the content on each page and crops close to it.')),
    section('Apply to', scope, range, h('p', { class: 'pagetools-note' }, 'Current page is the page shown in the preview.')),
    error,
  );
  changed();

  const d = app.ui.dialog({
    title: 'Crop pages',
    body,
    width: 760,
    className: 'pagetools-dialog',
    focus: top.input,
    actions: [
      { label: 'Cancel', value: '' },
      ...(anyCrop(app) ? [{ label: 'Remove crop', danger: true, value: 'remove' }] : []),
      {
        label: 'Crop pages',
        primary: true,
        value: 'ok',
        run: () => {
          const list = targets();
          if (!list) {
            error.textContent = `Enter pages between 1 and ${total}, for example 1-3, 8.`;
            error.hidden = false;
            return false;
          }
          if (!auto.input.checked) {
            const crops = cropsFromMargins(list, margins());
            if (crops.size < list.length) {
              error.textContent = 'Those margins leave nothing of the page. Use smaller margins.';
              error.hidden = false;
              return false;
            }
          }
        },
      },
    ],
  });
  const r = await d.result;
  preview.destroy();
  detectToken++;
  if (r === 'remove') {
    const list = targets();
    if (!list?.some(hasCrop)) {
      app.ui.toast('No cropped pages in this selection.', { kind: 'info' });
      return;
    }
    return removeCrop(app, list);
  }
  if (r !== 'ok') return;
  const list = targets();
  if (!list) return;
  if (!auto.input.checked) {
    setCrops(app, cropsFromMargins(list, margins()), list.length === 1 ? 'Crop page' : 'Crop pages');
    return;
  }
  await autoCrop(app, list, detected);
}

/** Detect and apply white-margin crops on many pages (progress, cancel, one undo step). */
async function autoCrop(app: App, list: Page[], known: Map<string, Rect | null>) {
  const prog = app.ui.progress('Finding page content', { cancellable: true });
  const crops = new Map<string, Rect | null>();
  let blank = 0;
  try {
    for (let i = 0; i < list.length; i++) {
      if (prog.cancelled) return;
      prog.set(i / list.length, `Page ${i + 1} of ${list.length}`);
      const p = list[i];
      const c = known.has(p.id) ? known.get(p.id)! : await detectCrop(app, p);
      if (c) crops.set(p.id, c);
      else blank++;
      if (i % 4 === 3) await nextFrame();
    }
  } catch (err) {
    app.reportError('Could not find the page content', err);
    return;
  } finally {
    prog.close();
  }
  if (prog.cancelled) return;
  if (!crops.size) {
    app.ui.toast(list.length === 1 ? 'This page looks blank, so it was not cropped.' : 'These pages look blank, so they were not cropped.', { kind: 'info' });
    return;
  }
  setCrops(app, crops, crops.size === 1 ? 'Crop page' : 'Crop pages');
  if (blank) app.ui.toast(`${blank} blank ${blank === 1 ? 'page was' : 'pages were'} left as they are.`, { kind: 'info' });
}
