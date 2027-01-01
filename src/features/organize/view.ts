/**
 * The Organize view: a responsive, lazily rendered thumbnail grid with multi-selection,
 * drag & drop reordering (pages and dropped files), keyboard control and a context menu.
 */
import { CopyPlus, FileOutput, FilePlus, FilePlusCorner, Files, FolderOpen, Replace, RotateCcw, RotateCw, Trash2 } from 'lucide-static';
import type { App } from '../../core/app';
import type { MenuItem } from '../../core/registry';
import type { Page } from '../../core/types';
import { isMac, isTyping } from '../../core/ui';
import { clamp, debounce } from '../../core/util';
import type { Organizer, SelectionHost } from './actions';
import { isNoopMove, moveTarget, rangeBetween } from './split';
import { Thumbs, bucketPx } from './thumbs';

interface Tile {
  id: string;
  el: HTMLElement;
  img: HTMLImageElement;
  num: HTMLElement;
  page: Page;
  visible: boolean;
  px: number;
  cancel?: () => void;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MIN_SIZE = 72;
const MAX_SIZE = 360;
const GAP = 18;

export class OrganizeView implements SelectionHost {
  private root!: HTMLElement;
  private scroll!: HTMLElement;
  private grid!: HTMLElement;
  private marker!: HTMLElement;
  private emptyEl!: HTMLElement;
  private countEl!: HTMLElement;
  private slider!: HTMLInputElement;
  private tiles = new Map<string, Tile>();
  private sel = new Set<string>();
  private anchor: string | null = null;
  /** The last tap, and the selection before it, which a double tap puts back. */
  private lastTap: { id: string | null; t: number; sel: Set<string>; by: OrganizeView['selectedBy'] } | null = null;
  /**
   * Who selected the pages. The app does it for the page being read when the view opens, for pages just added, for
   * the one after a deleted page, and for one that is held. The next tap then starts over instead of adding to them.
   */
  private selectedBy: 'person' | 'app' | 'reading' = 'person';
  private focusId: string | null = null;
  private shown = false;
  private dirty = true;
  private size: number;
  private io!: IntersectionObserver;
  private thumbs: Thumbs;
  private boxes: Box[] | null = null;
  private drag: { ids: string[]; ghost: HTMLElement; x: number; y: number; raf: number; at: number } | null = null;
  private rebuildQueued = false;

  constructor(private app: App, private org: Organizer) {
    this.thumbs = new Thumbs(app);
    this.size = clamp(Number(app.settings.get('organize.size', 160)) || 160, MIN_SIZE, MAX_SIZE);
  }

  // ------------------------------------------------------------------ SelectionHost

  active() {
    return this.shown && this.app.activeView === 'organize';
  }

  /** Explicit selection in document order. */
  explicit(): string[] {
    return this.app.store.pages.filter((p) => this.sel.has(p.id)).map((p) => p.id);
  }

  selected(): string[] {
    const ids = this.explicit();
    return ids.length ? ids : this.focusId && this.app.store.page(this.focusId) ? [this.focusId] : [];
  }

