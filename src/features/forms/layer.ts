/**
 * Filling existing PDF forms: page layer 'forms' running pdf.js's AnnotationLayer (widgets + links)
 * for pages of sources that have form fields.
 *
 *  - Values live in each source's `pdf.annotationStorage`, so they survive zoom, re-rendering and
 *    page virtualisation; saving writes them with `pdf.saveDocument()` (export hook in index.ts).
 *  - Pages whose source has fields render their canvas with AnnotationMode.ENABLE_FORMS and an
 *    `annotationCanvasMap`: widgets are drawn once, by the layer (check box / radio appearances are
 *    per-widget canvases moved into the layer after each canvas render).
 *  - The layer lives in `pv.inner`, so it follows zoom (CSS variables) and the user's page rotation.
 *    Only widgets take the pointer, and only with Select / Hand / Select-text (see style.css).
 */
import type { App } from '../../core/app';
import { getPdfPage, pdfjs } from '../../core/pdf';
import type { PageLayer } from '../../core/registry';
import type { Page, Source } from '../../core/types';
import { h, touchText } from '../../core/ui';
import type { PageView } from '../../ui/viewer';
import { fieldPages, recoveryValues, type FieldMap, type StorageUpdate } from './values';

export const LAYER_ID = 'forms';
const HIGHLIGHT_KEY = 'forms.highlight';
export const HIGHLIGHT_TOOL = 'forms-highlight-fields';
const FIELD_SELECTOR = 'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])';

interface LayerState {
  /** `${srcId}:${index}` the layer was built for. */
  key: string;
  /** Generation of form values it shows (bumped by clear / import). */
  gen: number;
  token: number;
  layer: any | null;
  div: HTMLElement | null;
  building: Promise<void> | null;
  /** Shared with the canvas render (render params) and the AnnotationLayer. */
  canvasMap: Map<string, any>;
}

export class FormsController {
  /** Per source id: pdf.js field objects (null = no fields). */
  private detect = new Map<string, Promise<FieldMap | null>>();
  private known = new Map<string, FieldMap | null>();
  /** Sources whose field values the user (or import / clear) changed. Persists across saves. */
  readonly changed = new Set<string>();
  private gen = 0;
  private states = new WeakMap<HTMLElement, LayerState>();
  private announced = false;
  /** Per source id: page indices holding value widgets (null = unknown, every page may). */
  private fieldPageCache = new Map<string, Set<number> | null>();

  constructor(private app: App) {}

  // ---------------------------------------------------------------- detection

  /** Field objects of a source (cached); null when it has no form fields. */
  fields(src: Source): Promise<FieldMap | null> {
    let p = this.detect.get(src.id);
    if (!p) {
      p = (async () => {
        try {
          const f = (await src.pdf.getFieldObjects()) as unknown as FieldMap | null;
          return f && f.size ? f : null;
        } catch (err) {
          console.warn('[inkpad] forms: could not read form fields', err);
          return null;
        }
      })();
      this.detect.set(src.id, p);
      void p.then((f) => {
        if (this.detect.get(src.id) !== p) return;
        this.known.set(src.id, f);
        if (f) this.onFormSource(src);
      });
    }
    return p;
  }

  /** Synchronous: true once detection found fields in this source. */
  hasForms(srcId: string) {
    return !!this.known.get(srcId);
  }

  /** True when this page of a form source holds value widgets (or pdf.js did not say where they are). */
  private isFieldPage(page: Page) {
    const fields = this.known.get(page.src);
    if (!fields) return false;
    let pages = this.fieldPageCache.get(page.src);
    if (pages === undefined) {
      pages = fieldPages(fields);
      this.fieldPageCache.set(page.src, pages);
    }
    return pages === null || pages.has(page.index);
  }

  /** Names of fields that exist in the opened PDFs (resolved sources only). */
  pdfNames(): Set<string> {
    const out = new Set<string>();
    for (const f of this.known.values()) if (f) for (const name of f.keys()) out.add(name);
    return out;
  }

