/**
 * Document search: progressive, cached search over app.getTextItems for every page,
 * the 'search' page layer that paints hits, and current-hit navigation.
 */
import type { App } from '../../core/app';
import { Emitter } from '../../core/events';
import type { PageView } from '../../ui/viewer';
import { h } from '../../core/ui';
import { buildPageText, buildQueryRegex, findInPage, type PageText, type SearchOptions, type TextMatch } from './match';

export interface Hit {
  pageId: string;
  m: TextMatch;
}

export interface SearchEvents {
  /** Results, progress or query changed. */
  update: void;
  /** Current hit changed. */
  current: number;
}

const yieldNow = () => new Promise<void>((r) => setTimeout(r, 0));

export class SearchController extends Emitter<SearchEvents> {
  query = '';
  opts: SearchOptions = {};
  hits: Hit[] = [];
  current = -1;
  /** Pages scanned so far / total, while running. */
  scanned = 0;
  total = 0;
  running = false;
  /** Increments on every (re)run. */
  gen = 0;
  private cache = new Map<string, Promise<PageText>>();
  private byPage = new Map<string, TextMatch[]>();
  private layerEls = new Map<string, { el: HTMLElement; pv: PageView }>();
  private wantKey: string | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private app: App) {
    super();
    const st = app.store;
    st.on('doc', () => {
      this.cache.clear();
      this.clear();
    });
    st.on('change', (c) => {
      if (c.live) return;
      if (c.pages === 'all') this.cache.clear();
      else c.pages?.forEach((id) => this.cache.delete(id));
      if (c.structure && this.query) void this.run(true);
    });
  }

  /** Cached searchable text of a page. */
  pageText(pageId: string): Promise<PageText> {
    let p = this.cache.get(pageId);
    if (!p) {
      p = this.app.getTextItems(pageId).then(buildPageText, () => buildPageText([]));
      this.cache.set(pageId, p);
    }
    return p;
  }

  hitsOn(pageId: string) {
    return this.byPage.get(pageId) || [];
  }

  currentHit(): Hit | null {
    return this.hits[this.current] || null;
  }

  set(query: string, opts: SearchOptions = this.opts) {
    const same = query.trim() === this.query.trim() && !!opts.matchCase === !!this.opts.matchCase && !!opts.wholeWords === !!this.opts.wholeWords;
    this.query = query;
    this.opts = { ...opts };
    if (!same) void this.run(false);
  }

  clear() {
    this.gen++;
    this.query = '';
    this.hits = [];
    this.byPage.clear();
    this.current = -1;
    this.running = false;
    this.scanned = this.total = 0;
    this.redrawAll();
    this.emit('update');
    this.emit('current', -1);
  }

  /** (Re)run the search. `keep` tries to keep the current hit (structure changes). */
  async run(keep: boolean) {
    const gen = ++this.gen;
    const cur = this.currentHit();
    this.wantKey = keep && cur ? `${cur.pageId}:${cur.m.start}` : null;
    const re = buildQueryRegex(this.query, this.opts);
    const prevPages = [...this.byPage.keys()];
    this.hits = [];
    this.byPage.clear();
    this.current = -1;
    prevPages.forEach((id) => this.redraw(id));
    if (!re || !this.app.store.isOpen) {
      this.running = false;
      this.scanned = this.total = 0;
      this.emit('update');
      this.emit('current', -1);
      return;
    }
    const pages = this.app.store.pages.map((p) => p.id);
    const startIdx = this.app.viewer?.currentPageIndex() ?? 0;
    this.running = true;
    this.total = pages.length;
    this.scanned = 0;
    this.emit('update');
    let last = performance.now();
    for (let i = 0; i < pages.length; i++) {
      const id = pages[i];
      const pt = await this.pageText(id);
      if (gen !== this.gen) return;
      const ms = findInPage(pt, re);
      this.scanned = i + 1;
      if (ms.length) {
        this.byPage.set(id, ms);
        for (const m of ms) this.hits.push({ pageId: id, m });
        this.redraw(id);
        if (this.current < 0) {
          const k = this.wantKey ? this.hits.findIndex((x) => `${x.pageId}:${x.m.start}` === this.wantKey) : -1;
          if (k >= 0) this.setCurrent(k, false);
          else if (!this.wantKey && i >= startIdx) this.setCurrent(this.hits.length - ms.length, true);
        }
      }
      this.scheduleEmit();
      if (performance.now() - last > 12) {
        await yieldNow();
        if (gen !== this.gen) return;
        last = performance.now();
      }
    }
    this.running = false;
    if (this.current < 0 && this.hits.length) this.setCurrent(0, !this.wantKey);
    this.flushEmit();
  }

  private scheduleEmit() {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => this.flushEmit(), 120);
  }

  private flushEmit() {
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    this.emit('update');
  }

  setCurrent(i: number, reveal = true) {
    const prev = this.currentHit();
    this.current = this.hits.length ? ((i % this.hits.length) + this.hits.length) % this.hits.length : -1;
    const cur = this.currentHit();
    if (prev && prev.pageId !== cur?.pageId) this.redraw(prev.pageId);
    if (cur) {
      this.redraw(cur.pageId);
      if (reveal) this.reveal(cur);
    }
    this.emit('current', this.current);
  }

  next() {
    if (this.hits.length) this.setCurrent(this.current + 1);
  }
  prev() {
    if (this.hits.length) this.setCurrent(this.current < 0 ? -1 : this.current - 1);
  }

  /** Scroll the hit into view unless it already is fully visible. */
  private reveal(hit: Hit) {
    const v = this.app.viewer;
    const r = hit.m.rects[0];
    if (!v || !r) return;
    const pv = v.pageView(hit.pageId);
    if (pv) {
      const box = v.el.getBoundingClientRect();
      const a = v.pageToClient(pv, r.x, r.y);
      const b = v.pageToClient(pv, r.x + r.w, r.y + r.h);
      const top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y), left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
      if (top >= box.top + 8 && bottom <= box.bottom - 8 && left >= box.left && right <= box.right) return;
      v.goToPage(hit.pageId, { y: r.y, x: r.x });
      // Horizontal scroll when zoomed in.
      requestAnimationFrame(() => {
        const c = v.pageToClient(pv, r.x, r.y);
        const bx = v.el.getBoundingClientRect();
        if (c.x < bx.left + 16 || c.x > bx.right - 16) v.el.scrollBy({ left: c.x - (bx.left + bx.width / 3) });
      });
    } else v.goToPage(hit.pageId, { y: r.y });
  }

  // ------------------------------------------------------------------ page layer

  layerRender(el: HTMLElement, pv: PageView) {
    this.layerEls.set(pv.id, { el, pv });
    this.draw(el, pv);
  }

  layerDestroy(pv: PageView) {
    this.layerEls.delete(pv.id);
  }

  private redraw(pageId: string) {
    const l = this.layerEls.get(pageId);
    if (l && l.el.isConnected) this.draw(l.el, l.pv);
  }

  private redrawAll() {
    for (const id of this.layerEls.keys()) this.redraw(id);
  }

  private draw(el: HTMLElement, pv: PageView) {
    const ms = this.byPage.get(pv.id);
    if (!ms?.length) {
      if (el.firstChild) el.replaceChildren();
      return;
    }
    const s = pv.scale;
    const cur = this.currentHit();
    const frag = document.createDocumentFragment();
    for (const m of ms) {
      const isCur = cur?.m === m;
      for (const r of m.rects) {
        const pad = Math.max(1, r.h * 0.08) * s;
        frag.append(h('div', {
          class: `navigate-hit${isCur ? ' navigate-hit-current' : ''}`,
          style: `left:${r.x * s - pad / 2}px;top:${r.y * s - pad / 2}px;width:${r.w * s + pad}px;height:${r.h * s + pad}px`,
        }));
      }
    }
    el.replaceChildren(frag);
  }
}
