/**
 * Comments panel (right sidebar): every comment object (ObjectType.isComment or o.comment/replies)
 * grouped by page, with type, author, date, reply count and status; search, status filter and sort.
 * Click selects the object and scrolls to it; Enter / double-click opens its thread.
 * Annotations already in the opened file are listed read-only (loaded lazily, page by page).
 */
import { CircleCheck, MessageSquare } from 'lucide-static';
import type { App } from '../../core/app';
import { getPdfPage } from '../../core/pdf';
import type { Obj, Page, Rect } from '../../core/types';
import { h, svgEl } from '../../core/ui';
import { debounce, nextFrame } from '../../core/util';
import {
  entriesFromAnnots,
  filterEntries,
  fmtDateTime,
  groupByPage,
  isCommentObj,
  makeHaystack,
  objText,
  relTime,
  repliesAsNotes,
  sortEntries,
  type CommentEntry,
  type RawAnnot,
  type SortKey,
} from './model';
import { noteIconSvg } from './render';
import { openThread } from './thread';

/** Panel entry for an object, or null when it is not a comment. */
export function entryFromObj(app: App, page: Page, pageIndex: number, o: Obj): CommentEntry | null {
  const type = app.registry.objectTypes.get(o.type);
  if (!isCommentObj(o, type?.isComment)) return null;
  let title = type?.label || o.type;
  try {
    title = type?.describe?.(o) || title;
  } catch {
    /* ignore */
  }
  const replies = (Array.isArray(o.replies) ? o.replies : []).map((r: any) => ({ id: r.id, author: String(r.author || ''), text: String(r.text || ''), date: r.created ?? null }));
  const e: CommentEntry = {
    key: `obj:${o.id}`,
    source: 'obj',
    pageId: page.id,
    pageIndex,
    objId: o.id,
    type: o.type,
    typeLabel: type?.label || o.type,
    title,
    text: objText(o),
    author: String(o.author || ''),
    date: o.modified ?? o.created ?? null,
    created: o.created ?? null,
    replies,
    status: o.status === 'resolved' ? 'resolved' : 'open',
    rect: { x: o.x, y: o.y, w: o.w, h: o.h },
    color: typeof o.color === 'string' ? o.color : null,
    haystack: '',
  };
  e.haystack = makeHaystack(e);
  return e;
}

export class CommentsPanel {
  private el!: HTMLElement;
  private list!: HTMLElement;
  private countEl!: HTMLElement;
  private search!: HTMLInputElement;
  private q = '';
  private status: '' | 'open' | 'resolved' = '';
  private sort: SortKey = 'page';
  private dirty = true;
  private docEntries = new Map<string, CommentEntry[]>();
  private docLoading = false;
  private docGen = 0;
  private schedule = debounce(() => this.render(), 120);

  constructor(private app: App) {}

  mount(el: HTMLElement) {
    const app = this.app;
    this.el = el;
    el.classList.add('comments-panel');
    this.search = h('input', { class: 'ui-input comments-search', type: 'search', placeholder: 'Search comments', 'aria-label': 'Search comments' });
    this.search.addEventListener('input', () => {
      this.q = this.search.value;
      this.render();
    });
    const status = h('select', { class: 'ui-input comments-filter', 'aria-label': 'Filter by status' },
      h('option', { value: '' }, 'All'), h('option', { value: 'open' }, 'Open'), h('option', { value: 'resolved' }, 'Resolved'));
    status.addEventListener('change', () => {
      this.status = status.value as any;
      this.render();
    });
    const sort = h('select', { class: 'ui-input comments-filter', 'aria-label': 'Sort comments' },
      h('option', { value: 'page' }, 'By page'), h('option', { value: 'newest' }, 'Newest'), h('option', { value: 'oldest' }, 'Oldest'), h('option', { value: 'author' }, 'Author'));
    sort.addEventListener('change', () => {
      this.sort = sort.value as SortKey;
      this.render();
    });
    this.countEl = h('div', { class: 'comments-count', 'aria-live': 'polite' });
    this.list = h('div', { class: 'comments-list', role: 'list', 'aria-label': 'Comments' });
    el.append(h('div', { class: 'comments-tools' }, this.search, h('div', { class: 'comments-row' }, status, sort)), this.countEl, this.list);

    app.store.on('change', (c) => !c.live && this.invalidate());
    app.store.on('selection', () => this.markSelection());
    app.store.on('doc', () => {
      this.docGen++;
      this.docEntries.clear();
      this.invalidate();
    });
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.render();
  }