  select(ids: string[], focus?: string) {
    if (this.shown && (this.dirty || this.rebuildQueued)) this.rebuild();
    this.sel = new Set(ids.filter((id) => this.tiles.has(id) || this.app.store.page(id)));
    this.anchor = focus ?? ids[0] ?? null;
    this.focusId = focus ?? ids[ids.length - 1] ?? this.focusId;
    this.selectedBy = 'app';
    this.paintSelection();
    if (this.focusId) this.reveal(this.focusId);
    if (this.shown && !this.root.contains(document.activeElement)) this.scroll.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ mount / show / hide

  mount(el: HTMLElement) {
    const app = this.app;
    const { h, svgEl } = app.ui;
    this.countEl = h('span', { class: 'organize-count', 'aria-live': 'polite' });
    this.slider = h('input', { type: 'range', min: MIN_SIZE, max: MAX_SIZE, step: 4, value: this.size, class: 'organize-slider', 'aria-label': 'Thumbnail size', title: 'Thumbnail size' });
    this.slider.addEventListener('input', () => this.setSize(Number(this.slider.value)));
    const small = h('span', { class: 'organize-size-icon small', 'aria-hidden': 'true' });
    const large = h('span', { class: 'organize-size-icon large', 'aria-hidden': 'true' });
    const bar = h('div', { class: 'organize-bar' },
      this.countEl,
      h('div', { class: 'organize-bar-right' },
        h('label', { class: 'organize-size' }, small, this.slider, large),
        h('button', { class: 'ui-btn organize-close', type: 'button', title: 'Back to the page view', onclick: () => app.setMode('view') }, 'Close'),
      ),
    );
    this.marker = h('div', { class: 'organize-marker', hidden: true, 'aria-hidden': 'true' });
    this.grid = h('div', { class: 'organize-grid' });
    this.emptyEl = h('div', { class: 'organize-empty', hidden: true },
      svgEl(Files, 'ui-icon organize-empty-icon'),
      h('h2', null, 'Organize pages'),
      h('p', null, 'Open a PDF to reorder, rotate, insert, delete, extract or split its pages, or combine several files into one.'),
      h('div', { class: 'organize-empty-actions' },
        h('button', { class: 'ui-btn ui-btn-primary', type: 'button', onclick: () => app.run('open') }, svgEl(FolderOpen), 'Open…'),
        h('button', { class: 'ui-btn', type: 'button', onclick: () => app.run('combine') }, svgEl(Files), 'Combine files…'),
      ),
    );
    this.scroll = h('div', { class: 'organize-scroll', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Pages' }, this.grid);
    this.root = h('div', { class: 'organize-root', style: `--organize-size:${this.size}px;--organize-gap:${GAP}px` }, bar, this.scroll, this.emptyEl);
    el.append(this.root);

    this.io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        const t = this.tiles.get((en.target as HTMLElement).dataset.id || '');
        if (!t) continue;
        t.visible = en.isIntersecting;
        if (t.visible) this.ensureThumb(t);
        else {
          t.cancel?.();
          t.cancel = undefined;
          // An old picture must not show for a moment once the page is in view again.
          if (!t.px) t.img.removeAttribute('src');
        }
      }
    }, { root: this.scroll, rootMargin: '400px 0px' });

    this.scroll.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.scroll.addEventListener('dblclick', (e) => {
      const id = this.tileAt(e.target);
      if (id) this.openPage(id);
    });
    this.scroll.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.scroll.addEventListener('dragover', (e) => this.onFileDragOver(e));
    this.scroll.addEventListener('dragleave', (e) => {
      if (!this.scroll.contains(e.relatedTarget as Node)) this.endFileDrag();
    });
    this.scroll.addEventListener('drop', (e) => void this.onFileDrop(e));
    this.scroll.addEventListener('focus', () => {
      if (!this.focusId && this.app.store.pages[0]) this.focusId = this.app.store.pages[0].id;
      this.paintSelection();
    });
    new ResizeObserver(() => (this.boxes = null)).observe(this.scroll);

    const st = app.store;
    st.on('change', (c) => {
      if (c.structure) this.queueRebuild();
    });
    st.on('doc', () => {
      this.thumbs.clear();
      for (const t of this.tiles.values()) this.io.unobserve(t.el);
      this.tiles.clear();
      this.sel.clear();
      this.anchor = this.focusId = null;
      this.queueRebuild();
    });
    app.on('annotations', () => {
      this.thumbs.renew();
      for (const t of this.tiles.values()) {
        t.px = 0;
        t.cancel = undefined;
        this.io.unobserve(t.el);
        this.io.observe(t.el); // draws it if it is in view, and empties it if not
      }
    });
  }

  show() {
    const app = this.app;
    this.shown = true;
    app.shell.setPageSelectionProvider(() => this.explicit());
    app.store.clearSelection();
    this.rebuild();
    if (!this.sel.size || this.selectedBy === 'reading') {
      const cur = app.viewer?.currentPageId;
      if (cur && app.store.page(cur)) {
        this.select([cur], cur);
        this.selectedBy = 'reading';
      }
    }
    document.addEventListener('keydown', this.onKey, true);
    requestAnimationFrame(() => {
      if (!this.shown) return;
      this.scroll.focus({ preventScroll: true });
      if (this.focusId) this.reveal(this.focusId, true);
    });
  }