  /** Sources (used by the document) that have fields, with their field objects. */
  async formSources(): Promise<{ src: Source; fields: FieldMap }[]> {
    const out: { src: Source; fields: FieldMap }[] = [];
    const used = new Set(this.app.store.pages.map((p) => p.src));
    for (const src of this.app.store.sources.values()) {
      if (!used.has(src.id)) continue;
      const fields = await this.fields(src);
      if (fields) out.push({ src, fields });
    }
    return out;
  }

  /** Start detection for every source (new document, inserted files). */
  scan() {
    for (const src of this.app.store.sources.values()) void this.fields(src);
  }

  reset() {
    this.detect.clear();
    this.known.clear();
    this.changed.clear();
    this.fieldPageCache.clear();
    this.announced = false;
    this.gen++;
  }

  private onFormSource(src: Source) {
    const viewer = this.app.viewer;
    if (!viewer) return;
    // Re-render canvases without the widgets: the layer draws them (layers of visible pages are
    // already waiting for this detection and build themselves).
    viewer.rerender(this.app.store.pages.filter((p) => p.src === src.id).map((p) => p.id));
    if (!this.announced && src.id === this.app.store.primarySourceId) {
      this.announced = true;
      this.app.ui.toast(touchText('This PDF has fillable form fields. Click a field to fill it in.'), { kind: 'info', ms: 5000 });
    }
  }

  // ---------------------------------------------------------------- the page layer

  readonly layer: PageLayer = {
    id: LAYER_ID,
    z: 30,
    interactive: true,
    render: (el, pv) => this.renderLayer(el, pv),
    destroy: (el) => this.destroyLayer(el),
  };

  /** Render params for page canvases: widgets are left to the layer. */
  renderParams = (pv: PageView): Record<string, any> | void => {
    const src = this.app.store.sources.get(pv.page.src);
    if (!src || !this.hasForms(src.id)) return;
    const el = pv.layers.get(LAYER_ID);
    if (!el) return;
    const st = this.state(el, keyOf(pv.page));
    return { annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS, annotationCanvasMap: st.canvasMap };
  };

  /** After a canvas render: move fresh check box / radio canvases into the layer. */
  onRendered(pageId: string) {
    const el = this.app.viewer?.pageView(pageId)?.layers.get(LAYER_ID);
    const st = el && this.states.get(el);
    try {
      st?.layer?.refreshCanvases();
    } catch (err) {
      console.warn('[inkpad] forms: refreshCanvases failed', err);
    }
  }

  /** Sticky notes and the like keep their last picture after they were taken off the page: hide it then. */
  showCanvasHosts(root: ParentNode | undefined = this.app.viewer?.pagesEl) {
    const removed = this.app.removedAnnotations;
    for (const el of root?.querySelectorAll<HTMLElement>('.forms-canvas-host') ?? []) el.hidden = !!removed?.(el.dataset.subtype!);
  }

  private state(el: HTMLElement, key: string): LayerState {
    let st = this.states.get(el);
    if (!st || st.key !== key) {
      st = { key, gen: -1, token: 0, layer: null, div: null, building: null, canvasMap: new Map() };
      this.states.set(el, st);
    }
    return st;
  }

  private destroyLayer(el: HTMLElement) {
    const st = this.states.get(el);
    if (st) {
      st.token++;
      this.teardown(st);
      this.states.delete(el);
    }
    el.replaceChildren();
  }

  private teardown(st: LayerState) {
    try {
      st.layer?.destroy?.();
    } catch {
      /* ignore */
    }
    st.layer = null;
    st.div = null;
  }

  private renderLayer(el: HTMLElement, pv: PageView): Promise<void> | void {
    el.style.pointerEvents = 'none';
    const src = this.app.store.sources.get(pv.page.src);
    if (!src) return;
    const st = this.state(el, keyOf(pv.page));
    if (st.gen === this.gen) return st.building || undefined; // up to date (zoom is CSS-only)
    st.gen = this.gen;
    const p: Promise<void> = this.build(el, pv, src, st).finally(() => {
      if (st.building === p) st.building = null;
    });
    st.building = p;
    return p;
  }

