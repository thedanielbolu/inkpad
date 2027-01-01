/**
 * The Compare view: a header card (files, Text/Visual switch, change count, previous/next, Swap, Close),
 * two page columns that scroll together page by page, and a list of changes.
 *
 * Text mode highlights removed words on the left (red) and inserted words on the right (green).
 * Visual mode renders each page pair at the same scale and tints differing pixels magenta.
 */
import { ArrowLeftRight, ChevronDown, ChevronUp, Minus, Plus, Replace, ScanEye, X, FileDiff } from 'lucide-static';
import type { App } from '../../core/app';
import type { Rect, TextItem } from '../../core/types';
import { h, isTyping, onTwoFingers, svgEl } from '../../core/ui';
import { type PageRef, type Side, dispSize, pageText, releaseSide, renderPage, rotateRect, yieldUi } from './sides';
import { type Change, type Mark, type Word, buildChanges, buildWords, diffKeys, marksByPage } from './textdiff';
import { diffPixels, paintMask, regionsFromMask } from './visual';

/** Visual compare renders every page pair twice; beyond this many pages it stops with a message. */
export const VISUAL_PAGE_CAP = 100;
/** Rows shown in the change list (previous/next still reach every change). */
const LIST_CAP = 1000;
/** Rendered page rows kept in memory before far-away ones are released. */
const KEEP_ROWS = 24;
/** Longest side of a page in pixels when looking for visual differences. */
const ANALYSIS_PX = 1000;
/** Most pixels of one page canvas (memory stays bounded when zoomed in). */
const MAX_CANVAS_PX = 16e6;
/** Zoom range, relative to fit-to-half-width. */
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;

type CompareMode = 'text' | 'visual';
type S = 'a' | 'b';
const SIDES: S[] = ['a', 'b'];

/** One entry of the change list, for either mode. Rects are display coordinates of that side's page. */
export interface Item {
  kind: 'inserted' | 'deleted' | 'changed' | 'visual' | 'page';
  title: string;
  /** Old / new text for text changes. */
  aText?: string;
  bText?: string;
  detail: string;
  aPage: number;
  bPage: number;
  aRect: Rect | null;
  bRect: Rect | null;
}

interface VisualPage {
  regions: Rect[];
  /** Page exists only on this side. */
  only: S | null;
  sizeDiffers: boolean;
}

interface Row {
  a?: PageRef;
  b?: PageRef;
  /** CSS px per point (both pages of a row share it). */
  scale: number;
}

interface RowState {
  canvas: 'none' | 'busy' | 'done';
  layer: CompareMode | null;
  ctl?: AbortController;
}

const fmtIn = (pt: number) => (pt / 72).toFixed(2);
const pct = (r: Rect, w: number, hgt: number) => `left:${(r.x / w) * 100}%;top:${(r.y / hgt) * 100}%;width:${(r.w / w) * 100}%;height:${(r.h / hgt) * 100}%`;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A place in a column of pages. See `anchorOf`. */
interface Anchor {
  row: number;
  frac: number;
  above: number;
}

export class CompareView {
  private host!: HTMLElement;
  private root!: HTMLElement;
  private A: Side | null = null;
  private B: Side | null = null;
  private prev: { mode: string; view: string; tool: string } | null = null;
  /** Zoom relative to fit-to-half-width (1 = fit). */
  private zoom = 1;
  private wheelZoom = 1;
  private wheelTimer: any = 0;
  private mode: CompareMode = 'text';
  private computing = false;
  /** Bumped whenever the comparison is replaced or closed (stale async work checks it). */
  private gen = 0;
  /** Bumped whenever the page columns are rebuilt. */
  private layoutGen = 0;

  private words = new Map<Side, Word[]>();
  private text: { changes: Change[]; marks: Record<S, Map<number, Mark[]>>; hasText: boolean } | null = null;
  private visual: { pages: VisualPage[]; total: number; stopped: boolean } | null = null;
  private stopped: CompareMode | null = null;
  private items: Item[] = [];
  private visualMarks = new Map<number, { rect: Rect; change: number }[]>();
  private sel = -1;

  // DOM
  private head!: HTMLElement;
  private panes!: Record<S, HTMLElement>;
  private paneNames!: Record<S, HTMLElement>;
  private cells!: Record<S, HTMLElement[]>;
  private list!: HTMLElement;
  private countEl!: HTMLElement;
  private segBtns!: Record<CompareMode, HTMLButtonElement>;
  private navBtns!: { prev: HTMLButtonElement; next: HTMLButtonElement };
  private opacityWrap!: HTMLElement;

  // page rows
  private rows: Row[] = [];
  private rowState: RowState[] = [];
  private visible = new Set<number>();
  private seen: Record<S, Set<number>> = { a: new Set(), b: new Set() };
  private rendered = new Set<number>();
  private queue = new Set<number>();
  private running = 0;
  private io: IntersectionObserver[] = [];
  private ro: ResizeObserver | null = null;
  private lastWidth = 0;
  private resizeTimer: any = 0;

  // scrolling
  private driver: S = 'a';
  private muteUntil = 0;
  private syncRaf = 0;

  constructor(private app: App) {}

  // ------------------------------------------------------------------ lifecycle

  mount(el: HTMLElement) {
    this.host = el;
    this.root = h('div', { class: 'compare-root', tabindex: '-1' });
    this.root.addEventListener('keydown', (e) => this.rootKey(e));
    el.append(this.root);
    // The open document was closed or replaced: leave the comparison and show the document.
    this.app.store.on('doc', () => {
      if (this.active) this.close();
    });
    // The pages of the open document look different now, but their text is the same.
    this.app.on('annotations', () => {
      if (!this.zoomable) return;
      this.visual = null;
      // Let drawings that are under way finish, as in `Viewer.rerender`. They are not used.
      for (const st of this.rowState) st.ctl = undefined;
      this.relayout();
      if (this.mode !== 'visual') return;
      this.gen++;
      this.sel = -1;
      void this.run();
    });
  }