  hide() {
    this.shown = false;
    this.app.shell.setPageSelectionProvider(null);
    document.removeEventListener('keydown', this.onKey, true);
    this.cancelDrag();
    this.endFileDrag();
  }

  // ------------------------------------------------------------------ building

  private queueRebuild() {
    if (!this.shown) {
      this.dirty = true;
      return;
    }
    if (this.rebuildQueued) return;
    this.rebuildQueued = true;
    requestAnimationFrame(() => {
      this.rebuildQueued = false;
      this.rebuild();
    });
  }

  private rebuild() {
    this.dirty = false;
    const st = this.app.store;
    const pages = st.pages;
    this.emptyEl.hidden = st.isOpen;
    this.scroll.hidden = !st.isOpen;
    const keep = new Set(pages.map((p) => p.id));
    for (const [id, t] of this.tiles) {
      if (keep.has(id)) continue;
      this.io.unobserve(t.el);
      t.cancel?.();
      this.tiles.delete(id);
    }
    const frag = document.createDocumentFragment();
    pages.forEach((p, i) => {
      let t = this.tiles.get(p.id);
      if (!t) {
        t = this.makeTile(p);
        this.tiles.set(p.id, t);
      }
      this.updateTile(t, p, i);
      frag.append(t.el);
    });
    frag.append(this.marker);
    this.grid.replaceChildren(frag);
    for (const id of [...this.sel]) if (!keep.has(id)) this.sel.delete(id);
    if (this.focusId && !keep.has(this.focusId)) this.focusId = null;
    if (this.anchor && !keep.has(this.anchor)) this.anchor = null;
    this.boxes = null;
    this.paintSelection();
  }

  private makeTile(p: Page): Tile {
    const { h, svgEl } = this.app.ui;
    const img = h('img', { class: 'organize-img', alt: '', draggable: false, decoding: 'async' });
    const num = h('div', { class: 'organize-num' });
    const act = (icon: string, label: string, run: (ids: string[]) => void, danger = false) =>
      h('button', {
        class: `organize-tile-btn${danger ? ' danger' : ''}`,
        type: 'button',
        tabindex: '-1',
        title: label,
        'aria-label': label,
        onmousedown: (e: MouseEvent) => e.preventDefault(), // keep keyboard focus on the grid
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          const id = t.id;
          run(this.sel.has(id) ? this.explicit() : [id]);
        },
      }, svgEl(icon));
    const el = h('div', { class: 'organize-tile', role: 'option', id: `organize-tile-${p.id}`, dataset: { id: p.id } },
      h('div', { class: 'organize-frame' }, h('div', { class: 'organize-sheet' }, img)),
      num,
      h('div', { class: 'organize-tile-actions' },
        act(RotateCcw, 'Rotate left', (ids) => this.org.rotate(-90, ids)),
        act(RotateCw, 'Rotate right', (ids) => this.org.rotate(90, ids)),
        act(Trash2, 'Delete', (ids) => void this.org.deletePages(ids), true),
      ),
    );
    const t: Tile = { id: p.id, el, img, num, page: p, visible: false, px: 0 };
    const cached = this.thumbs.cached(p);
    if (cached) {
      img.src = cached.url;
      t.px = cached.px;
    }
    this.io.observe(el);
    return t;
  }

  private updateTile(t: Tile, p: Page, i: number) {
    t.page = p;
    const turned = p.rotate === 90 || p.rotate === 270;
    const rw = turned ? p.h : p.w;
    const rh = turned ? p.w : p.h;
    const long = Math.max(rw, rh) || 1;
    const s = t.el.style;
    s.setProperty('--fw', String(rw / long));
    s.setProperty('--fh', String(rh / long));
    s.setProperty('--iw', String(p.w / long));
    s.setProperty('--ih', String(p.h / long));
    s.setProperty('--rot', `${p.rotate}deg`);
    t.num.textContent = String(i + 1);
    const inches = (v: number) => (v / 72).toFixed(2).replace(/\.?0+$/, '');
    t.el.setAttribute('aria-label', `Page ${i + 1}${p.rotate ? `, rotated ${p.rotate}°` : ''}`);
    t.el.title = `Page ${i + 1} · ${inches(rw)} × ${inches(rh)} in`;
    if (t.visible) this.ensureThumb(t);
  }

