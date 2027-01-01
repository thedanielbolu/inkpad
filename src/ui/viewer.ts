/**
 * The page viewer: continuous scrolling pages, lazy pdf.js rendering, text layer, feature page
 * layers, object rendering, selection, move/resize handles and tool dispatch.
 *
 * Coordinates: see core/types.ts. `clientToPage` converts mouse positions to page coordinates,
 * accounting for zoom and the user's page rotation.
 */
import type { App } from '../core/app';
import { Emitter } from '../core/events';
import { getPdfPage, pdfjs, withoutAnnotations } from '../core/pdf';
import type { Handle, MenuItem, ObjectType, RenderCtx, ToolEvent } from '../core/registry';
import { moveObjPoints } from '../core/store';
import type { Obj, Page, Rect } from '../core/types';
import { contextMenu, h } from '../core/ui';
import { clamp, debounce, rectFromPoints, rectsIntersect, throttleRaf, unionRects } from '../core/util';
import { TouchInput, isDirect, touchActive } from './touch';

export interface PageView {
  id: string;
  page: Page;
  /** Outer box (rotated size). */
  el: HTMLElement;
  /** Unrotated page box; CSS-rotated inside `el`. All layers live here. */
  inner: HTMLElement;
  canvas: HTMLCanvasElement;
  textLayer: HTMLElement;
  objLayer: HTMLElement;
  layers: Map<string, HTMLElement>;
  /** Current CSS px per point. */
  scale: number;
  visible: boolean;
  renderedScale: number;
  textScale: number;
  renderCtl: AbortController | null;
  layerScale: number;
  /** Goes up when the page has to look different (`rerender`). A drawing from before that is out of date. */
  look: number;
}

export interface ViewerEvents {
  page: string;
  scale: number;
  rendered: string;
  layout: void;
  /** A drag or pinch started (true) or ended (false). */
  gesture: boolean;
}

/** What a press on a page landed on. */
export interface PressTarget {
  pv: PageView;
  x: number;
  y: number;
  hit: Obj | null;
  /** Resize or endpoint handle id. */
  handle: string | null;
  objEl: HTMLElement | null;
  /** Another small item that the handle is drawn over (touch screens). A tap means that one, a drag the handle. */
  under?: Obj;
}

const GAP = 16;
const PAD = 24;
/** The page that crosses this height of the view is the current one. */
const LINE = 0.35;
/** Longest smooth scroll to expect from a browser. */
const JUMP_MS = 1500;
const MAX_CANVAS_PIXELS = 16_777_216;

/** Scale point-based geometry of an object from one box to another. */
export function scaleObjGeometry(o: Obj, from: Rect, to: Rect) {
  const sx = from.w ? to.w / from.w : 1;
  const sy = from.h ? to.h / from.h : 1;
  const map = (p: number[]) => [to.x + (p[0] - from.x) * sx, to.y + (p[1] - from.y) * sy, ...p.slice(2)];
  if (Array.isArray(o.points)) o.points = o.points.map(map);
  if (Array.isArray(o.strokes)) o.strokes = o.strokes.map((s: number[][]) => s.map(map));
  if (Array.isArray(o.rects)) o.rects = o.rects.map((r: Rect) => ({ x: to.x + (r.x - from.x) * sx, y: to.y + (r.y - from.y) * sy, w: r.w * sx, h: r.h * sy }));
  o.x = to.x;
  o.y = to.y;
  o.w = to.w;
  o.h = to.h;
}

export class Viewer extends Emitter<ViewerEvents> {
  readonly el: HTMLElement;
  readonly pagesEl: HTMLElement;
  views = new Map<string, PageView>();
  scale = 1;
  zoomMode: 'fit-width' | 'fit-page' | 'custom' = 'fit-width';
  private io: IntersectionObserver;
  private renderQueueRunning = false;
  private editor: { commit(): void } | null = null;
  private lastDown: { id: string; t: number; x: number; y: number } | null = null;
  private dragging = false;
  private dragMove: ((ev: PointerEvent) => void) | null = null;
  private dragEnd: (() => void) | null = null;
  /** The current page. Read `currentPageId` instead, which first checks whether the person has scrolled. */
  private pageId: string | null = null;
  /** How far the view is scrolled past the top of the current page, to keep the place when things move. */
  private pageOffset = 0;
  /**
   * A jump or an edit chose the current page. It stays current until the person scrolls, because turning, adding
   * or deleting pages must not hand its place to a neighbour. Otherwise it is simply the page in view.
   */
  private chosen = false;
  /** Scroll position that the current page goes with, to notice when the person scrolls. */
  private seenTop: number | null = null;
  /** A smooth jump may be on its way until then. */
  private jumpEnds = 0;
  private jumpTimer: ReturnType<typeof setTimeout> | undefined;
  /** Scale the pages were last laid out at. */
  private placedScale = 0;
  /** Another view covered this one, so the scroll position has to be put back. */
  private revealOnShow = false;
  private touch: TouchInput;

  constructor(private app: App) {
    super();
    this.pagesEl = h('div', { class: 'pv-pages' });
    this.el = h('div', { class: 'viewer', tabIndex: -1 }, this.pagesEl);
    this.io = new IntersectionObserver((entries) => this.onIntersect(entries), { root: this.el, rootMargin: '1200px 0px' });

    const st = app.store;
    st.on('doc', () => {
      this.zoomMode = 'fit-width';
      this.pagesEl.replaceChildren(); // the place in the old document means nothing in the new one
      this.pageId = this.seenTop = null;
      this.pageOffset = this.jumpEnds = 0;
      this.rebuild();
      this.el.scrollTop = 0;
      this.look();
    });
    st.on('change', (c) => {
      if (c.structure) this.rebuild();
      else if (c.pages === 'all') this.views.forEach((pv) => this.refreshObjects(pv.id));
      else if (c.pages) c.pages.forEach((id) => this.refreshObjects(id));
      if (c.meta && !c.live) this.refreshLayers();
    });
    st.on('selection', () => this.views.forEach((pv) => pv.visible && this.refreshObjects(pv.id)));
    app.on('tool', () => this.updateToolClass());
    app.on('annotations', () => this.rerender());

    new ResizeObserver(debounce(() => this.layout(), 60)).observe(this.el);
    this.el.addEventListener('scroll', throttleRaf(() => this.look()), { passive: true });
    this.el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.el.addEventListener('pointerdown', () => (this.jumpEnds = 0), true);
    this.el.addEventListener('keydown', (e) => {
      if (/^( |ArrowUp|ArrowDown|Home|End)$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) this.jumpEnds = 0;
    });
    this.pagesEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.pagesEl.addEventListener('pointermove', (e) => this.onHover(e));
    this.pagesEl.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.touch = new TouchInput(app, this);
    this.el.addEventListener('pointerdown', (e) => {
      if (e.target === this.el || e.target === this.pagesEl) {
        if (this.touch.pointerDown(e, null)) return;
        this.commitEdits();
        this.app.store.clearSelection();
      }
    });
    this.updateToolClass();
  }

  // ------------------------------------------------------------------ structure & layout