  get active() {
    return this.app.activeView === 'compare';
  }

  /** True while two files are shown (zoom commands then act on the comparison). */
  get zoomable() {
    return this.active && !!this.A && !!this.B && !!this.panes;
  }

  /** Zoom both columns by a factor; 0 goes back to fit-to-half-width. */
  zoomBy(f: number) {
    this.setZoom(f ? this.zoom * f : 1);
  }

  private setZoom(z: number) {
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    if (Math.abs(next - this.zoom) < 1e-3 || !this.zoomable) return;
    this.zoom = next;
    this.relayout();
  }

  /** Start comparing two documents (left = old, right = new). */
  open(A: Side, B: Side) {
    const app = this.app;
    this.zoom = 1;
    if (this.active) {
      this.teardown();
      this.A = A;
      this.B = B;
      this.init();
      return;
    }
    this.prev = { mode: app.activeMode, view: app.activeView, tool: app.activeTool };
    // The Tools tab hides the tool palette, so nothing unrelated floats over the comparison.
    if (app.store.isOpen && app.activeMode !== 'tools') app.setMode('tools');
    this.A = A;
    this.B = B;
    app.showView('compare');
  }

  show() {
    window.addEventListener('keydown', this.winKey, true);
    if (this.A && this.B) this.init();
    else this.renderIdle();
  }

  hide() {
    window.removeEventListener('keydown', this.winKey, true);
    this.teardown();
  }

  /** Leave the comparison and return to the previous mode and view. */
  close() {
    const app = this.app;
    const p = this.prev ?? { mode: app.activeMode, view: 'pages', tool: '' };
    this.prev = null;
    if (p.mode !== app.activeMode) {
      app.setMode(p.mode);
      if (p.tool && app.tool(p.tool)) app.setTool(p.tool);
    }
    if (app.activeView === 'compare') app.showView(p.view === 'compare' ? 'pages' : p.view);
  }

  private teardown() {
    this.gen++;
    this.resetRows();
    this.ro?.disconnect();
    this.ro = null;
    clearTimeout(this.resizeTimer);
    clearTimeout(this.wheelTimer);
    this.wheelZoom = 1;
    cancelAnimationFrame(this.syncRaf);
    releaseSide(this.A);
    releaseSide(this.B);
    this.A = this.B = null;
    this.words.clear();
    this.text = null;
    this.visual = null;
    this.stopped = null;
    this.computing = false;
    this.items = [];
    this.visualMarks.clear();
    this.sel = -1;
    // The view is a singleton. Detaching the root alone retains both page columns and the list.
    this.list?.replaceChildren();
    this.root.replaceChildren();
  }

  private resetRows() {
    this.layoutGen++;
    for (const r of this.rendered) this.freeRow(r);
    for (const st of this.rowState) st.ctl?.abort();
    for (const io of this.io) io.disconnect();
    this.io = [];
    for (const side of SIDES) this.panes?.[side].querySelector('.compare-cells')?.remove();
    this.cells = { a: [], b: [] };
    this.rows = [];
    this.rowState = [];
    this.visible.clear();
    this.seen = { a: new Set(), b: new Set() };
    this.rendered.clear();
    this.queue.clear();
    this.running = 0;
  }

  /** Shown if the view is opened without files (e.g. from a stale menu state). */
  private renderIdle() {
    this.root.replaceChildren(
      h('div', { class: 'compare-idle m-card' },
        svgEl(FileDiff, 'ui-icon compare-idle-icon'),
        h('p', null, 'Choose files to see what changed between two versions.'),
        h('div', { class: 'compare-idle-actions' },
          h('button', { class: 'ui-btn compare-pill', onclick: () => this.close() }, 'Close'),
          h('button', { class: 'ui-btn ui-btn-primary compare-pill', onclick: () => void this.app.run('compare') }, 'Choose files…'),
        ),
      ),
    );
  }

  private init() {
    this.build();
    this.layout();
    this.observeResize();
    requestAnimationFrame(() => this.panes?.a?.focus({ preventScroll: true }));
    void this.run();
  }

  // ------------------------------------------------------------------ DOM