  private ensureThumb(t: Tile) {
    const want = bucketPx(this.size);
    if (t.px >= want || t.cancel) return;
    const cached = this.thumbs.cached(t.page);
    if (cached && !t.img.src) {
      t.img.src = cached.url;
      t.px = cached.px;
      if (t.px >= want) return;
    }
    t.el.classList.toggle('loading', !t.img.src);
    let done = false;
    const cancel = this.thumbs.request(t.page, want, (url) => {
      done = true;
      t.cancel = undefined;
      if (t.img.src !== url) t.img.src = url;
      t.px = want;
      t.el.classList.remove('loading');
      if (t.visible && t.px < bucketPx(this.size)) this.ensureThumb(t);
    });
    if (!done) t.cancel = cancel;
  }

  private setSize(v: number) {
    this.size = clamp(Math.round(v), MIN_SIZE, MAX_SIZE);
    this.slider.value = String(this.size);
    this.root.style.setProperty('--organize-size', `${this.size}px`);
    this.boxes = null;
    this.saveSize();
  }

  private saveSize = debounce(() => {
    this.app.settings.set('organize.size', this.size);
    for (const t of this.tiles.values()) if (t.visible) this.ensureThumb(t);
  }, 200);

  /** Bigger or smaller thumbnails (Mod+Plus / Mod+Minus). */
  zoom(dir: 1 | -1) {
    this.setSize(this.size + dir * 32);
  }

  // ------------------------------------------------------------------ selection painting

  private paintSelection() {
    const focusVisible = this.root?.classList.contains('kbd');
    for (const t of this.tiles.values()) {
      const on = this.sel.has(t.id);
      t.el.classList.toggle('sel', on);
      t.el.setAttribute('aria-selected', on ? 'true' : 'false');
      t.el.classList.toggle('focus', focusVisible && t.id === this.focusId);
    }
    if (this.focusId && this.tiles.has(this.focusId)) this.scroll.setAttribute('aria-activedescendant', `organize-tile-${this.focusId}`);
    else this.scroll.removeAttribute('aria-activedescendant');
    const n = this.app.store.pages.length;
    const k = this.sel.size;
    this.countEl.textContent = !n ? '' : k ? `${k} of ${n} page${n === 1 ? '' : 's'} selected` : `${n} page${n === 1 ? '' : 's'}`;
  }

  private reveal(id: string, center = false) {
    const t = this.tiles.get(id);
    if (!t || !this.shown) return;
    t.el.scrollIntoView({ block: center ? 'center' : 'nearest', inline: 'nearest' });
  }

  private tileAt(target: EventTarget | null): string | null {
    const el = (target as HTMLElement | null)?.closest?.('.organize-tile') as HTMLElement | null;
    return el?.dataset.id || null;
  }

  private order() {
    return this.app.store.pages.map((p) => p.id);
  }

  private columns() {
    const L = this.layout();
    if (!L.length) return 1;
    let n = 1;
    while (n < L.length && L[n].top === L[0].top) n++;
    return n;
  }

  /** Move the focus (and selection) to index i. */
  private focusAt(i: number, mode: 'single' | 'range' | 'keep') {
    const ids = this.order();
    if (!ids.length) return;
    if (mode !== 'keep') this.selectedBy = 'person';
    const id = ids[clamp(i, 0, ids.length - 1)];
    if (mode === 'range') {
      const a = this.anchor ? ids.indexOf(this.anchor) : -1;
      this.sel = new Set(rangeBetween(a < 0 ? ids.indexOf(id) : a, ids.indexOf(id)).map((k) => ids[k]));
      if (a < 0) this.anchor = id;
    } else if (mode === 'single') {
      this.sel = new Set([id]);
      this.anchor = id;
    }
    this.focusId = id;
    this.paintSelection();
    this.reveal(id);
  }

  selectAll() {
    this.selectedBy = 'person';
    this.sel = new Set(this.order());
    this.paintSelection();
  }

  /** Open a page in the page view. */
  openPage(id: string) {
    const app = this.app;
    app.setMode('view');
    requestAnimationFrame(() => requestAnimationFrame(() => app.viewer.goToPage(id, { instant: true })));
  }