  /** Recreate page views to match the store (reuses views of unchanged pages). */
  rebuild() {
    this.look(); // while the pages are still where the person saw them
    const pages = this.app.store.pages;
    const keep = new Set(pages.map((p) => p.id));
    if (this.pageId && !keep.has(this.pageId)) {
      // The current page is going away: stay at the same spot, on the page that takes its place. That is the one
      // now at its number, or the next one that is left when pages before it went too.
      const old = Array.from(this.pagesEl.children, (el) => (el as HTMLElement).dataset.pageId!);
      const at = Math.max(0, old.indexOf(this.pageId));
      const left = old.slice(at + 1).find((id) => keep.has(id));
      const next = left ? pages.findIndex((p) => p.id === left) : pages.length - 1;
      this.pageId = pages[Math.min(at, next)]?.id ?? null;
    }
    this.chosen = true;
    for (const [id, pv] of this.views) {
      if (!keep.has(id)) {
        this.destroyView(pv);
        this.views.delete(id);
      }
    }
    const frag = document.createDocumentFragment();
    for (const page of pages) {
      let pv = this.views.get(page.id);
      if (!pv) {
        pv = this.createView(page);
        this.views.set(page.id, pv);
      } else if (pv.page !== page) {
        const rotChanged = pv.page.rotate !== page.rotate;
        pv.page = page;
        if (rotChanged) pv.renderedScale = pv.renderedScale; // rotation is CSS only
      }
      frag.append(pv.el);
    }
    this.pagesEl.replaceChildren(frag);
    this.place();
    // The page may be the same but its number can be new.
    if (this.pageId) this.emit('page', this.pageId);
  }

  /** The scroll positions at which a good part of a page is in view. */
  private inView(pv: PageView): [lowest: number, highest: number] {
    const { offsetTop, offsetHeight } = pv.el;
    const { clientHeight } = this.el;
    const part = Math.min(offsetHeight, clientHeight * LINE);
    return [offsetTop + part - clientHeight, offsetTop + offsetHeight + GAP - 1 - part];
  }

  /** After the pages got `grow` times as large, or moved: put what was at the top of the view back there. */
  private keepPlace(grow: number) {
    this.revealOnShow = false;
    const pv = this.pageId ? this.views.get(this.pageId) : undefined;
    if (!pv) {
      this.look();
      return;
    }
    const { el } = this;
    const { offsetTop } = pv.el;
    // The space above a page does not grow with it.
    const gap = pv.el.previousElementSibling ? GAP : Infinity;
    const d = this.pageOffset;
    this.pageOffset = d > 0 ? d * grow : d < -gap ? (d + gap) * grow - gap : d;
    const goal = offsetTop + this.pageOffset;
    const [lowest, highest] = this.inView(pv);
    // A page that was chosen stays current, so it has to stay in view, even if turning made it shorter. So does the
    // one that Fit Page has just fitted: with its neighbour as the current page, the next relayout would fit that one.
    const stays = this.chosen || this.zoomMode === 'fit-page';
    const to = stays ? clamp(goal, lowest, highest) : goal;
    if (Math.abs(el.scrollTop - to) >= 1) el.scrollTop = to;
    this.seenTop = el.scrollTop;
    this.jumpEnds = 0;
    // Nobody scrolled, so the page number stays too, unless another page has taken over the view.
    if (stays || (this.seenTop > lowest - 1 && this.seenTop < highest + 1)) return;
    const at = this.pageInView()!;
    this.pageOffset = goal - at.offsetTop;
    this.setPage(at.dataset.pageId!);
  }

  private createView(page: Page): PageView {
    const canvas = h('canvas', { class: 'pv-canvas' });
    canvas.width = canvas.height = 0; // The placeholder has no rendered pixels.
    const textLayer = h('div', { class: 'textLayer pv-text' });
    const objLayer = h('div', { class: 'pv-objs' });
    const inner = h('div', { class: 'pv-inner' }, canvas, textLayer, objLayer);
    const el = h('div', { class: 'pv', dataset: { pageId: page.id } }, inner);
    const pv: PageView = { id: page.id, page, el, inner, canvas, textLayer, objLayer, layers: new Map(), scale: this.scale, visible: false, renderedScale: 0, textScale: 0, renderCtl: null, layerScale: 0, look: 0 };
    textLayer.style.zIndex = '20';
    objLayer.style.zIndex = '40';
    for (const layer of this.app.registry.pageLayers) {
      const lel = h('div', { class: `pv-layer pv-layer-${layer.id}`, style: `z-index:${layer.z};pointer-events:${layer.interactive ? 'auto' : 'none'}` });
      pv.layers.set(layer.id, lel);
      inner.append(lel);
    }
    textLayer.addEventListener('pointerdown', () => {
      textLayer.classList.add('selecting');
      document.addEventListener('pointerup', () => textLayer.classList.remove('selecting'), { once: true });
    });
    this.io.observe(el);
    return pv;
  }

  private destroyView(pv: PageView) {
    this.io.unobserve(pv.el);
    pv.visible = false;
    pv.renderCtl?.abort();
    for (const layer of this.app.registry.pageLayers) {
      const lel = pv.layers.get(layer.id);
      if (lel) layer.destroy?.(lel, pv);
    }
    pv.canvas.width = pv.canvas.height = 0;
    pv.el.remove();
  }

  /** Displayed (rotated) size of a page at scale 1. */
  displaySize(page: Page) {
    const r = page.rotate % 180 !== 0;
    return { w: r ? page.h : page.w, h: r ? page.w : page.h };
  }

  private computeScale() {
    const pages = this.app.store.pages;
    if (!pages.length) return 1;
    const availW = Math.max(100, this.el.clientWidth - PAD * 2);
    const availH = Math.max(100, this.el.clientHeight - PAD * 2);
    if (this.zoomMode === 'custom') return this.scale;
    if (this.zoomMode === 'fit-page') {
      const cur = (this.pageId && this.app.store.page(this.pageId)) || pages[0];
      const d = this.displaySize(cur);
      return clamp(Math.min(availW / d.w, availH / d.h), 0.1, 8);
    }
    const maxW = Math.max(...pages.map((p) => this.displaySize(p).w));
    return clamp(Math.min(availW / maxW, 2), 0.1, 8);
  }

  /** Apply the current scale to every page view. */
  layout() {
    this.look(); // while the pages are still where the person saw them
    this.place();
  }

  private place() {
    if (!this.app.store.isOpen) {
      this.pagesEl.replaceChildren();
      return;
    }
    // While another view (Organize, Compare) covers the viewer it has no size: keep the current
    // scale and bitmaps instead of re-rendering everything at a tiny scale.
    if (this.isHidden()) {
      this.revealOnShow = true;
      return;
    }
    const next = this.computeScale();
    const changed = Math.abs(next - this.scale) > 1e-4;
    this.scale = next;
    for (const pv of this.views.values()) this.sizeView(pv);
    const grow = this.placedScale ? next / this.placedScale : 1;
    this.placedScale = next;
    this.keepPlace(grow);
    if (changed) this.emit('scale', this.scale);
    this.views.forEach((pv) => pv.visible && this.refreshObjects(pv.id));
    this.refreshLayers();
    this.scheduleRender();
    this.emit('layout');
  }