  private visible() {
    return !!this.el && this.el.isConnected && !this.el.closest('[hidden]');
  }

  invalidate() {
    this.dirty = true;
    if (this.visible()) this.schedule();
  }

  onShow() {
    if (this.dirty) this.render();
    void this.loadDocComments();
  }

  private objEntries(): CommentEntry[] {
    const out: CommentEntry[] = [];
    this.app.store.pages.forEach((p, i) => {
      for (const o of p.objs) {
        const e = entryFromObj(this.app, p, i, o);
        if (e) out.push(e);
      }
    });
    return out;
  }

  render() {
    if (!this.el) return;
    this.dirty = false;
    const app = this.app;
    if (!app.store.isOpen) {
      this.countEl.textContent = '';
      this.list.replaceChildren(h('p', { class: 'comments-empty' }, 'Open a PDF to see its comments.'));
      return;
    }
    // Re-index document entries to the current page order, without the ones that were taken off.
    const pageIndex = new Map(app.store.pages.map((p, i) => [p.id, i]));
    const removed = app.removedAnnotations;
    const doc: CommentEntry[] = [];
    for (const [pid, list] of this.docEntries) {
      const i = pageIndex.get(pid);
      if (i === undefined) continue;
      for (const e of list) {
        const left = !removed?.(e.type) ? [e] : removed('Text') ? [] : repliesAsNotes(e);
        for (const c of left) doc.push({ ...c, pageIndex: i });
      }
    }
    const all = [...this.objEntries(), ...doc];
    const shown = sortEntries(filterEntries(all, { q: this.q, status: this.status }), this.sort);
    this.countEl.textContent = all.length
      ? shown.length === all.length ? `${all.length} comment${all.length === 1 ? '' : 's'}` : `${shown.length} of ${all.length} comments`
      : '';
    if (!all.length) {
      this.list.replaceChildren(h('div', { class: 'comments-empty' },
        svgEl(MessageSquare, 'comments-empty-icon'),
        h('p', null, 'No comments yet.'),
        h('p', { class: 'comments-hint' }, 'Add a sticky note (N), highlight text (U) or draw (P). Right-click anything to add a comment.')));
      return;
    }
    if (!shown.length) {
      this.list.replaceChildren(h('p', { class: 'comments-empty' }, 'No comments match.'));
      return;
    }
    const groups = this.sort === 'page' ? groupByPage(shown) : [{ pageId: '', pageIndex: -1, items: shown }];
    this.list.replaceChildren(...groups.map((g) => h('section', { class: 'comments-group' },
      g.pageIndex >= 0 ? h('h3', { class: 'comments-page' }, `Page ${g.pageIndex + 1}`, h('span', null, String(g.items.length))) : null,
      g.items.map((e) => this.card(e)))));
    this.markSelection();
  }