  private async build(el: HTMLElement, pv: PageView, src: Source, st: LayerState) {
    const token = ++st.token;
    const fields = await this.fields(src);
    if (token !== st.token) return;
    if (!fields) {
      this.teardown(st);
      el.replaceChildren();
      return;
    }
    const pdfPage = await getPdfPage(src, pv.page.index);
    const all = (await pdfPage.getAnnotations({ intent: 'display' })) as any[];
    if (token !== st.token) return;
    const isLayerType = (a: any) => a.annotationType === pdfjs.AnnotationType.WIDGET || a.annotationType === pdfjs.AnnotationType.LINK;
    const annotations = all.filter(isLayerType);
    // The canvas render puts every own-canvas annotation (sticky notes, NoRotate markup...) into the
    // canvas map instead of onto the page: such pages need the layer too, to show them.
    const ownCanvas = all.some((a) => a.hasOwnCanvas && !isLayerType(a));
    const hadFocus = !!st.div?.contains(document.activeElement);
    this.teardown(st);
    if (!annotations.length && !ownCanvas) {
      el.replaceChildren();
      return;
    }
    const viewport = pdfPage.getViewport({ scale: 1 }).clone({ dontFlip: true });
    const div = h('div', { class: 'annotationLayer forms-annot', 'data-viewer-ignore': '' });
    // Each layer is its own form owner, so the browser groups radio buttons per page view: another
    // copy of the same form (combined files, duplicated pages) never unchecks this one. Storage is
    // the source of truth across layers (see syncToggles).
    el.replaceChildren(layerForm(div, src.id));
    const linkService = makeLinkService(this.app, src);
    const storage = src.pdf.annotationStorage;
    const layer = new (pdfjs as any).AnnotationLayer({
      div,
      page: pdfPage,
      viewport,
      linkService,
      annotationStorage: storage,
      annotationCanvasMap: st.canvasMap,
      accessibilityManager: null,
      annotationEditorUIManager: null,
      structTreeLayer: null,
      commentManager: null,
    });
    st.layer = layer;
    st.div = div;
    // Buttons / links that run a ResetForm action (pdf.js resets the storage without input events).
    const resetIds = new Set(annotations.filter((a) => a.resetForm).map((a) => String(a.id)));
    this.wire(div, src, resetIds);
    try {
      await layer.render({
        viewport,
        div,
        annotations,
        page: pdfPage,
        linkService,
        annotationStorage: storage,
        renderForms: true,
        enableScripting: false,
        hasJSActions: false,
        fieldObjects: fields,
        imageResourcesPath: '',
      });
    } catch (err) {
      console.warn('[inkpad] forms: annotation layer failed', err);
    }
    if (token !== st.token) return;
    // Also covers widgets pdf.js did not render: their canvases would stay in the map.
    if (addCanvasHosts(div, all, pdfPage.view)) {
      this.showCanvasHosts(div);
      try {
        layer.refreshCanvases();
      } catch (err) {
        console.warn('[inkpad] forms: refreshCanvases failed', err);
      }
    }
    this.syncTextValues(div, storage);
    for (const a of div.querySelectorAll<HTMLAnchorElement>('a')) if (!a.title && a.getAttribute('href') === '#') a.setAttribute('aria-label', 'Link');
    if (hadFocus) div.querySelector<HTMLElement>(FIELD_SELECTOR)?.focus({ preventScroll: true });
  }

  /**
   * pdf.js shows a text field's original appearance text (`data.textContent`) until it is edited,
   * even when the storage holds another value (after import / clear, or when a page view is rebuilt).
   * Show the stored value instead; the synthetic input event also resets pdf.js's cached display text.
   */
  private syncTextValues(div: HTMLElement, storage: { getRawValue(id: string): unknown }) {
    for (const el of div.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.textWidgetAnnotation input, .textWidgetAnnotation textarea')) {
      const id = el.getAttribute('data-element-id');
      const stored = id ? (storage.getRawValue(id) as { value?: unknown } | undefined) : undefined;
      if (!stored || typeof stored.value !== 'string' || el.value === stored.value) continue;
      el.value = stored.value;
      this.syncing = true;
      try {
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } finally {
        this.syncing = false;
      }
    }
  }