  private sizeView(pv: PageView) {
    const s = this.scale;
    const { page } = pv;
    const W = page.w * s, H = page.h * s;
    const d = this.displaySize(page);
    pv.scale = s;
    pv.el.style.width = `${d.w * s}px`;
    pv.el.style.height = `${d.h * s}px`;
    pv.el.style.marginBottom = `${GAP}px`;
    const st = pv.inner.style;
    st.width = `${W}px`;
    st.height = `${H}px`;
    st.setProperty('--scale-factor', String(s));
    st.setProperty('--total-scale-factor', String(s));
    st.setProperty('--user-unit', '1');
    st.setProperty('--scale-round-x', '1px');
    st.setProperty('--scale-round-y', '1px');
    const tf: Record<number, string> = { 0: 'none', 90: `rotate(90deg) translate(0, -${H}px)`, 180: `rotate(180deg) translate(-${W}px, -${H}px)`, 270: `rotate(270deg) translate(-${W}px, 0)` };
    st.transform = tf[page.rotate] || 'none';
  }

  // ------------------------------------------------------------------ rendering

  /** True when the viewer is not displayed (another main view is active). */
  isHidden() {
    return this.el.clientWidth === 0 || this.el.offsetParent === null;
  }

  private onIntersect(entries: IntersectionObserverEntry[]) {
    if (this.isHidden()) return;
    for (const e of entries) {
      const id = (e.target as HTMLElement).dataset.pageId!;
      const pv = this.views.get(id);
      if (!pv || pv.el !== e.target) continue;
      pv.visible = e.isIntersecting;
      if (pv.visible) {
        this.refreshObjects(pv.id);
        this.renderLayers(pv);
      } else {
        // Free memory for pages far away.
        pv.renderCtl?.abort();
        pv.canvas.width = pv.canvas.height = 0;
        pv.renderedScale = 0;
        pv.textLayer.replaceChildren();
        pv.textScale = 0;
      }
    }
    this.scheduleRender();
  }

  private scheduleRender = debounce(() => void this.runRenderQueue(), 40);

  private async runRenderQueue() {
    if (this.renderQueueRunning) return;
    this.renderQueueRunning = true;
    try {
      for (;;) {
        const center = this.el.scrollTop + this.el.clientHeight / 2;
        const todo = [...this.views.values()]
          .filter((pv) => pv.visible && (pv.renderedScale !== this.scale || pv.textScale !== this.scale))
          .sort((a, b) => Math.abs(a.el.offsetTop + a.el.offsetHeight / 2 - center) - Math.abs(b.el.offsetTop + b.el.offsetHeight / 2 - center));
        const pv = todo[0];
        if (!pv) break;
        // A closed PDF's worker may never settle an outstanding page or text request.
        // Release the queue on abort even when pdf.js cannot cancel that request.
        const ctl = new AbortController();
        pv.renderCtl = ctl;
        const cancelled = new Promise<void>((resolve) => ctl.signal.addEventListener('abort', () => resolve(), { once: true }));
        try {
          await Promise.race([this.renderView(pv, ctl.signal), cancelled]);
        } finally {
          pv.renderCtl = null;
        }
      }
    } finally {
      this.renderQueueRunning = false;
    }
  }

  private async renderView(pv: PageView, signal: AbortSignal) {
    const scale = this.scale;
    const { look } = pv;
    const stale = () => signal.aborted || this.scale !== scale;
    const src = this.app.store.source(pv.page.src);
    const page = await getPdfPage(src, pv.page.index);
    if (stale()) return;
    if (pv.renderedScale !== scale) {
      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      const base = page.getViewport({ scale: scale * dpr });
      if (base.width * base.height > MAX_CANVAS_PIXELS) dpr *= Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
      const viewport = page.getViewport({ scale: scale * dpr });
      const canvas = h('canvas', { class: 'pv-canvas' });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      let extra: Record<string, any> = {};
      for (const fn of this.app.registry.renderParams) Object.assign(extra, fn(pv) || {});
      let task: ReturnType<typeof page.render> | undefined;
      const cancel = () => task?.cancel();
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const { removedAnnotations } = this.app;
        if (removedAnnotations) extra.operationsFilter = await withoutAnnotations(src, pv.page.index, removedAnnotations);
        if (stale()) return;
        task = page.render({ canvas, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE, ...extra } as any);
        await task.promise;
        // One that is out of date by now only shows if the page is still blank, and the page is drawn again.
        const current = pv.look === look;
        if (stale() || (!current && pv.canvas.width)) {
          canvas.width = canvas.height = 0;
        } else {
          pv.canvas.replaceWith(canvas);
          pv.canvas.width = pv.canvas.height = 0;
          pv.canvas = canvas;
          if (current) pv.renderedScale = scale;
          this.emit('rendered', pv.id);
        }
      } catch (err: any) {
        canvas.width = canvas.height = 0;
        if (stale() || err?.name === 'RenderingCancelledException') return;
        console.error('[inkpad] render failed', err);
        if (pv.look === look) pv.renderedScale = scale; // do not loop forever
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    }
    if (!stale() && pv.textScale !== scale) {
      try {
        const textContent = await page.getTextContent();
        if (stale()) return;
        pv.textLayer.replaceChildren();
        const tl = new pdfjs.TextLayer({ textContentSource: textContent, container: pv.textLayer, viewport: page.getViewport({ scale }) });
        signal.addEventListener('abort', () => tl.cancel(), { once: true });
        await tl.render();
        if (stale()) return;
        pv.textLayer.append(h('div', { class: 'endOfContent' }));
      } catch (err) {
        if (stale()) return;
        console.warn('[inkpad] text layer failed', err);
      }
      pv.textScale = scale;
    }
  }

  /** Force pages to re-render their canvas (e.g. after form values change). */
  rerender(pageIds?: string[]) {
    for (const pv of this.views.values()) {
      if (pageIds && !pageIds.includes(pv.id)) continue;
      pv.renderedScale = 0;
      // Don't stop a drawing that is under way. pdf.js would read on for a moment, and the next one could lose a part of the
      // comments on the page (see `allAnnotations`).
      pv.look++;
    }
    this.scheduleRender();
  }

  /** Re-run feature page layers (all visible pages or one page). */
  refreshLayers(pageId?: string) {
    for (const pv of this.views.values()) {
      if (pageId && pv.id !== pageId) continue;
      if (pv.visible) this.renderLayers(pv, true);
    }
  }

  private renderLayers(pv: PageView, force = false) {
    if (!force && pv.layerScale === this.scale) return;
    pv.layerScale = this.scale;
    for (const layer of this.app.registry.pageLayers) {
      let lel = pv.layers.get(layer.id);
      if (!lel) {
        lel = h('div', { class: `pv-layer pv-layer-${layer.id}`, style: `z-index:${layer.z};pointer-events:${layer.interactive ? 'auto' : 'none'}` });
        pv.layers.set(layer.id, lel);
        pv.inner.append(lel);
      }
      try {
        const r = layer.render(lel, pv, this.app);
        if (r instanceof Promise) r.catch((err) => console.warn('[inkpad] layer failed', layer.id, err));
      } catch (err) {
        console.warn('[inkpad] layer failed', layer.id, err);
      }
    }
  }

  // ------------------------------------------------------------------ objects