  private card(e: CommentEntry): HTMLElement {
    const app = this.app;
    const o = e.objId ? app.store.obj(e.objId) : undefined;
    const icon = o?.type === 'note' ? noteIconSvg(o.icon, o.color, 'comments-card-noteicon') : h('span', { class: 'comments-card-dot', style: e.color && /^#[0-9a-f]{3,8}$/i.test(e.color) ? `background:${e.color}` : '' });
    const reply = e.replies.length;
    const meta = h('div', { class: 'comments-card-meta' },
      h('strong', null, e.author || 'Unknown author'),
      e.date ? h('span', { title: fmtDateTime(e.date) }, relTime(e.date)) : null,
      this.sort !== 'page' ? h('span', null, `p. ${e.pageIndex + 1}`) : null);
    const card = h('div', {
      class: `comments-card${e.status === 'resolved' ? ' resolved' : ''}${e.source === 'doc' ? ' doc' : ''}`,
      role: 'listitem',
      tabIndex: 0,
      dataset: { key: e.key, id: e.objId || '' },
      'aria-label': `${e.title} by ${e.author || 'unknown author'}, page ${e.pageIndex + 1}${reply ? `, ${reply} repl${reply === 1 ? 'y' : 'ies'}` : ''}${e.status === 'resolved' ? ', resolved' : ''}`,
    },
      h('div', { class: 'comments-card-head' }, icon, h('span', { class: 'comments-card-title' }, e.title), e.status === 'resolved' ? svgEl(CircleCheck, 'comments-card-ok') : null),
      meta,
      e.text ? h('div', { class: 'comments-card-text' }, e.text) : null,
      reply || e.source === 'doc' ? h('div', { class: 'comments-card-foot' },
        reply ? h('span', null, `${reply} repl${reply === 1 ? 'y' : 'ies'}`) : null,
        e.source === 'doc' ? h('span', { class: 'comments-card-tag', title: 'Already in the file (read-only)' }, 'In file') : null) : null,
    );
    card.addEventListener('click', () => this.activate(e, false));
    card.addEventListener('dblclick', () => this.activate(e, true));
    return card;
  }

  private activate(e: CommentEntry, open: boolean) {
    const app = this.app;
    if (e.objId && app.store.obj(e.objId)) {
      if (app.activeView !== 'pages') app.showView('pages');
      app.store.select([e.objId]);
      app.viewer.revealRect(e.pageId, e.rect, !open);
      if (open) setTimeout(() => openThread(e.objId!, 'reply'), 300);
    } else {
      app.viewer.revealRect(e.pageId, e.rect);
    }
  }

  private onKey(ev: KeyboardEvent) {
    const card = (ev.target as HTMLElement).closest('.comments-card') as HTMLElement | null;
    if (!card) return;
    const cards = [...this.list.querySelectorAll<HTMLElement>('.comments-card')];
    const i = cards.indexOf(card);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      cards[Math.max(0, Math.min(cards.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      card.click();
      if (ev.key === 'Enter' && card.dataset.id) setTimeout(() => openThread(card.dataset.id!, 'reply'), 300);
    }
  }

  private markSelection() {
    if (!this.list) return;
    const sel = new Set(this.app.store.selection);
    for (const c of this.list.querySelectorAll<HTMLElement>('.comments-card')) {
      const on = !!c.dataset.id && sel.has(c.dataset.id);
      c.classList.toggle('on', on);
      if (on && sel.size === 1 && !c.contains(document.activeElement)) c.scrollIntoView?.({ block: 'nearest' });
    }
  }

  /** Read annotations already in the file, page by page, yielding to keep the UI responsive. */
  private async loadDocComments() {
    if (this.docLoading || !this.app.store.isOpen) return;
    this.docLoading = true;
    const gen = this.docGen;
    try {
      const pages = [...this.app.store.pages];
      let found = false;
      for (let i = 0; i < pages.length; i++) {
        if (gen !== this.docGen) return;
        const p = pages[i];
        if (this.docEntries.has(p.id)) continue;
        const list = await this.pageDocEntries(p).catch(() => []);
        this.docEntries.set(p.id, list);
        if (list.length) found = true;
        if (i % 8 === 7) {
          if (found) this.invalidate(), (found = false);
          await nextFrame();
        }
      }
      if (found) this.invalidate();
    } finally {
      this.docLoading = false;
    }
  }

  private async pageDocEntries(p: Page): Promise<CommentEntry[]> {
    const src = this.app.store.source(p.src);
    if (!src) return [];
    const pg = await getPdfPage(src, p.index);
    const vp = pg.getViewport({ scale: 1 });
    const raw = (await pg.getAnnotations({ intent: 'display' })) as RawAnnot[];
    if (!raw.length) return [];
    const toDisplay = (r: number[]): Rect => {
      const [x1, y1] = vp.convertToViewportPoint(r[0], r[1]);
      const [x2, y2] = vp.convertToViewportPoint(r[2], r[3]);
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    };
    return entriesFromAnnots(raw, { id: p.id, index: 0 }, toDisplay);
  }
}