  private syncing = false;

  /** Value changes, keyboard navigation. */
  private wire(div: HTMLElement, src: Source, resetIds: Set<string> = new Set()) {
    const changed = (e: Event) => {
      if (this.syncing) return;
      this.markChanged(src.id);
      const t = e.target;
      // pdf.js has already updated the storage (its listener is on the input itself).
      if (e.type === 'change' && t instanceof HTMLInputElement && (t.type === 'radio' || t.type === 'checkbox')) this.syncToggles();
    };
    div.addEventListener('input', changed);
    div.addEventListener('change', changed);
    // A PDF "Reset Form" button: pdf.js writes the defaults to storage and fires only non-bubbling
    // 'resetform' events (none for fields on pages whose layer is not built), so catch the click.
    // Capture phase: runs before pdf.js's own onclick handler on the link.
    div.addEventListener(
      'click',
      (e) => {
        if (!resetIds.size) return;
        const id = (e.target as Element | null)?.closest?.('[data-annotation-id]')?.getAttribute('data-annotation-id');
        if (!id || !resetIds.has(id)) return;
        this.markChanged(src.id);
        setTimeout(() => this.syncToggles(), 0);
      },
      true,
    );
    div.addEventListener('resetform', changed, true);
    div.addEventListener('keydown', (e) => this.onKey(e));
  }

  /** Show every built layer's check boxes and radio buttons as its source's storage holds them. */
  private syncToggles() {
    const viewer = this.app.viewer;
    if (!viewer) return;
    for (const pv of viewer.views.values()) {
      const el = pv.layers.get(LAYER_ID);
      const st = el && this.states.get(el);
      const src = this.app.store.sources.get(pv.page.src);
      if (st?.div && src) syncToggleInputs(st.div, src.pdf.annotationStorage);
    }
  }

  markChanged(srcId: string) {
    this.changed.add(srcId);
    this.app.store.markDirty();
    this.app.emit('externalChange', 'form');
  }

  capture(src: Source): StorageUpdate[] {
    const fields = this.known.get(src.id);
    if (!fields || !this.changed.has(src.id)) return [];
    return recoveryValues(fields, id => src.pdf.annotationStorage.getRawValue(id) as { value?: unknown } | undefined);
  }

  // ---------------------------------------------------------------- keyboard