  /** Re-render the objects of one page. */
  refreshObjects(pageId: string) {
    const pv = this.views.get(pageId);
    if (!pv) return;
    const page = this.app.store.page(pageId);
    if (!page) return;
    pv.page = page;
    if (!pv.visible) return;
    const s = this.scale;
    const sel = new Set(this.app.store.selection);
    // Keep an element that is being edited in place (contenteditable with focus).
    const active = document.activeElement as HTMLElement | null;
    const editingEl = active && pv.objLayer.contains(active) && active.isContentEditable ? (active.closest('.obj') as HTMLElement | null) : null;
    const frag = document.createDocumentFragment();
    for (const o of page.objs) {
      if (editingEl && editingEl.dataset.id === o.id) {
        this.position(editingEl, o, s);
        frag.append(editingEl);
        continue;
      }
      frag.append(this.renderObj(pv, o, sel.has(o.id), sel.size === 1));
    }
    const marquee = pv.objLayer.querySelector('.pv-marquee');
    pv.objLayer.replaceChildren(frag);
    if (marquee) pv.objLayer.append(marquee);
    // Auto-size pass (measure after attach).
    for (const o of page.objs) {
      const type = this.app.registry.objectTypes.get(o.type);
      if (!type?.autoSize) continue;
      const el = pv.objLayer.querySelector<HTMLElement>(`.obj[data-id="${o.id}"]`);
      if (!el) continue;
      const w = el.offsetWidth / s, hgt = el.offsetHeight / s;
      if (Math.abs(w - o.w) > 0.5 || Math.abs(hgt - o.h) > 0.5) {
        o.w = w;
        o.h = hgt;
      }
    }
  }

  /** Re-render one object in place (cheap; used while dragging handles). */
  refreshObject(id: string) {
    const f = this.app.store.find(id);
    if (!f) return;
    const pv = this.views.get(f.page.id);
    const old = pv?.objLayer.querySelector<HTMLElement>(`.obj[data-id="${id}"]`);
    if (!pv || !old) return;
    const sel = this.app.store.selection;
    old.replaceWith(this.renderObj(pv, f.obj, sel.includes(id), sel.length === 1));
  }

  private position(el: HTMLElement, o: Obj, s: number) {
    el.style.left = `${o.x * s}px`;
    el.style.top = `${o.y * s}px`;
    el.style.width = `${o.w * s}px`;
    el.style.height = `${o.h * s}px`;
  }

  private renderObj(pv: PageView, o: Obj, selected: boolean, single: boolean): HTMLElement {
    const s = this.scale;
    const type = this.app.registry.objectTypes.get(o.type);
    const el = h('div', { class: `obj obj-${o.type}${selected ? ' selected' : ''}${o.locked ? ' locked' : ''}`, dataset: { id: o.id } });
    this.position(el, o, s);
    if (o.opacity !== undefined && o.opacity < 1) el.style.opacity = String(o.opacity);
    if (!type) {
      el.classList.add('obj-unknown');
      el.title = `Unknown object (${o.type})`;
      return el;
    }
    if (type.autoSize) {
      el.style.width = '';
      el.style.height = '';
    }
    const ctx: RenderCtx = { app: this.app, page: pv.page, pv, scale: s, selected };
    try {
      type.render(o, el, ctx);
    } catch (err) {
      console.error('[inkpad] render of object failed', o, err);
      el.classList.add('obj-unknown');
    }
    if (selected && single && !o.locked) this.addHandles(el, o, type, s);
    return el;
  }

  private addHandles(el: HTMLElement, o: Obj, type: ObjectType, s: number) {
    const own = type.handles?.(o);
    if (!own && (type.resizable === false || type.autoSize)) return;
    // Touch screens give handles more room, and on a small item they would leave nothing to drag. So say which
    // way each one points from the middle, and when neighbours are close together: touch.css moves them outward.
    const out = (fx: number, fy: number) => `--ox:${clamp(fx * 2 - 1, -1, 1)};--oy:${clamp(fy * 2 - 1, -1, 1)}`;
    const spots = own ?? [{ x: o.x, y: o.y }, { x: o.x + o.w, y: o.y }, { x: o.x, y: o.y + o.h }];
    let gap = Infinity;
    for (const a of spots) for (const b of spots) if (a !== b) gap = Math.min(gap, Math.hypot(a.x - b.x, a.y - b.y) * s);
    if (gap < 90) el.classList.add(gap < 44 ? 'obj-tiny' : 'obj-compact');
    if (own) {
      for (const hd of own) {
        const dir = out(o.w > 2 ? (hd.x - o.x) / o.w : 0.5, o.h > 2 ? (hd.y - o.y) / o.h : 0.5);
        el.append(h('div', { class: 'pv-handle pv-handle-point', dataset: { handle: hd.id }, style: `left:${(hd.x - o.x) * s}px;top:${(hd.y - o.y) * s}px;cursor:${hd.cursor || 'move'};${dir}` }));
      }
      return;
    }
    const pos: [string, number, number, string][] = [
      ['nw', 0, 0, 'nwse-resize'], ['n', 0.5, 0, 'ns-resize'], ['ne', 1, 0, 'nesw-resize'], ['e', 1, 0.5, 'ew-resize'],
      ['se', 1, 1, 'nwse-resize'], ['s', 0.5, 1, 'ns-resize'], ['sw', 0, 1, 'nesw-resize'], ['w', 0, 0.5, 'ew-resize'],
    ];
    for (const [id, fx, fy, cursor] of pos) {
      if (type.resizable === 'aspect' && fx === 0.5) continue;
      if (type.resizable === 'aspect' && fy === 0.5) continue;
      el.append(h('div', { class: 'pv-handle', dataset: { handle: id }, style: `left:${fx * 100}%;top:${fy * 100}%;cursor:${cursor};${out(fx, fy)}` }));
    }
  }

  // ------------------------------------------------------------------ coordinates

  /** Client (mouse) coordinates -> page coordinates (scale 1, display space). */
  clientToPage(pv: PageView, cx: number, cy: number) {
    const r = pv.el.getBoundingClientRect();
    const dx = cx - r.left, dy = cy - r.top;
    const s = this.scale;
    const W = pv.page.w * s, H = pv.page.h * s;
    let ix = dx, iy = dy;
    switch (pv.page.rotate) {
      case 90: ix = dy; iy = H - dx; break;
      case 180: ix = W - dx; iy = H - dy; break;
      case 270: ix = W - dy; iy = dx; break;
    }
    return { x: ix / s, y: iy / s };
  }

  /** Page coordinates -> client coordinates. */
  pageToClient(pv: PageView, x: number, y: number) {
    const r = pv.el.getBoundingClientRect();
    const s = this.scale;
    const W = pv.page.w * s, H = pv.page.h * s;
    const ix = x * s, iy = y * s;
    let dx = ix, dy = iy;
    switch (pv.page.rotate) {
      case 90: dx = H - iy; dy = ix; break;
      case 180: dx = W - ix; dy = H - iy; break;
      case 270: dx = iy; dy = W - ix; break;
    }
    return { x: r.left + dx, y: r.top + dy };
  }

  pageView(id: string) {
    return this.views.get(id);
  }

  /** Page view and page coordinates under a client point. */
  pageAt(cx: number, cy: number): { pv: PageView; x: number; y: number } | null {
    const el = document.elementFromPoint(cx, cy)?.closest('.pv') as HTMLElement | null;
    const pv = el ? this.views.get(el.dataset.pageId!) : undefined;
    if (!pv) return null;
    return { pv, ...this.clientToPage(pv, cx, cy) };
  }

  // ------------------------------------------------------------------ navigation & zoom

  /** The page being read: the one that a jump or a change chose, or else the one in view. */
  get currentPageId(): string | null {
    this.look();
    return this.pageId;
  }

  currentPageIndex() {
    const id = this.currentPageId;
    return id ? this.app.store.pageIndex(id) : 0;
  }