  /** Keyboard reordering: move the selection one step (or one row). */
  private moveSelectionBy(d: number) {
    const ids = this.selected();
    if (!ids.length) return;
    const order = this.order();
    const idx = ids.map((id) => order.indexOf(id));
    const at = d < 0 ? Math.max(0, Math.min(...idx) + d) : Math.min(order.length, Math.max(...idx) + d + 1);
    const moving = new Set(ids);
    if (isNoopMove(order, moving, at)) return;
    this.app.store.movePages(ids, moveTarget(order, moving, at), ids.length === 1 ? 'Move page' : 'Move pages');
    if (!this.sel.size) this.sel = new Set(ids);
    requestAnimationFrame(() => this.focusId && this.reveal(this.focusId));
  }

  // ------------------------------------------------------------------ keyboard

  private onKey = (e: KeyboardEvent) => {
    const st = this.app.store;
    if (!this.shown || !st.isOpen) return;
    const t = e.target as Node | null;
    const inGrid = t === this.scroll || (t instanceof HTMLElement && this.scroll.contains(t) && !(t instanceof HTMLButtonElement));
    if (!(t === document.body || t === document.documentElement || inGrid)) return;
    if (isTyping(e.target) || document.querySelector('.ui-backdrop, .ui-menu')) return;
    if (this.drag) {
      if (e.key === 'Escape') {
        this.cancelDrag();
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const ids = this.order();
    const cur = this.focusId ? ids.indexOf(this.focusId) : -1;
    const k = e.key;
    let handled = true;
    if (/^(Arrow|Home|End|Page| |Enter|ContextMenu|F10)/.test(k)) this.root.classList.add('kbd');
    if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
      const cols = this.columns();
      const d = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : k === 'ArrowUp' ? -cols : cols;
      if (mod && !e.shiftKey && !e.altKey) this.moveSelectionBy(d);
      else this.focusAt(cur < 0 ? 0 : cur + d, e.shiftKey ? 'range' : mod ? 'keep' : 'single');
    } else if (k === 'Home' || k === 'End') {
      this.focusAt(k === 'Home' ? 0 : ids.length - 1, e.shiftKey ? 'range' : 'single');
    } else if (k === 'PageUp' || k === 'PageDown') {
      const rows = Math.max(1, Math.floor(this.scroll.clientHeight / (this.size + 48)));
      this.focusAt((cur < 0 ? 0 : cur) + (k === 'PageUp' ? -1 : 1) * rows * this.columns(), e.shiftKey ? 'range' : 'single');
    } else if (k === ' ' && !e.altKey) {
      if (cur >= 0) {
        this.selectedBy = 'person';
        if (mod) this.sel.has(ids[cur]) ? this.sel.delete(ids[cur]) : this.sel.add(ids[cur]);
        else this.sel = new Set([ids[cur]]);
        this.anchor = ids[cur];
        this.paintSelection();
      }
    } else if (k === 'Enter' && !mod) {
      if (cur >= 0) this.openPage(ids[cur]);
    } else if ((k === 'Delete' || k === 'Backspace') && !e.altKey) {
      const sel = this.selected();
      if (sel.length) void this.org.deletePages(sel);
    } else if (k === 'Escape') {
      if (this.sel.size) {
        this.sel.clear();
        this.paintSelection();
      } else handled = false;
    } else if (k === 'ContextMenu' || (e.shiftKey && k === 'F10')) {
      const tile = this.focusId ? this.tiles.get(this.focusId) : null;
      const r = (tile?.el || this.scroll).getBoundingClientRect();
      if (this.focusId && !this.sel.has(this.focusId)) this.select([this.focusId], this.focusId);
      this.showMenu(r.left + r.width / 2, r.top + r.height / 2, !!tile);
    } else if (mod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'a') {
      this.selectAll();
    } else if (mod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'd') {
      this.org.duplicate(this.selected());
    } else if (mod && !e.altKey && !e.shiftKey && (k === '=' || k === '+')) {
      this.zoom(1);
    } else if (mod && !e.altKey && !e.shiftKey && k === '-') {
      this.zoom(-1);
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // ------------------------------------------------------------------ pointer: select & drag

  private onPointerDown(e: PointerEvent) {
    if (e.button !== 0 || !this.app.store.isOpen) return;
    if ((e.target as HTMLElement).closest('.organize-tile-actions')) return;
    if (e.pointerType === 'touch' || (e.pointerType === 'pen' && navigator.maxTouchPoints > 0)) {
      this.onTouchDown(e);
      return;
    }
    this.selectedBy = 'person';
    this.root.classList.remove('kbd');
    this.scroll.focus({ preventScroll: true });
    const id = this.tileAt(e.target);
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (!id) {
      const onScrollbar = e.target === this.scroll && (e.offsetX >= this.scroll.clientWidth || e.offsetY >= this.scroll.clientHeight);
      if (!mod && !e.shiftKey && !onScrollbar && this.sel.size) {
        this.sel.clear();
        this.paintSelection();
      }
      return;
    }
    e.preventDefault();
    let pendingSingle = false;
    if (e.shiftKey) {
      const ids = this.order();
      const a = this.anchor ? ids.indexOf(this.anchor) : -1;
      const range = rangeBetween(a < 0 ? ids.indexOf(id) : a, ids.indexOf(id)).map((k) => ids[k]);
      this.sel = mod ? new Set([...this.sel, ...range]) : new Set(range);
      if (a < 0) this.anchor = id;
    } else if (mod) {
      if (this.sel.has(id)) this.sel.delete(id);
      else this.sel.add(id);
      this.anchor = id;
    } else if (this.sel.has(id)) {
      pendingSingle = true;
      this.anchor = id;
    } else {
      this.sel = new Set([id]);
      this.anchor = id;
    }
    this.focusId = id;
    this.paintSelection();
    if (!this.sel.has(id)) return;

    const sx = e.clientX;
    const sy = e.clientY;
    const pid = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!this.drag) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        pendingSingle = false;
        this.startDrag(ev);
      }
      if (this.drag) {
        this.drag.x = ev.clientX;
        this.drag.y = ev.clientY;
        this.updateDrag();
      }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (this.drag) this.finishDrag(ev.type === 'pointerup');
      else if (pendingSingle) {
        this.sel = new Set([id]);
        this.paintSelection();
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  /**
   * Fingers: tap pages to add or remove them from the selection, double-tap to open one, swipe to scroll,
   * hold and drag to move. Holding still opens the menu (the long press in ui/touch.ts).
   */
  private onTouchDown(e: PointerEvent) {
    if (!e.isPrimary) return;
    const id = this.tileAt(e.target);
    const pid = e.pointerId;
    const { clientX: sx, clientY: sy } = e;
    const HOLD_MS = 300;
    let held = false;
    let moved = false;
    this.root.classList.remove('kbd');
    const hold = id
      ? setTimeout(() => {
          held = true;
          if (!this.sel.has(id)) {
            this.sel = new Set([id]);
            this.selectedBy = 'app';
          }
          this.focusId = this.anchor = id;
          this.paintSelection();
          this.tiles.get(id)?.el.classList.add('held');
        }, HOLD_MS)
      : undefined;
    // Once the page is held, the browser must not scroll with this finger.
    const block = (ev: TouchEvent) => held && ev.cancelable && ev.preventDefault();
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 8) return;
      moved = true;
      clearTimeout(hold);
      if (!held) return;
      if (!this.drag) {
        this.app.ui.closeMenu();
        this.startDrag(ev);
      }
      if (this.drag) {
        this.drag.x = ev.clientX;
        this.drag.y = ev.clientY;
        this.updateDrag();
      }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      clearTimeout(hold);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      this.scroll.removeEventListener('touchmove', block);
      if (id) this.tiles.get(id)?.el.classList.remove('held');
      if (this.drag) this.finishDrag(ev.type === 'pointerup');
      else if (ev.type === 'pointerup' && !moved && !held) this.tapTile(id);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    this.scroll.addEventListener('touchmove', block, { passive: false });
  }

  private tapTile(id: string | null) {
    const now = performance.now();
    const last = this.lastTap;
    if (id && last?.id === id && now - last.t < 350) {
      // The first tap was half of a double tap, not a choice: take back what it did.
      this.sel = last.sel;
      this.selectedBy = last.by;
      this.lastTap = null;
      this.paintSelection();
      this.openPage(id);
      return;
    }
    this.lastTap = { id, t: now, sel: new Set(this.sel), by: this.selectedBy };
    if (this.selectedBy !== 'person') this.sel.clear();
    this.selectedBy = 'person';
    if (!id) this.sel.clear();
    else if (this.sel.has(id)) this.sel.delete(id);
    else this.sel.add(id);
    if (id) this.focusId = this.anchor = id;
    this.paintSelection();
  }

  private startDrag(ev: PointerEvent) {
    const { h } = this.app.ui;
    const ids = this.explicit();
    if (!ids.length) return;
    const first = this.tiles.get(this.focusId && this.sel.has(this.focusId) ? this.focusId : ids[0]);
    const ghost = h('div', { class: 'organize-ghost', 'aria-hidden': 'true' });
    if (first?.img.src) ghost.append(h('img', { src: first.img.src, alt: '', style: `transform: rotate(${first.page.rotate}deg)` }));
    if (ids.length > 1) ghost.append(h('span', { class: 'organize-ghost-count' }, String(ids.length)));
    document.body.append(ghost);
    this.root.classList.add('organize-dragging');
    for (const id of ids) this.tiles.get(id)?.el.classList.add('moving');
    this.drag = { ids, ghost, x: ev.clientX, y: ev.clientY, raf: 0, at: -1 };
    const tick = () => {
      if (!this.drag) return;
      const r = this.scroll.getBoundingClientRect();
      const edge = 56;
      let dy = 0;
      if (this.drag.y < r.top + edge) dy = -Math.ceil((r.top + edge - this.drag.y) / 3);
      else if (this.drag.y > r.bottom - edge) dy = Math.ceil((this.drag.y - (r.bottom - edge)) / 3);
      if (dy) {
        this.scroll.scrollTop += dy;
        this.updateDrag();
      }
      this.drag.raf = requestAnimationFrame(tick);
    };
    this.drag.raf = requestAnimationFrame(tick);
    this.updateDrag();
  }

  private updateDrag() {
    const d = this.drag;
    if (!d) return;
    d.ghost.style.transform = `translate(${d.x + 14}px, ${d.y + 14}px)`;
    d.at = this.insertIndexAt(d.x, d.y);
    const noop = isNoopMove(this.order(), new Set(d.ids), d.at);
    this.showMarker(noop ? -1 : d.at);
  }

  private finishDrag(commit: boolean) {
    const d = this.drag;
    if (!d) return;
    this.cancelDrag();
    if (!commit || d.at < 0) return;
    const order = this.order();
    const moving = new Set(d.ids);
    if (isNoopMove(order, moving, d.at)) return;
    this.app.store.movePages(d.ids, moveTarget(order, moving, d.at), d.ids.length === 1 ? 'Move page' : 'Move pages');
  }

  private cancelDrag() {
    const d = this.drag;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    d.ghost.remove();
    this.drag = null;
    this.root.classList.remove('organize-dragging');
    for (const t of this.tiles.values()) t.el.classList.remove('moving');
    this.showMarker(-1);
  }

  // ------------------------------------------------------------------ insertion maths

  private layout(): Box[] {
    if (this.boxes) return this.boxes;
    const out: Box[] = [];
    for (const p of this.app.store.pages) {
      const el = this.tiles.get(p.id)?.el;
      if (!el) continue;
      out.push({ left: el.offsetLeft, top: el.offsetTop, right: el.offsetLeft + el.offsetWidth, bottom: el.offsetTop + el.offsetHeight });
    }
    return (this.boxes = out);
  }

  /** Insertion index (0..n) for a client point. */
  private insertIndexAt(cx: number, cy: number): number {
    const L = this.layout();
    if (!L.length) return 0;
    const g = this.grid.getBoundingClientRect();
    const x = cx - g.left;
    const y = cy - g.top;
    let rowTop = L[0].top;
    let best = Infinity;
    for (const b of L) {
      const dist = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
      if (dist < best) {
        best = dist;
        rowTop = b.top;
        if (!dist) break;
      }
    }
    let last = -1;
    for (let i = 0; i < L.length; i++) {
      if (L[i].top !== rowTop) {
        if (last >= 0) break;
        continue;
      }
      last = i;
      if (x < (L[i].left + L[i].right) / 2) return i;
    }
    return last + 1;
  }

  private showMarker(at: number) {
    const L = this.layout();
    if (at < 0 || !L.length) {
      this.marker.hidden = true;
      return;
    }
    let x: number;
    let b: Box;
    if (at < L.length) {
      b = L[at];
      x = at > 0 && L[at - 1].top === b.top ? (L[at - 1].right + b.left) / 2 : b.left - GAP / 2;
    } else {
      b = L[L.length - 1];
      x = b.right + GAP / 2;
    }
    this.marker.hidden = false;
    this.marker.style.transform = `translate(${x - 2}px, ${b.top}px)`;
    this.marker.style.height = `${b.bottom - b.top}px`;
  }

  // ------------------------------------------------------------------ files dropped on the grid

  private onFileDragOver(e: DragEvent) {
    if (!this.app.store.isOpen || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    this.root.classList.add('organize-dropping');
    this.showMarker(this.insertIndexAt(e.clientX, e.clientY));
  }

  private endFileDrag() {
    this.root?.classList.remove('organize-dropping');
    if (!this.drag) this.showMarker(-1);
  }

  private async onFileDrop(e: DragEvent) {
    const list = Array.from(e.dataTransfer?.files || []);
    if (!this.app.store.isOpen || !list.length) return;
    e.preventDefault();
    (e as any).inkpadHandled = true;
    const at = this.insertIndexAt(e.clientX, e.clientY);
    this.endFileDrag();
    const files = await Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), type: f.type, path: (window as any).inkpadDesktop?.pathForFile?.(f) || undefined })));
    await this.org.insertFiles(files, at);
  }

  // ------------------------------------------------------------------ context menu

  private onContextMenu(e: MouseEvent) {
    if (!this.app.store.isOpen) return;
    e.preventDefault();
    const id = this.tileAt(e.target);
    if (id && !this.sel.has(id)) this.select([id], id);
    this.showMenu(e.clientX, e.clientY, !!id);
  }

  private showMenu(x: number, y: number, onPage: boolean) {
    const app = this.app;
    const org = this.org;
    const ids = this.selected();
    const n = ids.length;
    const pages = n > 1 ? `${n} Pages` : 'Page';
    const items: MenuItem[] = onPage && n
      ? [
          { label: 'Open in Page View', run: () => this.openPage(this.focusId && ids.includes(this.focusId) ? this.focusId : ids[0]), shortcut: 'Enter' },
          '-',
          { label: `Rotate ${pages} Left`, icon: RotateCcw, run: () => org.rotate(-90, ids) },
          { label: `Rotate ${pages} Right`, icon: RotateCw, run: () => org.rotate(90, ids) },
          { label: `Duplicate ${pages}`, icon: CopyPlus, shortcut: 'Mod+D', run: () => org.duplicate(ids) },
          '-',
          { label: 'Insert Pages from File…', icon: FilePlus, run: () => void org.insertFromFile() },
          { label: 'Insert Blank Page…', icon: FilePlusCorner, run: () => void org.insertBlank() },
          { label: `Replace ${pages}…`, icon: Replace, run: () => void org.replace() },
          { label: `Extract ${pages}…`, icon: FileOutput, run: () => void org.extract() },
          { label: n > 1 ? 'Reverse Selected Pages' : 'Reverse Page Order', run: () => org.reverse() },
          '-',
          { label: `Delete ${pages}`, icon: Trash2, danger: true, run: () => void org.deletePages(ids), disabled: n >= app.store.pages.length },
        ]
      : [
          { label: 'Insert Pages from File…', icon: FilePlus, run: () => void org.insertFromFile() },
          { label: 'Insert Blank Page…', icon: FilePlusCorner, run: () => void org.insertBlank() },
          '-',
          { label: 'Select All', shortcut: 'Mod+A', run: () => this.selectAll() },
          { label: 'Reverse Page Order', run: () => org.reverse() },
        ];
    app.ui.contextMenu(x, y, items);
  }
}