  private onKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (!target || !target.matches(FIELD_SELECTOR)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      target.blur();
      this.app.viewer?.el.focus({ preventScroll: true });
      return;
    }
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    const dir = e.shiftKey ? -1 : 1;
    const next = this.pick(target, dir);
    if (next) {
      e.preventDefault();
      focusField(next);
    } else if (this.morePages(target, dir)) {
      e.preventDefault();
      void this.tabFrom(target, dir);
    }
    // Otherwise leave the form with the browser's normal Tab order.
  }

  /** Next usable field already in the DOM. */
  private pick(from: HTMLElement, dir: 1 | -1): HTMLElement | null {
    const list = this.fieldElements();
    const i = list.indexOf(from);
    if (i < 0) return null;
    for (let j = i + dir; j >= 0 && j < list.length; j += dir) if (this.usable(list[j], from)) return list[j];
    return null;
  }

  private pageIndexOf(el: HTMLElement) {
    const id = (el.closest('.pv') as HTMLElement | null)?.dataset.pageId;
    return id ? this.app.store.pageIndex(id) : -1;
  }

  /** True when a page further on (in `dir`) has form fields whose layer is not built yet. */
  private morePages(from: HTMLElement, dir: 1 | -1) {
    const pages = this.app.store.pages;
    const viewer = this.app.viewer;
    for (let i = this.pageIndexOf(from) + dir; i >= 0 && i < pages.length; i += dir) {
      if (!this.isFieldPage(pages[i])) continue;
      const el = viewer?.pageView(pages[i].id)?.layers.get(LAYER_ID);
      const st = el && this.states.get(el);
      if (!st || st.gen !== this.gen || st.building) return true;
    }
    return false;
  }

  /** Every focusable field currently in the DOM, in page order then reading order. */
  private fieldElements(): HTMLElement[] {
    const root = this.app.viewer?.pagesEl;
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLElement>(`.annotationLayer.forms-annot ${FIELD_SELECTOR.split(', ').join(', .annotationLayer.forms-annot ')}`));
  }

  private usable(el: HTMLElement, from: HTMLElement) {
    if (el.getClientRects().length === 0) return false;
    if (el.closest('section')?.style.visibility === 'hidden') return false;
    // Like the browser: one stop per radio group (of one source; pages of a group share it).
    if (el instanceof HTMLInputElement && el.type === 'radio' && from instanceof HTMLInputElement && from.type === 'radio' && el.name && el.name === from.name && srcOf(el) === srcOf(from)) return false;
    return true;
  }

  /** Move focus to the next / previous field, building the layers of further pages when needed. */
  private async tabFrom(from: HTMLElement, dir: 1 | -1) {
    const pages = this.app.store.pages;
    const viewer = this.app.viewer;
    let idx = this.pageIndexOf(from);
    // Only pages that hold fields are built (no page limit: the next field may be far away).
    while (idx >= 0) {
      idx += dir;
      const page = pages[idx];
      if (!page) break;
      if (!this.isFieldPage(page)) continue;
      const pv = viewer.pageView(page.id);
      const el = pv?.layers.get(LAYER_ID);
      if (!pv || !el) continue;
      await this.renderLayer(el, pv);
      const next = this.pick(from, dir);
      if (next) {
        focusField(next);
        return;
      }
    }
  }

  // ---------------------------------------------------------------- programmatic value changes

  /** Apply storage updates to a source (import / clear). */
  apply(src: Source, updates: StorageUpdate[]) {
    const storage = src.pdf.annotationStorage;
    // A stale formatted value (set while typing) would win over the new value: clear it.
    for (const u of updates) storage.setValue(u.id, typeof u.value === 'string' ? { value: u.value, formattedValue: null } : { value: u.value });
    if (updates.length) this.markChanged(src.id);
  }

  /** Rebuild every layer (values changed outside the layer) and re-render affected canvases. */
  refresh(srcIds: string[]) {
    this.gen++;
    const viewer = this.app.viewer;
    if (!viewer) return;
    const ids = new Set(srcIds);
    const pageIds: string[] = [];
    for (const pv of viewer.views.values()) {
      if (!ids.has(pv.page.src)) continue;
      pageIds.push(pv.id);
      const el = pv.layers.get(LAYER_ID);
      if (!el) continue;
      if (pv.visible) void this.renderLayer(el, pv);
      else if (this.states.get(el)?.div) {
        // Rebuilt when the page scrolls back into view.
        pv.layerScale = 0;
      }
    }
    viewer.rerender(pageIds);
  }

  // ---------------------------------------------------------------- field highlighting

  get highlight() {
    return this.app.settings.get<boolean>(HIGHLIGHT_KEY, true);
  }

  setHighlight(on: boolean) {
    this.app.settings.set(HIGHLIGHT_KEY, on);
    this.applyHighlight();
  }

  /** Class on <html> (styles the layers and the toggle's button) + aria-pressed on the strip button. */
  applyHighlight() {
    const on = this.highlight;
    document.documentElement.classList.toggle('forms-hl', on);
    queueMicrotask(() => {
      for (const b of document.querySelectorAll<HTMLElement>(`.strip-tool[data-tool="${HIGHLIGHT_TOOL}"]`)) b.setAttribute('aria-pressed', String(on));
    });
  }
}

const keyOf = (page: Page) => `${page.src}:${page.index}`;
const srcOf = (el: Element) => el.closest<HTMLElement>('form.forms-owner')?.dataset.src ?? '';