  /**
   * Work out the current page when the person has scrolled. Scroll events come late while the browser is busy, so
   * whoever is about to use the page, or to move the pages, looks first.
   */
  private look() {
    // While another view covers this one nothing has a position, and right after that the old one is yet to be put back.
    if (this.revealOnShow || this.isHidden()) return;
    const { scrollTop, scrollHeight, clientHeight } = this.el;
    if (this.pageId && this.seenTop !== null) {
      // When the view grows at the end of the document, the browser moves it up. Nobody scrolled.
      const there = Math.abs(scrollTop - Math.min(this.seenTop, scrollHeight - clientHeight)) < 2;
      if (there) this.jumpEnds = 0;
      if (there || performance.now() < this.jumpEnds) return;
    }
    const at = this.pageInView();
    this.chosen = false;
    this.seenTop = at ? scrollTop : null;
    this.pageOffset = at ? scrollTop - at.offsetTop : 0;
    this.setPage(at?.dataset.pageId ?? null);
  }

  /** The page a third of the way down the view. Goes by the screen: the store can already be ahead of it. */
  private pageInView(): HTMLElement | undefined {
    const { scrollTop, clientHeight, scrollHeight } = this.el;
    const pages = this.pagesEl.children as HTMLCollectionOf<HTMLElement>;
    const last = pages.length - 1;
    // The first and last pages can be too short to get there.
    if (scrollTop <= 0) return pages[0];
    if (scrollTop >= scrollHeight - clientHeight - 1) return pages[last];
    // Halve the range each time: this runs on every scroll, and a document can have thousands of pages.
    let lo = 0, hi = last;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pages[mid].offsetTop > scrollTop + clientHeight * LINE) hi = mid - 1;
      else lo = mid;
    }
    return pages[lo];
  }

  private setPage(id: string | null) {
    if (id === this.pageId) return;
    this.pageId = id;
    if (id && this.app.store.page(id)) this.emit('page', id);
  }

  /** Scroll to a page (by id or 0-based index), optionally to a y position in page coordinates. */
  goToPage(target: string | number, o: { y?: number; x?: number; instant?: boolean } = {}) {
    const page = typeof target === 'number' ? this.app.store.pages[clamp(target, 0, this.app.store.pages.length - 1)] : this.app.store.page(target);
    if (!page) return;
    const pv = this.views.get(page.id);
    if (!pv) return;
    let top = pv.el.offsetTop - PAD / 2;
    if (o.y !== undefined) {
      const c = this.pageToClient(pv, o.x ?? 0, o.y);
      const r = pv.el.getBoundingClientRect();
      top = pv.el.offsetTop + (c.y - r.top) - this.el.clientHeight * 0.25;
      // At the foot of a page, leave enough of that page in view for it to stay the current one.
      if (!this.isHidden()) top = Math.min(top, this.inView(pv)[1]);
    }
    this.pageId = page.id;
    this.pageOffset = top - pv.el.offsetTop;
    this.chosen = true;
    // Nothing can scroll while another view covers this one: go there when it is shown again.
    if (this.isHidden()) this.revealOnShow = true;
    else {
      this.seenTop = clamp(top, 0, Math.max(0, this.el.scrollHeight - this.el.clientHeight));
      this.jumpEnds = o.instant ? 0 : performance.now() + JUMP_MS;
      clearTimeout(this.jumpTimer);
      // If something else stopped the jump half way, go by where it stopped.
      if (!o.instant) this.jumpTimer = setTimeout(() => this.look(), JUMP_MS + 20);
      this.el.scrollTo({ top: Math.max(0, top), behavior: o.instant ? 'instant' : 'smooth' } as ScrollToOptions);
    }
    this.emit('page', page.id);
  }

  /** Scroll so a rect on a page is in view and flash it. */
  revealRect(pageId: string, r: Rect, flash = true) {
    this.goToPage(pageId, { y: r.y, x: r.x });
    if (flash) setTimeout(() => this.flash(pageId, r), 250);
  }

  /** Briefly highlight an area. */
  flash(pageId: string, r: Rect) {
    const pv = this.views.get(pageId);
    if (!pv) return;
    const s = this.scale;
    const f = h('div', { class: 'pv-flash', style: `left:${r.x * s - 3}px;top:${r.y * s - 3}px;width:${r.w * s + 6}px;height:${r.h * s + 6}px` });
    pv.inner.append(f);
    setTimeout(() => f.remove(), 1200);
  }

  setZoom(z: 'fit-width' | 'fit-page' | number, anchor?: { cx: number; cy: number }) {
    const before = anchor ? this.pageAt(anchor.cx, anchor.cy) : null;
    if (typeof z === 'number') {
      this.zoomMode = 'custom';
      this.scale = clamp(z, 0.1, 8);
    } else this.zoomMode = z;
    this.layout(); // stays at the same spot on the current page
    if (before && anchor) {
      const after = this.pageToClient(before.pv, before.x, before.y);
      this.el.scrollTop += after.y - anchor.cy;
      this.el.scrollLeft += after.x - anchor.cx;
      this.look();
    }
  }

  /** Set the zoom so the page point under (x, y) ends up under (toX, toY). Works between pages too. */
  zoomAt(z: number, x: number, y: number, toX = x, toY = y) {
    let pv: PageView | null = null;
    let best = Infinity;
    for (const v of this.views.values()) {
      const r = v.el.getBoundingClientRect();
      const d = Math.max(r.top - y, y - r.bottom, 0);
      if (d < best) [pv, best] = [v, d];
      if (!d) break;
    }
    const before = pv && this.clientToPage(pv, x, y);
    this.zoomMode = 'custom';
    this.scale = clamp(z, 0.1, 8);
    this.layout();
    if (!pv || !before) return;
    const after = this.pageToClient(pv, before.x, before.y);
    this.el.scrollTop += after.y - toY;
    this.el.scrollLeft += after.x - toX;
    this.look();
  }

  zoomBy(factor: number, anchor?: { cx: number; cy: number }) {
    this.setZoom(this.scale * factor, anchor);
  }

  private onWheel(e: WheelEvent) {
    this.jumpEnds = 0;
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
    this.zoomBy(factor, { cx: e.clientX, cy: e.clientY });
  }

  // ------------------------------------------------------------------ editing helpers

  /** An in-place editor (e.g. text editing) registers here so saves/clicks can commit it. */
  setEditor(editor: { commit(): void } | null) {
    this.editor = editor;
  }

  get isEditing() {
    return !!this.editor;
  }

  /** Commit any in-place edit in progress. */
  commitEdits() {
    const e = this.editor;
    this.editor = null;
    try {
      e?.commit();
    } catch (err) {
      console.error('[inkpad] commit edit failed', err);
    }
  }

  private updateToolClass() {
    const t = this.app.tool();
    this.el.classList.toggle('text-select', !!t?.textSelect);
    this.el.classList.toggle('hand', t?.id === 'hand');
    this.el.style.setProperty('--tool-cursor', t?.cursor || (t?.id === 'select' ? 'default' : 'crosshair'));
    this.el.dataset.tool = t?.id || '';
  }

  // ------------------------------------------------------------------ pointer handling

  /** Track a pointer drag in page coordinates of `pv`. */
  trackDrag(pv: PageView, start: PointerEvent, onMove: (x: number, y: number, ev: PointerEvent) => void, onUp?: (x: number, y: number, ev: PointerEvent) => void) {
    this.dragging = true;
    this.emit('gesture', true);
    const id = start.pointerId;
    let last = start;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      last = ev;
      const p = this.clientToPage(pv, ev.clientX, ev.clientY);
      onMove(p.x, p.y, ev);
    };
    this.dragMove = move;
    this.dragEnd = () => up(last);
    // A finger's events stay with the element it landed on. Redrawing can remove that element mid-drag, so
    // send them to the viewer instead.
    if (isDirect(start)) {
      try {
        this.el.setPointerCapture(id);
      } catch {
        /* the finger is already up */
      }
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      this.dragging = false;
      this.dragMove = this.dragEnd = null;
      const p = this.clientToPage(pv, ev.clientX, ev.clientY);
      onUp?.(p.x, p.y, ev);
      this.emit('gesture', false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  /**
   * Every point a move went through, in page coordinates. Browsers send one move a frame, and Safari on iPad far
   * fewer, with the points in between packed inside it. A drawing needs them all. Except from a mouse: on Windows those
   * are whole pixels, a step apart, and would turn a smooth line into a staircase.
   */
  trail(pv: PageView, move: PointerEvent): { x: number; y: number; ev: PointerEvent }[] {
    const all = (move.pointerType !== 'mouse' && move.getCoalescedEvents?.()) || [];
    return (all.length ? all : [move]).map((ev) => ({ ...this.clientToPage(pv, ev.clientX, ev.clientY), ev }));
  }

  get isDragging() {
    return this.dragging;
  }

  /** Feed a held-back move to the drag in progress (see TouchInput). */
  replayDrag(ev: PointerEvent) {
    this.dragMove?.(ev);
  }

  /** Finish a drag whose last event never came (the app was switched, or the screen locked). */
  endDrag() {
    this.dragEnd?.();
  }

  private hitTest(objs: Obj[], x: number, y: number): Obj | null {
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i];
      const type = this.app.registry.objectTypes.get(o.type);
      const inBox = x >= o.x - 2 && x <= o.x + o.w + 2 && y >= o.y - 2 && y <= o.y + o.h + 2;
      if (type?.hitTest ? type.hitTest(o, x, y) : inBox) return o;
    }
    return null;
  }

  /** Can the item be dragged? Highlights stay on their text. */
  canMove(o: Obj): boolean {
    return !o.locked && this.app.registry.objectTypes.get(o.type)?.movable !== false;
  }

  /** Items that are hard to hit with a finger. Not highlights: they are wide, and the text beside them is wanted too. */
  private smallItems(page: Page): Obj[] {
    return page.objs.filter((o) => Math.min(o.w, o.h) * this.scale < 44 && this.app.registry.objectTypes.get(o.type)?.movable !== false);
  }

  /** A fingertip covers more than a point: when it just misses a small item or a thin line, look a little way around it. */
  private hitNear(page: Page, x: number, y: number): Obj | null {
    const hit = this.hitTest(page.objs, x, y);
    if (hit) return hit;
    const small = this.smallItems(page);
    // A drawn box or a pen drawing can be large, but only its line can be hit. Types like that test for it themselves.
    const near = page.objs.filter((o) => {
      const type = this.app.registry.objectTypes.get(o.type);
      return small.includes(o) || (!!type?.hitTest && type.movable !== false);
    });
    for (let i = 0; near.length && i < 16; i++) {
      const r = (i < 8 ? 6 : 12) / this.scale, a = (i * Math.PI) / 4;
      const o = this.hitTest(near, x + Math.cos(a) * r, y + Math.sin(a) * r);
      if (o) return o;
    }
    return null;
  }

  /** What a press lands on: the item, and its handle if it is on one. `near` allows for a finger that just misses. */
  private pick(pv: PageView, ev: MouseEvent, near: boolean): PressTarget {
    const target = ev.target as HTMLElement;
    const { x, y } = this.clientToPage(pv, ev.clientX, ev.clientY);
    const objEl = target.closest<HTMLElement>('.obj');
    const handle = target.closest<HTMLElement>('[data-handle]');
    let under: Obj | undefined;
    if (handle && touchActive()) {
      const other = this.hitTest(this.smallItems(pv.page), x, y);
      if (other && other.id !== objEl?.dataset.id) under = other;
      // On touch screens a handle reaches further than what is drawn. A small item right there comes first.
      const r = handle.getBoundingClientRect();
      const drawn = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      if (under && !drawn) return { pv, x, y, hit: under, handle: null, objEl: null };
    }
    const hit = objEl ? this.app.store.obj(objEl.dataset.id!) || null : near ? this.hitNear(pv.page, x, y) : this.hitTest(pv.page.objs, x, y);
    return { pv, x, y, hit, handle: (hit && handle?.dataset.handle) || null, objEl, under };
  }

  private onHover(e: PointerEvent) {
    if (this.dragging || e.buttons || e.pointerType === 'touch') return;
    const tool = this.app.tool();
    if (!tool?.pointerHover) return;
    const pvEl = (e.target as HTMLElement).closest('.pv') as HTMLElement | null;
    const pv = pvEl && this.views.get(pvEl.dataset.pageId!);
    if (!pv) return;
    const { x, y } = this.clientToPage(pv, e.clientX, e.clientY);
    tool.pointerHover({ app: this.app, page: pv.page, pv, x, y, ev: e, hit: this.hitTest(pv.page.objs, x, y) });
  }

  private onPointerDown(ev: PointerEvent) {
    if (ev.button !== 0) return;
    const target = ev.target as HTMLElement;
    if (target.closest('[data-viewer-ignore]')) return;
    if (target.isContentEditable || target.closest('input,textarea,select,button,a[href]')) return;
    const pvEl = target.closest('.pv') as HTMLElement | null;
    const pv = pvEl ? this.views.get(pvEl.dataset.pageId!) : undefined;
    if (!pv) return;
    const at = this.pick(pv, ev, ev.pointerType === 'touch' && this.app.tool()?.id === 'select');
    if (!this.touch.pointerDown(ev, at)) this.press(ev, at);
  }

  /**
   * Use the active tool at a point, or select, move and resize. Touch input calls this once it knows the
   * gesture, with `drag` set when the finger is already moving, so a tap and then a drag is no double tap.
   */
  press(ev: PointerEvent, { pv, x, y, hit, handle, objEl }: PressTarget, drag = false) {
    const store = this.app.store;
    const tool = this.app.tool();

    // Finish an in-place edit when clicking elsewhere.
    if (this.editor && !(objEl && objEl.contains(document.activeElement))) this.commitEdits();

    if (handle && hit) {
      ev.preventDefault();
      this.startHandleDrag(pv, ev, hit, handle);
      return;
    }
    if (tool && tool.id !== 'select' && tool.id !== 'hand' && tool.pointerDown) {
      const tev: ToolEvent = { app: this.app, page: pv.page, pv, x, y, ev, hit, drag: (m, u) => this.trackDrag(pv, ev, m, u) };
      let handled: boolean | void = false;
      try {
        handled = tool.pointerDown(tev);
      } catch (err) {
        this.app.reportError('Tool failed', err);
        handled = true;
      }
      if (handled) {
        ev.preventDefault();
        return;
      }
    }
    if (tool?.id === 'hand') {
      ev.preventDefault();
      this.startPan(ev);
      return;
    }
    if (tool?.textSelect && !hit) return; // native text selection
    if (hit) {
      ev.preventDefault();
      this.el.focus({ preventScroll: true });
      const now = performance.now();
      const dbl = !drag && this.lastDown && this.lastDown.id === hit.id && now - this.lastDown.t < 450 && Math.hypot(ev.clientX - this.lastDown.x, ev.clientY - this.lastDown.y) < (isDirect(ev) ? 30 : 6);
      this.lastDown = drag ? null : { id: hit.id, t: now, x: ev.clientX, y: ev.clientY };
      if (ev.shiftKey || ev.metaKey) {
        store.toggleSelect(hit.id);
        return;
      }
      if (!store.selection.includes(hit.id)) store.select([hit.id]);
      if (dbl) {
        this.lastDown = null;
        if (this.openEditor(pv, hit)) return;
      }
      if (!hit.locked) this.startMove(pv, ev, x, y);
      return;
    }
    // Empty area: marquee selection.
    ev.preventDefault();
    this.el.focus({ preventScroll: true });
    if (!ev.shiftKey) store.clearSelection();
    this.startMarquee(pv, ev, x, y);
  }

  /** Open an object's own editor, as a double click does. */
  private openEditor(pv: PageView, o: Obj): boolean {
    const type = this.app.registry.objectTypes.get(o.type);
    const el = pv.objLayer.querySelector<HTMLElement>(`.obj[data-id="${o.id}"]`);
    if (!type?.onDoubleClick || !el || o.locked) return false;
    type.onDoubleClick(o, el, { app: this.app, page: pv.page, pv, scale: this.scale, selected: true });
    return true;
  }

  /** Edit the single selected object (touch selection bar). */
  editSelection() {
    const f = this.app.store.selection.length === 1 ? this.app.store.find(this.app.store.selection[0]) : null;
    const pv = f && this.views.get(f.page.id);
    if (f && pv) this.openEditor(pv, f.obj);
  }

  private startPan(ev: PointerEvent) {
    const sx = ev.clientX, sy = ev.clientY, st = this.el.scrollTop, sl = this.el.scrollLeft;
    this.el.classList.add('panning');
    const move = (e: PointerEvent) => {
      this.el.scrollTop = st - (e.clientY - sy);
      this.el.scrollLeft = sl - (e.clientX - sx);
    };
    const up = () => {
      this.el.classList.remove('panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  private startMove(pv: PageView, ev: PointerEvent, x0: number, y0: number) {
    const store = this.app.store;
    const ids = store.selection.filter((id) => pv.page.objs.some((o) => o.id === id && this.canMove(o)));
    if (!ids.length) return;
    const before = store.checkpoint();
    const objs = ids.map((id) => store.obj(id)!);
    const orig = objs.map((o) => structuredClone(o));
    let moved = false;
    this.trackDrag(pv, ev, (x, y, e) => {
      let dx = x - x0, dy = y - y0;
      if (!moved && Math.hypot(dx * this.scale, dy * this.scale) < 3) return;
      moved = true;
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      objs.forEach((o, i) => {
        const b = orig[i];
        o.x = b.x + dx;
        o.y = b.y + dy;
        if (b.points) o.points = structuredClone(b.points);
        if (b.strokes) o.strokes = structuredClone(b.strokes);
        if (b.rects) o.rects = structuredClone(b.rects);
        moveObjPoints(o, dx, dy);
        const el = pv.objLayer.querySelector<HTMLElement>(`.obj[data-id="${o.id}"]`);
        if (el) {
          el.style.left = `${o.x * this.scale}px`;
          el.style.top = `${o.y * this.scale}px`;
        }
      });
    }, () => {
      if (moved) store.commit(before, 'Move', { pages: [pv.id] });
    });
  }

  private startHandleDrag(pv: PageView, ev: PointerEvent, o: Obj, handle: string) {
    const store = this.app.store;
    const type = this.app.registry.objectTypes.get(o.type);
    const before = store.checkpoint();
    const orig = structuredClone(o);
    const from: Rect = { x: o.x, y: o.y, w: o.w, h: o.h };
    // A finger can land well beside the handle, and small items have theirs further out on touch screens, for a
    // trackpad as well. Go by how far the pointer moves, or the item would jump to it.
    const off = { x: 0, y: 0 };
    if (isDirect(ev) || touchActive()) {
      const p = this.clientToPage(pv, ev.clientX, ev.clientY);
      const at = type?.handles?.(o).find((hd) => hd.id === handle);
      off.x = p.x - (at?.x ?? (handle.includes('w') ? o.x : handle.includes('e') ? o.x + o.w : p.x));
      off.y = p.y - (at?.y ?? (handle.includes('n') ? o.y : handle.includes('s') ? o.y + o.h : p.y));
    }
    this.trackDrag(pv, ev, (px, py, e) => {
      const x = px - off.x, y = py - off.y;
      if (type?.onHandleDrag) {
        type.onHandleDrag(o, handle, x, y, e);
      } else {
        let { x: L, y: T } = from;
        let R = from.x + from.w, B = from.y + from.h;
        if (handle.includes('w')) L = x;
        if (handle.includes('e')) R = x;
        if (handle.includes('n')) T = y;
        if (handle.includes('s')) B = y;
        let r = rectFromPoints(L, T, R, B);
        const keep = type?.resizable === 'aspect' || e.shiftKey;
        if (keep && from.w > 0 && from.h > 0) {
          const ratio = from.w / from.h;
          if (r.w / r.h > ratio) r.w = r.h * ratio;
          else r.h = r.w / ratio;
          if (handle.includes('w')) r.x = R - r.w;
          if (handle.includes('n')) r.y = B - r.h;
        }
        r = { x: r.x, y: r.y, w: Math.max(4, r.w), h: Math.max(4, r.h) };
        const copy = structuredClone(orig);
        scaleObjGeometry(copy, from, r);
        Object.assign(o, { x: copy.x, y: copy.y, w: copy.w, h: copy.h });
        if (copy.points) o.points = copy.points;
        if (copy.strokes) o.strokes = copy.strokes;
        if (copy.rects) o.rects = copy.rects;
      }
      this.refreshObject(o.id);
    }, () => store.commit(before, 'Resize', { pages: [pv.id] }));
  }

  private startMarquee(pv: PageView, ev: PointerEvent, x0: number, y0: number) {
    const s = this.scale;
    const box = h('div', { class: 'pv-marquee' });
    let shown = false;
    const base = ev.shiftKey ? [...this.app.store.selection] : [];
    this.trackDrag(pv, ev, (x, y) => {
      const r = rectFromPoints(x0, y0, x, y);
      if (!shown && r.w * s + r.h * s > 6) {
        shown = true;
        pv.objLayer.append(box);
      }
      if (!shown) return;
      Object.assign(box.style, { left: `${r.x * s}px`, top: `${r.y * s}px`, width: `${r.w * s}px`, height: `${r.h * s}px` });
    }, (x, y) => {
      box.remove();
      if (!shown) return;
      const r = rectFromPoints(x0, y0, x, y);
      const ids = pv.page.objs.filter((o) => rectsIntersect(r, { x: o.x, y: o.y, w: Math.max(o.w, 1), h: Math.max(o.h, 1) })).map((o) => o.id);
      this.app.store.select([...new Set([...base, ...ids])]);
    });
  }

  // ------------------------------------------------------------------ context menu

  private onContextMenu(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest('[data-viewer-ignore]') || target.isContentEditable) return;
    const pvEl = target.closest('.pv') as HTMLElement | null;
    const pv = pvEl ? this.views.get(pvEl.dataset.pageId!) : undefined;
    if (!pv) return;
    // Let the browser handle selected text (Copy).
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && this.textLayers(pv).some(layer => layer.contains(sel.anchorNode))) return;
    // Touching and holding text selects it. Our own long press is not trusted, a browser's says 'touch'.
    const held = !e.isTrusted || (e as PointerEvent).pointerType === 'touch';
    if (held && this.app.tool()?.textSelect && this.isTextTarget(pv, target)) return;
    e.preventDefault();
    const store = this.app.store;
    const { x, y, hit: on, under } = this.pick(pv, e, held && this.app.tool()?.id === 'select');
    const hit = (held && under) || on;
    if (hit) {
      if (!store.selection.includes(hit.id)) store.select([hit.id]);
      contextMenu(e.clientX, e.clientY, this.objectItems(hit));
      return;
    }
    const items: MenuItem[] = [];
    if (this.app.clipboard?.length) items.push({ label: 'Paste', shortcut: 'Mod+V', run: () => this.paste(pv.id, x, y) });
    items.push(
      { label: 'Rotate Page Right', run: () => store.rotatePages([pv.id], 90) },
      { label: 'Rotate Page Left', run: () => store.rotatePages([pv.id], -90) },
    );
    const extra = this.app.registry.pageMenu.flatMap((fn) => fn(pv.page, x, y, this.app));
    if (extra.length) items.push('-', ...extra);
    contextMenu(e.clientX, e.clientY, items);
  }

  /** The selection's context menu at a client point (touch selection bar). */
  selectionMenu(x: number, y: number) {
    const o = this.app.store.selectedObjs()[0];
    if (o) contextMenu(x, y, this.objectItems(o));
  }

  /** Menu for the selected objects; `hit` is the one that was pressed. */
  private objectItems(hit: Obj): MenuItem[] {
    const store = this.app.store;
    const objs = store.selectedObjs();
    const type = this.app.registry.objectTypes.get(hit.type);
    const items: MenuItem[] = [
      { label: 'Copy', shortcut: 'Mod+C', run: () => this.copySelection() },
      { label: 'Duplicate', shortcut: 'Mod+D', run: () => store.duplicateObjs(store.selection) },
      '-',
      { label: 'Bring to Front', run: () => store.reorderObj(hit.id, 'front') },
      { label: 'Send to Back', run: () => store.reorderObj(hit.id, 'back') },
      { label: hit.locked ? 'Unlock' : 'Lock', run: () => store.updateObjs(store.selection, (o) => (o.locked = !hit.locked), hit.locked ? 'Unlock' : 'Lock') },
    ];
    const extra = [...(type?.contextItems?.(hit, this.app) || []), ...this.app.registry.objectMenu.flatMap((fn) => fn(objs, this.app))];
    if (extra.length) items.push('-', ...extra);
    items.push('-', { label: 'Delete', shortcut: 'Delete', danger: true, run: () => store.removeObjs(store.selection) });
    return items;
  }

  // ------------------------------------------------------------------ clipboard & keyboard actions

  copySelection() {
    const objs = this.app.store.selectedObjs();
    if (objs.length) this.app.clipboard = structuredClone(objs);
    return objs.length > 0;
  }

  /** Paste clipboard objects onto a page (at x,y when given, else offset in place). */
  paste(pageId = this.currentPageId!, x?: number, y?: number) {
    const clip = this.app.clipboard;
    if (!clip?.length || !pageId) return;
    const box = unionRects(clip);
    const dx = x !== undefined ? x - box.x : 12;
    const dy = y !== undefined ? y - box.y : 12;
    this.app.store.pasteObjs(pageId, clip, dx, dy);
    this.app.clipboard = clip.map((o) => ({ ...o, x: o.x + 12, y: o.y + 12 }));
  }

  /** Select every object on the current page. */
  selectAll() {
    const page = this.currentPageId && this.app.store.page(this.currentPageId);
    if (page) this.app.store.select(page.objs.map((o) => o.id));
  }

  /** Move the selection by dx,dy points (arrow keys). */
  nudge(dx: number, dy: number) {
    const ids = this.app.store.selectedObjs().filter((o) => !o.locked).map((o) => o.id);
    if (ids.length) this.app.store.moveObjs(ids, dx, dy);
  }

  /** Bounding box of the selection, in page coordinates. */
  selectionBox(): { pageId: string; rect: Rect } | null {
    const objs = this.app.store.selectedObjs();
    if (!objs.length) return null;
    const f = this.app.store.find(objs[0].id)!;
    return { pageId: f.page.id, rect: unionRects(objs) };
  }

  private textLayers(pv: PageView) {
    const layers = [pv.textLayer];
    for (const layer of this.app.registry.pageLayers) {
      const el = layer.selectableText && pv.layers.get(layer.id);
      if (el && !el.hidden) layers.push(el);
    }
    return layers;
  }

  /** Let native text selection handle drags on glyphs in any selectable page layer. */
  isTextTarget(pv: PageView, target: EventTarget | null): boolean {
    return target instanceof HTMLElement && !target.classList.contains('endOfContent')
      && this.textLayers(pv).some(layer => layer !== target && layer.contains(target));
  }

  /** True for a text node in the selectable text of any page. */
  isTextNode(node: Node): boolean {
    const pv = this.views.get((node.parentElement?.closest('.pv') as HTMLElement | null)?.dataset.pageId || '');
    return !!pv && this.isTextTarget(pv, node.parentElement);
  }

  /**
   * Current selection across native and recognized text as rectangles in page coordinates,
   * grouped per page. Used by highlight/underline/strike-out/redact tools.
   */
  textSelectionRects(): { pageId: string; rects: Rect[]; text: string }[] {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
    const out = new Map<string, { pageId: string; rects: Rect[]; text: string }>();
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      for (const pv of this.views.values()) for (const layer of this.textLayers(pv)) {
        if (!range.intersectsNode(layer)) continue;
        const r = document.createRange();
        try {
          r.selectNodeContents(layer);
          if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset);
          if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset);
        } catch {
          continue;
        }
        const rects: Rect[] = [];
        for (const cr of Array.from(r.getClientRects())) {
          if (cr.width < 1 || cr.height < 1) continue;
          const a = this.clientToPage(pv, cr.left, cr.top);
          const b = this.clientToPage(pv, cr.right, cr.bottom);
          rects.push(rectFromPoints(a.x, a.y, b.x, b.y));
        }
        const merged = mergeLineRects(rects);
        if (!merged.length) continue;
        const entry = out.get(pv.id) || { pageId: pv.id, rects: [], text: '' };
        entry.rects.push(...merged);
        entry.text += r.toString();
        out.set(pv.id, entry);
      }
    }
    return [...out.values()];
  }
}

/** Merge rects on the same text line into one rect per line. */
export function mergeLineRects(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Rect[] = [];
  for (const r of sorted) {
    const last = lines[lines.length - 1];
    const sameLine = last && Math.abs(last.y + last.h / 2 - (r.y + r.h / 2)) < Math.min(last.h, r.h) * 0.5 && r.x <= last.x + last.w + r.h;
    if (sameLine) {
      const x1 = Math.min(last.x, r.x), y1 = Math.min(last.y, r.y);
      const x2 = Math.max(last.x + last.w, r.x + r.w), y2 = Math.max(last.y + last.h, r.y + r.h);
      Object.assign(last, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    } else lines.push({ ...r });
  }
  return lines;
}