  private build() {
    const A = this.A!;
    const B = this.B!;
    const iconBtn = (icon: string, label: string, run: () => void, extra = '') =>
      h('button', { class: `ui-btn compare-pill compare-icon-btn ${extra}`, 'aria-label': label, title: label, onclick: run }, svgEl(icon));
    const seg = (m: CompareMode, label: string) =>
      h('button', { type: 'button', 'aria-pressed': String(this.mode === m), onclick: () => this.setMode(m) }, label);
    this.segBtns = { text: seg('text', 'Text'), visual: seg('visual', 'Visual') };
    this.navBtns = {
      prev: iconBtn(ChevronUp, 'Previous change (P)', () => this.step(-1)),
      next: iconBtn(ChevronDown, 'Next change (N)', () => this.step(1)),
    };
    const opacity = h('input', {
      type: 'range',
      min: '0',
      max: '100',
      value: String(this.app.settings.get('compare.opacity', 70)),
      'aria-label': 'Difference overlay opacity',
    });
    const applyOpacity = () => this.root.style.setProperty('--compare-opacity', String(Number(opacity.value) / 100));
    opacity.addEventListener('input', applyOpacity);
    opacity.addEventListener('change', () => this.app.settings.set('compare.opacity', Number(opacity.value)));
    applyOpacity();
    this.opacityWrap = h('label', { class: 'compare-opacity', hidden: this.mode !== 'visual' }, h('span', null, 'Overlay'), opacity);
    this.countEl = h('span', { class: 'compare-count', 'aria-live': 'polite' }, 'Comparing…');
    const file = (s: Side, side: S) => h('span', { class: 'compare-file', title: s.name }, h('span', { class: `compare-dot compare-dot-${side}` }), h('span', { class: 'compare-file-name' }, s.name));
    this.head = h('div', { class: 'compare-head m-card' },
      h('div', { class: 'compare-files' }, file(A, 'a'), h('span', { class: 'compare-vs' }, 'and'), file(B, 'b')),
      h('div', { class: 'compare-seg', role: 'group', 'aria-label': 'Compare by' }, this.segBtns.text, this.segBtns.visual),
      this.opacityWrap,
      h('div', { class: 'compare-nav' }, this.countEl, this.navBtns.prev, this.navBtns.next),
      h('button', { class: 'ui-btn compare-pill', title: 'Swap left and right', 'aria-label': 'Swap sides', onclick: () => this.swap() }, svgEl(ArrowLeftRight), h('span', null, 'Swap')),
      h('button', { class: 'ui-btn compare-pill', title: 'Close the comparison (Esc)', 'aria-label': 'Close comparison', onclick: () => this.close() }, svgEl(X), h('span', null, 'Close')),
    );
    const pane = (s: S, side: Side) => {
      const name = h('div', { class: 'compare-pane-name m-glass' }, h('span', { class: `compare-dot compare-dot-${s}` }), h('span', { class: 'compare-file-name' }, side.name));
      const el = h('div', { class: 'compare-pane', tabindex: '0', role: 'region', 'aria-label': `Pages of ${side.name}` }, name);
      for (const ev of ['wheel', 'pointerdown', 'touchstart', 'keydown', 'focus']) el.addEventListener(ev, () => (this.driver = s), { passive: true });
      el.addEventListener('scroll', () => this.onScroll(s), { passive: true });
      // Pinch (trackpad) or Ctrl/⌘ + wheel zooms both columns.
      el.addEventListener(
        'wheel',
        (e) => {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          this.wheelZoom *= Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.01);
          clearTimeout(this.wheelTimer);
          this.wheelTimer = setTimeout(() => {
            const f = this.wheelZoom;
            this.wheelZoom = 1;
            this.setZoom(this.zoom * f);
          }, 140);
        },
        { passive: false },
      );
      el.addEventListener('click', (e) => {
        const t = (e.target as HTMLElement).closest<HTMLElement>('[data-change]');
        if (t) this.select(Number(t.dataset.change), true);
      });
      return { el, name };
    };
    const pa = pane('a', A);
    const pb = pane('b', B);
    this.panes = { a: pa.el, b: pb.el };
    this.paneNames = { a: pa.name, b: pb.name };
    this.list = h('div', { class: 'compare-list', role: 'region', 'aria-label': 'Changes' });
    this.list.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-idx]');
      if (t) this.select(Number(t.dataset.idx), true);
    });
    const panes = h('div', { class: 'compare-panes' }, pa.el, pb.el);
    this.pinch(panes);
    this.root.replaceChildren(this.head, h('div', { class: 'compare-body' }, panes, this.list));
    this.renderList();
  }

  /** Two fingers scroll and zoom both columns, also with one finger in each. */
  private pinch(panes: HTMLElement) {
    let s: S = 'a';
    let from = { x: 0, y: 0 }, by = { k: 1, dx: 0, dy: 0 };
    let origin = '';
    const show = (transform: string) => {
      for (const c of panes.querySelectorAll<HTMLElement>('.compare-cells')) Object.assign(c.style, { transform, transformOrigin: transform && origin });
    };
    onTwoFingers(panes, {
      start: (x, y) => {
        s = this.driver = x < this.panes.b.getBoundingClientRect().left ? 'a' : 'b';
        from = { x, y };
        by = { k: 1, dx: 0, dy: 0 };
        const r = this.panes[s].querySelector('.compare-cells')?.getBoundingClientRect();
        origin = r ? `${x - r.left}px ${y - r.top}px` : '';
      },
      move: (k, dx, dy) => {
        by = { k: Math.max(ZOOM_MIN / this.zoom, Math.min(ZOOM_MAX / this.zoom, k)), dx, dy };
        show(`translate(${dx}px, ${dy}px) scale(${by.k})`);
      },
      end: () => {
        show('');
        if (!this.zoomable) return;
        // The distance between two fingers that scroll is never quite steady.
        if (Math.abs(by.k - 1) < 0.04) this.panes[s].scrollBy({ left: -by.dx, top: -by.dy, behavior: 'instant' as ScrollBehavior });
        else this.zoomAt(s, this.zoom * by.k, from.x, from.y, from.x + by.dx, from.y + by.dy);
      },
    });
  }

  /** Zoom so that what is at (x, y) in column `s` ends up at (toX, toY). */
  private zoomAt(s: S, z: number, x: number, y: number, toX: number, toY: number) {
    const pane = this.panes[s];
    const r = this.anchorOf(s, pane.scrollTop + y - pane.getBoundingClientRect().top).row;
    const box = () => this.slot(s, r)!.getBoundingClientRect();
    const a = box();
    this.setZoom(z);
    const b = box();
    this.muteUntil = performance.now() + 250;
    pane.scrollLeft += b.left + ((x - a.left) / Math.max(1, a.width)) * b.width - toX;
    pane.scrollTop += b.top + ((y - a.top) / Math.max(1, a.height)) * b.height - toY;
    const other = this.panes[s === 'a' ? 'b' : 'a'];
    this.syncTo(s === 'a' ? 'b' : 'a', this.anchorOf(s));
    other.scrollLeft = pane.scrollLeft;
  }

  /** Build the page rows of both columns (sized to fit half the width; canvases render lazily). */
  private layout() {
    this.resetRows();
    const A = this.A!;
    const B = this.B!;
    const n = Math.max(A.pages.length, B.pages.length);
    const inner = Math.max(160, Math.min(this.panes.a.clientWidth, this.panes.b.clientWidth) - 32);
    this.rows = Array.from({ length: n }, (_, r) => {
      const a = A.pages[r];
      const b = B.pages[r];
      const w = Math.max(a ? dispSize(a).w : 0, b ? dispSize(b).w : 0) || 612;
      return { a, b, scale: Math.min(8, (inner / w) * this.zoom) };
    });
    this.rowState = this.rows.map(() => ({ canvas: 'none', layer: null }));
    for (const s of SIDES) {
      const frag = document.createDocumentFragment();
      const generation = this.layoutGen;
      const io = new IntersectionObserver((entries) => {
        if (generation === this.layoutGen) this.onIntersect(s, entries);
      }, { root: this.panes[s], rootMargin: '700px 0px' });
      this.io.push(io);
      this.rows.forEach((row, r) => {
        const p = row[s];
        const other = row[s === 'a' ? 'b' : 'a'];
        const size = dispSize((p || other)!);
        const style = `width:${Math.round(size.w * row.scale)}px;height:${Math.round(size.h * row.scale)}px`;
        const slot = p
          ? h('div', { class: 'compare-slot', style }, h('div', { class: 'compare-layer' }))
          : h('div', { class: 'compare-slot compare-missing', style }, h('span', null, `No page ${r + 1} in this file`));
        const cell = h('div', { class: 'compare-cell', dataset: { row: String(r) } }, h('div', { class: 'compare-pnum' }, `Page ${r + 1}`), slot);
        this.cells[s].push(cell);
        frag.append(cell);
        io.observe(cell);
      });
      const pane = this.panes[s];
      pane.append(h('div', { class: 'compare-cells' }, frag));
    }
  }

  private slot(s: S, r: number): HTMLElement | null {
    return (this.cells[s][r]?.lastElementChild as HTMLElement) ?? null;
  }

  private observeResize() {
    this.ro?.disconnect();
    this.lastWidth = this.panes.a.clientWidth;
    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(this.panes.a);
  }

  private onResize() {
    const w = this.panes?.a?.clientWidth ?? 0;
    if (!w || Math.abs(w - this.lastWidth) < 6) return;
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      if (!this.A || !this.panes) return;
      this.lastWidth = this.panes.a.clientWidth;
      this.relayout();
    }, 150);
  }

  /** Rebuild the page rows (new width or zoom) keeping the same place in view. */
  private relayout() {
    const pane = this.panes.a;
    const at = this.anchorOf('a');
    const xFrac = pane.scrollWidth > pane.clientWidth ? (pane.scrollLeft + pane.clientWidth / 2) / pane.scrollWidth : 0.5;
    this.layout();
    this.muteUntil = performance.now() + 250;
    pane.scrollTop = this.topOf('a', at);
    this.syncTo('b', at);
    for (const s of SIDES) {
      const el = this.panes[s];
      el.scrollLeft = Math.max(0, xFrac * el.scrollWidth - el.clientWidth / 2);
    }
  }

  // ------------------------------------------------------------------ rendering pages

  private onIntersect(s: S, entries: IntersectionObserverEntry[]) {
    for (const e of entries) {
      const r = Number((e.target as HTMLElement).dataset.row);
      if (e.isIntersecting) this.seen[s].add(r);
      else this.seen[s].delete(r);
      const vis = this.seen.a.has(r) || this.seen.b.has(r);
      if (vis) {
        this.visible.add(r);
        this.want(r);
      } else {
        this.visible.delete(r);
        if (this.rendered.size > KEEP_ROWS) this.freeRow(r);
      }
    }
  }

  private want(r: number) {
    const st = this.rowState[r];
    if (!st || (st.canvas === 'done' && st.layer === this.mode) || st.canvas === 'busy') return;
    this.queue.add(r);
    this.pump();
  }

  private pump() {
    while (this.running < 2 && this.queue.size) {
      const r = [...this.queue].find((x) => this.visible.has(x));
      if (r === undefined) {
        this.queue.clear();
        return;
      }
      this.queue.delete(r);
      this.running++;
      const lg = this.layoutGen;
      void this.renderRow(r)
        .catch((err) => console.warn('[compare] page render failed', err))
        .finally(() => {
          if (lg !== this.layoutGen) return;
          this.running--;
          this.pump();
        });
    }
  }

  private async renderRow(r: number) {
    const st = this.rowState[r];
    const row = this.rows[r];
    const lg = this.layoutGen;
    if (st.canvas === 'none') {
      st.canvas = 'busy';
      const ctl = new AbortController();
      st.ctl = ctl;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      // Both pages of a row share one pixel scale, so the visual overlay lines up.
      const area = Math.max(...SIDES.map((s) => (row[s] ? dispSize(row[s]!).w * dispSize(row[s]!).h : 0)), 1);
      const px = Math.min(row.scale * dpr, Math.sqrt(MAX_CANVAS_PX / area));
      const made: [S, HTMLCanvasElement][] = [];
      for (const s of SIDES) {
        const p = row[s];
        if (!p) continue;
        const c = h('canvas', { class: 'compare-canvas', 'aria-hidden': 'true' });
        const ok = await renderPage(this.app, p, c, px, ctl.signal);
        if (lg !== this.layoutGen) return;
        if (!ok) {
          st.canvas = 'none';
          return;
        }
        made.push([s, c]);
      }
      for (const [s, c] of made) this.slot(s, r)?.prepend(c);
      st.canvas = 'done';
      this.rendered.add(r);
    }
    if (st.canvas === 'done' && st.layer !== this.mode) this.applyLayer(r);
  }

  private freeRow(r: number) {
    const st = this.rowState[r];
    if (!st || st.canvas === 'none') return;
    st.ctl?.abort();
    for (const s of SIDES) {
      const slot = this.slot(s, r);
      if (!slot) continue;
      slot.querySelectorAll('canvas').forEach((c) => {
        c.width = c.height = 0;
        c.remove();
      });
      slot.querySelector('.compare-layer')?.replaceChildren();
      slot.classList.remove('compare-only');
    }
    st.canvas = 'none';
    st.layer = null;
    this.rendered.delete(r);
  }

  /** Draw the highlights (text) or the difference overlay (visual) of a rendered row. */
  private applyLayer(r: number) {
    const st = this.rowState[r];
    const row = this.rows[r];
    for (const s of SIDES) {
      const slot = this.slot(s, r);
      slot?.querySelector('.compare-layer')?.replaceChildren();
      slot?.classList.remove('compare-only');
    }
    if (this.mode === 'text' && this.text) {
      for (const s of SIDES) {
        const p = row[s];
        const layer = this.slot(s, r)?.querySelector('.compare-layer');
        if (!p || !layer) continue;
        const { w, h: ph } = dispSize(p);
        const marks = this.text.marks[s].get(r) || [];
        layer.append(
          ...marks.map((m) => {
            const kind = m.kind === 'caret' ? (s === 'a' ? 'caret-ins' : 'caret-del') : m.kind;
            return h('span', { class: `compare-mark compare-mark-${kind}${m.change === this.sel ? ' on' : ''}`, dataset: { change: String(m.change) }, style: pct(rotateRect(m.rect, p), w, ph) });
          }),
        );
      }
    } else if (this.mode === 'visual' && this.visual) {
      const vp = this.visual.pages[r];
      if (vp) {
        if (vp.only) this.slot(vp.only, r)?.classList.add('compare-only');
        else this.paintOverlay(r);
        for (const s of SIDES) {
          const p = row[s];
          const layer = this.slot(s, r)?.querySelector('.compare-layer');
          if (!p || !layer) continue;
          const { w, h: ph } = dispSize(p);
          for (const m of this.visualMarks.get(r) || []) {
            layer.append(h('span', { class: `compare-region${m.change === this.sel ? ' on' : ''}`, dataset: { change: String(m.change) }, style: pct(m.rect, w, ph) }));
          }
        }
      }
    }
    st.layer = this.mode;
  }

  /** Magenta tint on pixels that differ between the two rendered pages of a row. */
  private paintOverlay(r: number) {
    const ca = this.slot('a', r)?.querySelector<HTMLCanvasElement>('canvas.compare-canvas');
    const cb = this.slot('b', r)?.querySelector<HTMLCanvasElement>('canvas.compare-canvas');
    if (!ca || !cb) return;
    const read = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
    const diff = diffPixels(read(ca), read(cb));
    if (!diff.count) return;
    const dpr = ca.width / Math.max(1, ca.clientWidth || parseFloat(this.slot('a', r)!.style.width) || ca.width);
    const overlay = h('canvas', { class: 'compare-overlay', 'aria-hidden': 'true', width: diff.width, height: diff.height, style: `width:${diff.width / dpr}px;height:${diff.height / dpr}px` });
    const ctx = overlay.getContext('2d')!;
    const img = ctx.createImageData(diff.width, diff.height);
    paintMask(diff, img.data);
    ctx.putImageData(img, 0, 0);
    const copy = h('canvas', { class: 'compare-overlay', 'aria-hidden': 'true', width: diff.width, height: diff.height, style: overlay.style.cssText });
    copy.getContext('2d')!.drawImage(overlay, 0, 0);
    this.slot('a', r)?.querySelector('.compare-layer')?.prepend(overlay);
    this.slot('b', r)?.querySelector('.compare-layer')?.prepend(copy);
  }

  /** Re-apply highlights after the results or the mode changed. */
  private refreshLayers() {
    this.rowState.forEach((st) => (st.layer = null));
    for (const r of this.rendered) if (!this.visible.has(r)) this.clearLayer(r);
    for (const r of this.visible) this.want(r);
  }

  private clearLayer(r: number) {
    for (const s of SIDES) {
      const slot = this.slot(s, r);
      slot?.querySelector('.compare-layer')?.replaceChildren();
      slot?.classList.remove('compare-only');
    }
  }

  // ------------------------------------------------------------------ comparing

  private setMode(m: CompareMode) {
    if (m === this.mode || !this.A) return;
    this.gen++;
    this.mode = m;
    this.sel = -1;
    this.segBtns.text.setAttribute('aria-pressed', String(m === 'text'));
    this.segBtns.visual.setAttribute('aria-pressed', String(m === 'visual'));
    this.opacityWrap.hidden = m !== 'visual';
    void this.run();
  }

  private async run() {
    const gen = this.gen;
    const mode = this.mode;
    this.countEl.textContent = 'Comparing…';
    this.items = [];
    this.computing = true;
    this.renderList();
    try {
      const ok = mode === 'text' ? await this.ensureText() : await this.ensureVisual();
      if (gen !== this.gen || mode !== this.mode) return;
      this.stopped = ok ? null : mode;
    } catch (err) {
      if (gen !== this.gen || mode !== this.mode) return;
      this.app.reportError('Could not compare the files', err);
      this.stopped = mode;
    } finally {
      if (gen === this.gen && mode === this.mode) this.computing = false;
    }
    this.buildItems();
    this.renderList();
    this.refreshLayers();
    this.updateCount();
  }

  private async ensureText(): Promise<boolean> {
    if (this.text) return true;
    const gen = this.gen;
    const A = this.A!;
    const B = this.B!;
    const need = [A, B].filter((s) => !this.words.has(s));
    const total = need.reduce((n, s) => n + s.pages.length, 0);
    const prog = this.app.ui.progress('Comparing text', { cancellable: true });
    const stop = () => prog.cancelled || gen !== this.gen;
    try {
      let done = 0;
      let last = Date.now();
      for (const side of need) {
        const pages: TextItem[][] = [];
        for (let i = 0; i < side.pages.length; i++) {
          if (stop()) return false;
          pages.push(await pageText(this.app, side.pages[i]));
          done++;
          if (Date.now() - last > 40) {
            prog.set((done / total) * 0.8, `Reading page ${i + 1} of ${side.pages.length} in ${side.name}`);
            await yieldUi();
            last = Date.now();
          }
        }
        if (stop()) return false;
        this.words.set(side, buildWords(pages));
      }
      prog.set(0.85, 'Finding differences');
      await yieldUi();
      if (stop()) return false;
      const wa = this.words.get(A)!;
      const wb = this.words.get(B)!;
      const ops = await diffKeys(wa.map((w) => w.key), wb.map((w) => w.key), { yieldFn: yieldUi, cancelled: stop });
      if (stop()) return false;
      const changes = buildChanges(ops, wa, wb);
      this.text = { changes, marks: { a: marksByPage(changes, wa, 'a'), b: marksByPage(changes, wb, 'b') }, hasText: wa.length + wb.length > 0 };
      return true;
    } catch (err: any) {
      if (err?.name === 'AbortError') return false;
      throw err;
    } finally {
      prog.close();
    }
  }

  private async ensureVisual(): Promise<boolean> {
    if (this.visual && !this.visual.stopped) return true;
    const gen = this.gen;
    const A = this.A!;
    const B = this.B!;
    const total = Math.min(Math.max(A.pages.length, B.pages.length), VISUAL_PAGE_CAP);
    const pages: VisualPage[] = [];
    const prog = this.app.ui.progress('Comparing pages', { cancellable: true });
    const ca = document.createElement('canvas');
    const cb = document.createElement('canvas');
    const read = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
    try {
      for (let r = 0; r < total; r++) {
        if (prog.cancelled || gen !== this.gen) break;
        prog.set(r / total, `Page ${r + 1} of ${total}`);
        const pa = A.pages[r];
        const pb = B.pages[r];
        if (!pa || !pb) {
          pages.push({ regions: [], only: pa ? 'a' : 'b', sizeDiffers: false });
          continue;
        }
        const da = dispSize(pa);
        const db = dispSize(pb);
        const sc = Math.min(1.5, ANALYSIS_PX / Math.max(da.w, da.h, db.w, db.h));
        if (!(await renderPage(this.app, pa, ca, sc)) || gen !== this.gen || prog.cancelled ||
            !(await renderPage(this.app, pb, cb, sc)) || gen !== this.gen || prog.cancelled) break;
        const diff = diffPixels(read(ca), read(cb));
        const regions = regionsFromMask(diff).map((q) => ({ x: q.x / sc, y: q.y / sc, w: q.w / sc, h: q.h / sc }));
        pages.push({ regions, only: null, sizeDiffers: Math.abs(da.w - db.w) > 1 || Math.abs(da.h - db.h) > 1 });
        await yieldUi();
      }
    } finally {
      prog.close();
      ca.width = ca.height = cb.width = cb.height = 0;
    }
    if (gen !== this.gen || !pages.length) return false;
    this.visual = { pages, total, stopped: pages.length < total };
    return !this.visual.stopped;
  }

  private swap() {
    if (!this.A || !this.B) return;
    this.gen++;
    [this.A, this.B] = [this.B, this.A];
    this.text = null;
    if (this.visual) this.visual.pages = this.visual.pages.map((p) => ({ ...p, only: p.only === 'a' ? 'b' : p.only === 'b' ? 'a' : null }));
    this.sel = -1;
    const at = this.anchorOf(this.driver);
    this.build();
    this.layout();
    this.observeResize();
    this.muteUntil = performance.now() + 250;
    this.panes.a.scrollTop = this.topOf('a', at);
    this.syncTo('b', at);
    void this.run();
  }

  // ------------------------------------------------------------------ change list

  private buildItems() {
    const A = this.A!;
    const B = this.B!;
    this.items = [];
    this.visualMarks.clear();
    if (this.mode === 'text' && this.text) {
      this.items = this.text.changes.map((c) => textItem(c, A, B));
    } else if (this.mode === 'visual' && this.visual) {
      this.visual.pages.forEach((vp, r) => {
        const pa = A.pages[r];
        const pb = B.pages[r];
        if (vp.only) {
          const p = vp.only === 'a' ? pa! : pb!;
          const full = { x: 0, y: 0, w: dispSize(p).w, h: 0 };
          this.items.push({ kind: 'page', title: `Page only in ${vp.only === 'a' ? A.name : B.name}`, detail: `Page ${r + 1}`, aPage: vp.only === 'a' ? r : -1, bPage: vp.only === 'b' ? r : -1, aRect: vp.only === 'a' ? full : null, bRect: vp.only === 'b' ? full : null });
          return;
        }
        if (vp.sizeDiffers && pa && pb) {
          const da = dispSize(pa);
          const db = dispSize(pb);
          const top = { x: 0, y: 0, w: 0, h: 0 };
          this.items.push({ kind: 'page', title: 'Page size differs', detail: `Page ${r + 1} · ${fmtIn(da.w)} × ${fmtIn(da.h)} in → ${fmtIn(db.w)} × ${fmtIn(db.h)} in`, aPage: r, bPage: r, aRect: top, bRect: top });
        }
        const ph = Math.max(pa ? dispSize(pa).h : 0, pb ? dispSize(pb).h : 0) || 1;
        vp.regions.forEach((rect, k) => {
          const mid = (rect.y + rect.h / 2) / ph;
          const where = mid < 0.33 ? 'top' : mid < 0.66 ? 'middle' : 'bottom';
          const idx = this.items.length;
          this.items.push({ kind: 'visual', title: `Difference ${k + 1} of ${vp.regions.length}`, detail: `Page ${r + 1} · near the ${where}`, aPage: r, bPage: r, aRect: rect, bRect: rect });
          let list = this.visualMarks.get(r);
          if (!list) this.visualMarks.set(r, (list = []));
          list.push({ rect, change: idx });
        });
      });
    }
  }

  private renderList() {
    if (!this.list) return;
    const title = h('h3', { class: 'compare-list-head m-section-label' }, 'Changes');
    const notes: HTMLElement[] = [];
    const body = h('div', { class: 'compare-list-body' });
    const A = this.A;
    const B = this.B;
    if (!A || !B) return;
    const total = Math.max(A.pages.length, B.pages.length);
    if (this.mode === 'visual' && total > VISUAL_PAGE_CAP) notes.push(h('p', { class: 'compare-note m-detail' }, `Visual compare covers the first ${VISUAL_PAGE_CAP} pages. Text compare covers every page.`));
    if (this.mode === 'visual' && this.visual?.stopped && !this.computing)
      notes.push(
        h('p', { class: 'compare-note m-detail' }, `Stopped after page ${this.visual.pages.length}. `,
          h('button', { class: 'compare-link', type: 'button', onclick: () => void this.run() }, 'Compare all pages'),
        ),
      );
    if (this.computing) {
      body.append(this.empty('Comparing…'));
    } else if (this.stopped === this.mode && !(this.mode === 'visual' && this.visual)) {
      body.append(this.empty('The comparison was stopped.', 'Compare again', () => {
        this.stopped = null;
        void this.run();
      }));
    } else if (this.mode === 'text' && this.text && !this.text.hasText) {
      body.append(this.empty('Neither file has text to compare. Use visual compare, or recognize text first.', 'Compare visually', () => this.setMode('visual')));
    } else if (this.mode === 'text' && this.text && !this.items.length) {
      body.append(this.empty('The text of both files is the same.'));
    } else if (this.mode === 'visual' && this.visual && !this.items.length) {
      body.append(this.empty(`The compared pages look the same.`));
    } else if (this.items.length) {
      const frag = document.createDocumentFragment();
      this.items.slice(0, LIST_CAP).forEach((it, i) => frag.append(this.itemRow(it, i)));
      body.append(frag);
      if (this.items.length > LIST_CAP) body.append(h('p', { class: 'compare-note m-detail' }, `Showing the first ${LIST_CAP.toLocaleString()} changes. Use next and previous to reach the rest.`));
    }
    const card = h('div', { class: 'compare-list-card' }, body);
    this.list.replaceChildren(title, ...notes, card);
    body.addEventListener('keydown', (e) => this.listKey(e));
  }

  private empty(text: string, action?: string, run?: () => void) {
    return h('div', { class: 'compare-empty' }, h('p', null, text), action && run ? h('button', { class: 'ui-btn compare-pill', onclick: run }, action) : null);
  }

  private itemRow(it: Item, i: number) {
    const tile = {
      inserted: ['green', Plus, 'Inserted'],
      deleted: ['red', Minus, 'Deleted'],
      changed: ['orange', Replace, 'Changed'],
      visual: ['purple', ScanEye, 'Visual difference'],
      page: ['blue', FileDiff, 'Page'],
    }[it.kind] as [string, string, string];
    let title: HTMLElement;
    if (it.kind === 'changed') title = h('span', { class: 'compare-item-title' }, h('span', { class: 'compare-del-text' }, it.aText || ''), ' → ', h('span', { class: 'compare-ins-text' }, it.bText || ''));
    else if (it.kind === 'deleted') title = h('span', { class: 'compare-item-title' }, h('span', { class: 'compare-del-text' }, it.aText || ''));
    else if (it.kind === 'inserted') title = h('span', { class: 'compare-item-title' }, h('span', { class: 'compare-ins-text' }, it.bText || ''));
    else title = h('span', { class: 'compare-item-title' }, it.title);
    return h('button', {
      class: 'compare-item m-row',
      type: 'button',
      dataset: { idx: String(i) },
      'aria-current': i === this.sel ? 'true' : undefined,
      'aria-label': `${tile[2]}: ${it.kind === 'changed' ? `${it.aText} to ${it.bText}` : it.kind === 'deleted' ? it.aText : it.kind === 'inserted' ? it.bText : it.title}. ${it.detail}`,
    },
      h('span', { class: `compare-tile compare-tile-${it.kind} m-tile m-tile-${tile[0]}`, html: tile[1] }),
      h('span', { class: 'compare-item-text' }, title, h('span', { class: 'compare-item-detail m-detail' }, `${tile[2]} · ${it.detail}`)),
    );
  }

  private updateCount() {
    const n = this.items.length;
    const unit = this.mode === 'text' ? ['change', 'changes'] : ['difference', 'differences'];
    let text: string;
    if (this.stopped === this.mode && !(this.mode === 'visual' && this.visual)) text = 'Stopped';
    else if (this.mode === 'text' && this.text && !this.text.hasText) text = 'No text to compare';
    else if (!n) text = this.mode === 'text' ? 'No changes' : 'No differences';
    else if (this.sel >= 0) text = `${(this.sel + 1).toLocaleString()} of ${plural(n, unit[0], unit[1])}`;
    else text = plural(n, unit[0], unit[1]);
    this.countEl.textContent = text;
    this.navBtns.prev.disabled = !n;
    this.navBtns.next.disabled = !n;
  }

  private step(d: number) {
    const n = this.items.length;
    if (!n) return;
    const i = this.sel < 0 ? (d > 0 ? 0 : n - 1) : (this.sel + d + n) % n;
    this.select(i, true);
  }

  /** Select a change: highlight it, scroll both sides to it, and show it in the list. */
  select(i: number, scroll: boolean) {
    const it = this.items[i];
    if (!it) return;
    this.sel = i;
    this.root.querySelectorAll('.compare-mark.on, .compare-region.on').forEach((el) => el.classList.remove('on'));
    this.root.querySelectorAll(`.compare-pane [data-change="${i}"]`).forEach((el) => el.classList.add('on'));
    this.list.querySelectorAll('[aria-current]').forEach((el) => el.removeAttribute('aria-current'));
    const row = this.list.querySelector<HTMLElement>(`[data-idx="${i}"]`);
    if (row) {
      row.setAttribute('aria-current', 'true');
      row.scrollIntoView({ block: 'nearest' });
    }
    this.updateCount();
    if (scroll) this.scrollToItem(it);
  }

  private scrollToItem(it: Item) {
    this.muteUntil = performance.now() + 250;
    const done: S[] = [];
    for (const s of SIDES) {
      const page = s === 'a' ? it.aPage : it.bPage;
      const rect = s === 'a' ? it.aRect : it.bRect;
      const slot = page >= 0 ? this.slot(s, page) : null;
      if (!slot) continue;
      const y = slot.offsetTop + (rect ? rect.y * this.rows[page].scale : 0);
      const pane = this.panes[s];
      pane.scrollTop = Math.max(0, y - pane.clientHeight * 0.3);
      done.push(s);
    }
    if (done.length === 1) this.syncTo(done[0] === 'a' ? 'b' : 'a', this.anchorOf(done[0]));
  }

  // ------------------------------------------------------------------ synchronized scrolling

  private rowTop(s: S, r: number) {
    const c = this.cells[s][Math.max(0, Math.min(r, this.cells[s].length - 1))];
    return c ? c.offsetTop : 0;
  }

  private rowHeight(s: S, r: number) {
    const cells = this.cells[s];
    if (!cells.length) return 1;
    const next = cells[r + 1];
    return Math.max(1, (next ? next.offsetTop : this.panes[s].scrollHeight) - this.rowTop(s, r));
  }

  /**
   * Which page row is at the top of a column, or at a given height in it, and how far into the row that is. `above` is
   * the distance to the first row in the space over it, so that both columns reach the very top together.
   */
  private anchorOf(s: S, y = this.panes[s].scrollTop): Anchor {
    const cells = this.cells?.[s] ?? [];
    if (!cells.length) return { row: 0, frac: 0, above: 0 };
    let lo = 0;
    let hi = cells.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cells[mid].offsetTop <= y) lo = mid;
      else hi = mid - 1;
    }
    const into = y - this.rowTop(s, lo);
    return { row: lo, frac: Math.max(0, Math.min(1, into / this.rowHeight(s, lo))), above: Math.max(0, -into) };
  }

  /** The scroll position that puts an anchor at the top of a column. */
  private topOf(s: S, at: Anchor) {
    return this.rowTop(s, at.row) + at.frac * this.rowHeight(s, at.row) - at.above;
  }

  private syncTo(s: S, at: Anchor) {
    this.muteUntil = Math.max(this.muteUntil, performance.now() + 120);
    this.panes[s].scrollTop = this.topOf(s, at);
  }

  private onScroll(s: S) {
    if (performance.now() < this.muteUntil || s !== this.driver) return;
    cancelAnimationFrame(this.syncRaf);
    this.syncRaf = requestAnimationFrame(() => {
      if (!this.A) return;
      const other: S = s === 'a' ? 'b' : 'a';
      const at = this.anchorOf(s);
      const pane = this.panes[s];
      // At the very end of one column, show the end of the other too.
      if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) {
        this.muteUntil = performance.now() + 120;
        this.panes[other].scrollTop = this.panes[other].scrollHeight;
      } else this.syncTo(other, at);
      this.panes[other].scrollLeft = pane.scrollLeft;
    });
  }

  // ------------------------------------------------------------------ keyboard

  /** Keys typed while focus is outside the view (e.g. on the page body) still belong to the comparison. */
  private winKey = (e: KeyboardEvent) => {
    const t = e.target;
    if (!this.active || (t !== document.body && t !== document.documentElement && t !== document)) return;
    if (document.querySelector('.ui-backdrop, .ui-menu')) return;
    this.handleKey(e);
  };

  private rootKey(e: KeyboardEvent) {
    if (document.querySelector('.ui-backdrop, .ui-menu')) return;
    this.handleKey(e);
  }

  /**
   * Plain keys never reach the editor's shortcuts while comparing (they would change tools or edit the
   * hidden document). Shortcuts with ⌘/Ctrl still run their commands.
   */
  private handleKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }
    if (isTyping(e.target) || !this.A) return;
    const k = e.key.toLowerCase();
    if (k === 'n' || k === 'p') {
      e.preventDefault();
      this.step(k === 'n' ? 1 : -1);
    }
  }

  private listKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const btns = [...this.list.querySelectorAll<HTMLButtonElement>('.compare-item')];
    if (!btns.length) return;
    e.preventDefault();
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : Math.max(0, Math.min(btns.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    btns[next].focus();
    this.select(Number(btns[next].dataset.idx), true);
  }
}

/** List entry for a text change; rects are mapped to each side's rotated display. */
export function textItem(c: Change, A: Side, B: Side): Item {
  const aPage = c.aAnchor ? c.aAnchor.page : -1;
  const bPage = c.bAnchor ? c.bAnchor.page : -1;
  const pa = aPage >= 0 ? A.pages[aPage] : undefined;
  const pb = bPage >= 0 ? B.pages[bPage] : undefined;
  // A gap's caret can be on the previous page. Only label the side with actual changes.
  const pages = c.kind === 'changed' && aPage !== bPage
    ? `Page ${aPage + 1} → ${bPage + 1}`
    : `Page ${(c.kind === 'inserted' ? bPage : aPage) + 1}`;
  return {
    kind: c.kind,
    title: c.kind === 'inserted' ? c.bText : c.aText,
    aText: c.aText,
    bText: c.bText,
    detail: pages,
    aPage,
    bPage,
    aRect: c.aAnchor && pa ? rotateRect(c.aAnchor.rect, pa) : null,
    bRect: c.bAnchor && pb ? rotateRect(c.bAnchor.rect, pb) : null,
  };
}