/** The layer's own form owner (never submits; no browser validation popups on Enter). */
export function layerForm(div: HTMLElement, srcId: string): HTMLFormElement {
  const form = h('form', { class: 'forms-owner', novalidate: true, style: 'display:contents', dataset: { src: srcId } }, div) as HTMLFormElement;
  form.addEventListener('submit', (e) => e.preventDefault());
  return form;
}

/**
 * Set check boxes and radio buttons under `root` to the stored values (unchecks first, so checking
 * a radio button never fights a stale one of its group). Inputs without a stored value are left.
 */
export function syncToggleInputs(root: ParentNode, storage: { getRawValue(id: string): unknown }) {
  const on: HTMLInputElement[] = [];
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="radio"][data-element-id], input[type="checkbox"][data-element-id]')) {
    const v = (storage.getRawValue(input.getAttribute('data-element-id')!) as { value?: unknown } | undefined)?.value;
    if (typeof v !== 'boolean') continue;
    if (v) on.push(input);
    else if (input.checked) input.checked = false;
  }
  for (const input of on) if (!input.checked) input.checked = true;
}

export interface CanvasHostBox {
  id: string;
  /** Percent of the page box, like pdf.js's own annotation sections. */
  left: number;
  top: number;
  width: number;
  height: number;
  noRotate: boolean;
}

/**
 * Own-canvas annotations (`hasOwnCanvas`) that have no element in the layer (`present` ids): sticky
 * notes, NoRotate markup, widgets pdf.js did not render. pdf.js moves each one's canvas into the
 * element with its `data-annotation-id`, so they need a host box placed where pdf.js would.
 */
export function canvasHostBoxes(all: any[], view: number[], present: Set<string>): CanvasHostBox[] {
  const out: CanvasHostBox[] = [];
  const [x0, y0, x1, y1] = view;
  const pw = x1 - x0, ph = y1 - y0;
  if (!(pw > 0 && ph > 0)) return out;
  for (const a of all) {
    if (!a?.hasOwnCanvas || a.hidden || !Array.isArray(a.rect) || a.rect.length < 4) continue;
    const id = String(a.id ?? '');
    if (!id || present.has(id)) continue;
    const [r0, r1, r2, r3] = a.rect as number[];
    const w = Math.abs(r2 - r0), hgt = Math.abs(r3 - r1);
    if (!w || !hgt) continue;
    // pdf.js _createContainer: top-left in page space, y down.
    const left = Math.min(r0, r2), top = Math.min(y1 - r1 + y0, y1 - r3 + y0);
    out.push({ id, left: (100 * (left - x0)) / pw, top: (100 * (top - y0)) / ph, width: (100 * w) / pw, height: (100 * hgt) / ph, noRotate: !!a.noRotate });
  }
  return out;
}

/** Add display-only host sections for own-canvas annotations (below the widgets, never take the pointer). */
function addCanvasHosts(div: HTMLElement, all: any[], view: number[]): number {
  const present = new Set(Array.from(div.querySelectorAll('[data-annotation-id]'), (e) => e.getAttribute('data-annotation-id') || ''));
  const subtypes = new Map(all.map((a) => [String(a.id), a.subtype]));
  const hosts = canvasHostBoxes(all, view, present).map((b) =>
    h('section', {
      class: `forms-canvas-host${b.noRotate ? ' norotate' : ''}`,
      'data-annotation-id': b.id,
      'data-subtype': subtypes.get(b.id),
      'aria-hidden': 'true',
      style: `left:${b.left}%;top:${b.top}%;width:${b.width}%;height:${b.height}%;z-index:0;pointer-events:none`,
    }),
  );
  if (hosts.length) div.prepend(...hosts);
  return hosts.length;
}

function focusField(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ------------------------------------------------------------------ links

const SAFE_URL = /^(https?:|mailto:)/i;

async function openExternal(app: App, url: string) {
  const u = String(url || '').trim();
  if (!SAFE_URL.test(u)) {
    app.ui.toast('This link type can’t be opened from InkPad.', { kind: 'warn' });
    return;
  }
  const ok = await app.ui.confirmDialog('Open link?', `This document wants to open ${u.length > 300 ? `${u.slice(0, 300)}…` : u}`, { ok: 'Open link' });
  if (ok) app.platform.openExternal(u);
}

/** Display position of an explicit destination ([ref, {name}, ...args]) on its source page. */
async function destPoint(src: Source, index: number, explicit: any[]): Promise<{ x: number; y: number } | null> {
  const kind = explicit[1]?.name;
  let px: number | null = null, py: number | null = null;
  if (kind === 'XYZ') {
    px = typeof explicit[2] === 'number' ? explicit[2] : null;
    py = typeof explicit[3] === 'number' ? explicit[3] : null;
  } else if (kind === 'FitH' || kind === 'FitBH') py = typeof explicit[2] === 'number' ? explicit[2] : null;
  else if (kind === 'FitR') {
    px = typeof explicit[2] === 'number' ? explicit[2] : null;
    py = typeof explicit[5] === 'number' ? explicit[5] : null;
  }
  if (py === null) return null;
  const page = await getPdfPage(src, index);
  const vp = page.getViewport({ scale: 1 });
  const [x, y] = vp.convertToViewportPoint(px ?? 0, py);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

export async function goToDestination(app: App, src: Source, dest: unknown) {
  let explicit: any = dest;
  if (typeof dest === 'string') explicit = await src.pdf.getDestination(dest);
  if (!Array.isArray(explicit) || !explicit.length) return;
  const ref = explicit[0];
  let index = -1;
  if (ref && typeof ref === 'object') index = await src.pdf.getPageIndex(ref);
  else if (Number.isInteger(ref)) index = ref;
  if (index < 0) return;
  const page = app.store.pages.find((p) => p.src === src.id && p.index === index);
  if (!page) {
    app.ui.toast('The link points to a page that is no longer in this document.', { kind: 'info' });
    return;
  }
  const pt = await destPoint(src, index, explicit).catch(() => null);
  if (pt) app.viewer.goToPage(page.id, { x: pt.x, y: pt.y });
  else app.viewer.goToPage(page.id);
}

/** The subset of pdf.js's PDFLinkService the AnnotationLayer uses. */
export function makeLinkService(app: App, src: Source) {
  return {
    externalLinkEnabled: true,
    eventBus: null,
    isInPresentationMode: false,
    get pagesCount() {
      return src.numPages;
    },
    get page() {
      return app.viewer ? app.viewer.currentPageIndex() + 1 : 1;
    },
    set page(_v: number) {
      /* read-only here */
    },
    get rotation() {
      return 0;
    },
    set rotation(_v: number) {
      /* read-only here */
    },
    addLinkAttributes(link: HTMLAnchorElement, url: string) {
      // Never let the webview navigate: the click is handled (and confirmed) here.
      link.href = '#';
      link.title = url;
      link.rel = 'noopener noreferrer nofollow';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void openExternal(app, url);
      });
    },
    getDestinationHash() {
      return '#';
    },
    getAnchorUrl() {
      return '#';
    },
    goToDestination(dest: unknown) {
      return goToDestination(app, src, dest).catch((err) => console.warn('[inkpad] forms: link failed', err));
    },
    goToPage(n: number) {
      const page = app.store.pages.find((p) => p.src === src.id && p.index === n - 1);
      if (page) app.viewer.goToPage(page.id);
    },
    goToXY() {},
    setHash() {},
    executeNamedAction(action: string) {
      const map: Record<string, string> = { NextPage: 'next-page', PrevPage: 'prev-page', FirstPage: 'first-page', LastPage: 'last-page', Print: 'print' };
      const id = map[action];
      if (id) void app.run(id);
    },
    executeSetOCGState() {},
    async getAttachmentContent() {
      return null;
    },
    isPageVisible() {
      return true;
    },
    isPageCached() {
      return true;
    },
  };
}
