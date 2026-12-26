/**
 * Comments feature: the inline thread popover. Anchored next to a sticky note (or any object with a
 * comment), it edits the text, shows the replies thread, takes new replies and resolves/reopens.
 *
 * It lives inside the viewer's scroll container (outside the page boxes), so it scrolls with the
 * page, is never rotated or clipped by a page, and never interferes with selection or dragging.
 * Text edits are committed as one undo step (on blur, close, ⌘/Ctrl+Enter or a viewer commit).
 */
import { CircleCheck, Ellipsis, MessageSquareText, Trash2, X } from 'lucide-static';
import type { App } from '../../core/app';
import type { ChangeInfo, Obj } from '../../core/types';
import { contextMenu, h, isMac, svgEl, toast } from '../../core/ui';
import { uid } from '../../core/util';
import { fmtDateTime, notePalette, objText, relTime, type Reply } from './model';
import { noteIconSvg } from './render';

export type PopoverFocus = 'text' | 'reply' | null;

export function toggleStatus(app: App, id: string) {
  const o = app.store.obj(id);
  if (!o) return;
  const resolved = o.status === 'resolved';
  app.store.updateObj(id, { status: resolved ? 'open' : 'resolved', statusBy: app.author(), statusAt: Date.now() }, resolved ? 'Reopen comment' : 'Resolve comment');
}

/** True when the object itself is the comment (notes, stamps, markup, drawings): deleting the thread deletes it. */
export function ownsThread(app: App, o: Obj) {
  return !!app.registry.objectTypes.get(o.type)?.isComment;
}

/** Delete a comment object, or just the comment thread of another object. Offers Undo. */
export function deleteThread(app: App, id: string) {
  const o = app.store.obj(id);
  if (!o) return;
  if (ownsThread(app, o)) {
    const label = app.registry.objectTypes.get(o.type)?.label || 'Comment';
    app.store.removeObjs([id], `Delete ${label.toLowerCase()}`);
    toast(`${label} deleted`, { action: { label: 'Undo', run: () => void app.run('undo') } });
  } else {
    app.store.updateObj(id, { comment: undefined, replies: undefined, status: undefined, statusBy: undefined, statusAt: undefined }, 'Delete comment');
    toast('Comment deleted', { action: { label: 'Undo', run: () => void app.run('undo') } });
  }
}

/** Add a reply to an object's thread (one undo step). */
export function addReply(app: App, id: string, text: string) {
  const o = app.store.obj(id);
  const t = text.trim();
  if (!o || !t) return;
  const r: Reply = { id: uid('r'), author: app.author(), text: t, created: Date.now() };
  app.store.updateObj(id, { replies: [...(Array.isArray(o.replies) ? o.replies : []), r] }, 'Reply');
}

export function removeReply(app: App, id: string, replyId: string) {
  const o = app.store.obj(id);
  if (!o || !Array.isArray(o.replies)) return;
  const next = o.replies.filter((r: Reply) => r.id !== replyId);
  app.store.updateObj(id, { replies: next.length ? next : undefined }, 'Delete reply');
}

/** Set an object's comment text (notes: the note body). Returns true when something changed. */
export function setCommentText(app: App, id: string, value: string): boolean {
  const o = app.store.obj(id);
  if (!o) return false;
  const isNote = o.type === 'note';
  const cur = objText(o);
  const next = isNote ? value : value.trim() ? value : '';
  if (next === cur) return false;
  const patch: Partial<Obj> = isNote ? { text: next } : { comment: next || undefined };
  if (!isNote && next && !o.author) patch.author = app.author();
  app.store.updateObj(id, patch, isNote ? 'Edit note' : cur ? (next ? 'Edit comment' : 'Delete comment') : 'Add comment');
  return true;
}

function autoGrow(t: HTMLTextAreaElement, max = 220) {
  t.style.height = 'auto';
  t.style.height = `${Math.min(max, Math.max(t.scrollHeight, 34))}px`;
}

export class ThreadPopover {
  private el: HTMLElement | null = null;
  objId: string | null = null;
  private text!: HTMLTextAreaElement;
  private reply!: HTMLTextAreaElement;
  private replyBtn!: HTMLButtonElement;
  private repliesEl!: HTMLElement;
  private headEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private resolveBtn!: HTMLButtonElement;
  private lastSig = '';
  private raf = 0;

  constructor(private app: App) {
    app.store.on('change', (c) => this.onChange(c));
    app.store.on('doc', () => this.close(false));
    app.on('ready', () => {
      app.viewer.on('layout', () => this.schedule());
      app.viewer.on('scale', () => this.schedule());
    });
    window.addEventListener('resize', () => this.schedule());
    // Clicking elsewhere on the pages closes the popover (after committing).
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.el || !this.objId) return;
        const t = e.target as Element | null;
        if (!t || this.el.contains(t) || !this.app.viewer?.el.contains(t)) return;
        const objEl = t.closest?.('.obj') as HTMLElement | null;
        if (objEl?.dataset.id === this.objId) return;
        if (t.closest?.('.comments-badge')) return;
        this.close(true);
      },
      true,
    );
  }

  isOpen(id?: string) {
    return !!this.el && (id === undefined || this.objId === id);
  }

  open(id: string, opts: { focus?: PopoverFocus } = {}) {
    const app = this.app;
    const o = app.store.obj(id);
    if (!o || !app.viewer) return;
    if (this.objId !== id) {
      this.close(true);
      this.build(o);
    }
    this.objId = id;
    this.update(o, true);
    this.reposition();
    const f = opts.focus;
    if (f) {
      const t = f === 'reply' ? this.reply : this.text;
      const focus = () => {
        if (document.activeElement === t) return;
        t.focus({ preventScroll: true });
        if (f === 'text') t.setSelectionRange(t.value.length, t.value.length);
      };
      // An iPad shows its keyboard only for a focus made during the tap itself. A mouse press then moves the focus to
      // the page, so look again after it. Focusing twice would stop the iPad's keyboard on its way up.
      focus();
      requestAnimationFrame(() => {
        if (!this.el || this.objId !== id) return;
        focus();
        this.el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      });
    }
  }

  /** Save the text being edited (idempotent). */
  commit() {
    if (!this.el || !this.objId) return;
    setCommentText(this.app, this.objId, this.text.value);
  }

  close(commit = true) {
    if (!this.el) return;
    if (commit) this.commit();
    const el = this.el;
    this.el = null;
    this.objId = null;
    this.lastSig = '';
    const hadFocus = el.contains(document.activeElement);
    el.remove();
    if (hadFocus) this.app.viewer?.el.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ building

  private build(o: Obj) {
    const app = this.app;
    this.text = h('textarea', { class: 'ui-input comments-pop-text', rows: 2, 'aria-label': o.type === 'note' ? 'Note text' : 'Comment' });
    this.text.addEventListener('input', () => autoGrow(this.text));
    this.text.addEventListener('focus', () => app.viewer.setEditor({ commit: () => this.commit() }));
    this.text.addEventListener('change', () => this.commit());
    this.text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (isMac ? e.metaKey : e.ctrlKey)) {
        e.preventDefault();
        this.close(true);
      }
    });
    this.reply = h('textarea', { class: 'ui-input comments-pop-reply', rows: 1, placeholder: 'Reply…', 'aria-label': 'Reply' });
    this.replyBtn = h('button', { class: 'ui-btn ui-btn-primary comments-pop-send', disabled: true, onclick: () => this.sendReply() }, 'Reply');
    this.reply.addEventListener('input', () => {
      autoGrow(this.reply, 140);
      this.replyBtn.disabled = !this.reply.value.trim();
    });
    this.reply.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.sendReply();
      }
    });
    this.headEl = h('div', { class: 'comments-pop-meta' });
    this.resolveBtn = h('button', { class: 'comments-pop-icon', onclick: () => this.objId && toggleStatus(app, this.objId) }, svgEl(CircleCheck));
    const moreBtn = h('button', { class: 'comments-pop-icon', title: 'More', 'aria-label': 'More actions', html: Ellipsis });
    moreBtn.addEventListener('click', () => {
      const id = this.objId;
      const cur = id && app.store.obj(id);
      if (!cur) return;
      const r = moreBtn.getBoundingClientRect();
      contextMenu(r.left, r.bottom + 4, [
        { label: 'Copy text', run: () => void navigator.clipboard?.writeText(objText(cur)).catch(() => {}) },
        { label: 'Reveal on page', run: () => app.viewer.revealRect(app.store.find(cur.id)!.page.id, cur) },
        '-',
        { label: ownsThread(app, cur) ? `Delete ${app.registry.objectTypes.get(cur.type)?.label || 'Comment'}` : 'Delete Comment', icon: Trash2, danger: true, run: () => { this.close(false); deleteThread(app, cur.id); } },
      ]);
    });
    const closeBtn = h('button', { class: 'comments-pop-icon', title: 'Close (Esc)', 'aria-label': 'Close', html: X, onclick: () => this.close(true) });
    this.statusEl = h('div', { class: 'comments-pop-status', hidden: true });
    this.repliesEl = h('div', { class: 'comments-pop-replies', role: 'list', 'aria-label': 'Replies' });
    const el = h('div', { class: 'comments-pop', role: 'dialog', 'aria-label': 'Comment', 'data-viewer-ignore': true },
      h('div', { class: 'comments-pop-head' }, h('span', { class: 'comments-pop-badge' }), this.headEl, this.resolveBtn, moreBtn, closeBtn),
      this.statusEl,
      this.text,
      this.repliesEl,
      h('div', { class: 'comments-pop-replybox' }, this.reply, this.replyBtn),
    );
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      }
    });
    // Keep wheel zoom (Ctrl/⌘ + wheel) working; let plain wheel scroll the replies.
    el.addEventListener('contextmenu', (e) => e.stopPropagation());
    this.el = el;
    this.app.viewer.el.append(el);
  }

  private sendReply() {
    if (!this.objId) return;
    const t = this.reply.value.trim();
    if (!t) return;
    this.commit();
    addReply(this.app, this.objId, t);
    this.reply.value = '';
    autoGrow(this.reply, 140);
    this.replyBtn.disabled = true;
    this.reply.focus({ preventScroll: true });
    requestAnimationFrame(() => (this.repliesEl.scrollTop = this.repliesEl.scrollHeight));
  }

  /** Refresh contents from the object (keeps the user's unsaved typing). */
  private update(o: Obj, force = false) {
    if (!this.el) return;
    const sig = JSON.stringify([o.type, o.color, o.icon, o.author, o.created, o.modified, o.status, o.statusBy, o.replies, objText(o), o.comment, o.label]);
    if (!force && sig === this.lastSig) return;
    this.lastSig = sig;
    const app = this.app;
    const isNote = o.type === 'note';
    const type = app.registry.objectTypes.get(o.type);
    let title = type?.label || o.type;
    try {
      title = (!isNote && type?.describe?.(o)) || title;
    } catch {
      /* ignore */
    }
    const badge = this.el.querySelector('.comments-pop-badge') as HTMLElement;
    if (isNote) badge.replaceChildren(noteIconSvg(o.icon, o.color, 'comments-pop-noteicon'));
    else badge.replaceChildren(svgEl(MessageSquareText));
    badge.style.color = isNote ? notePalette(o.color).edge : '';
    const when = o.modified ?? o.created;
    this.headEl.replaceChildren(
      h('strong', { class: 'comments-pop-author' }, o.author || (isNote ? 'Unknown author' : app.author())),
      h('span', { class: 'comments-pop-when', title: fmtDateTime(when) }, isNote ? relTime(when) : title),
    );
    this.el.setAttribute('aria-label', isNote ? `Note by ${o.author || 'unknown author'}` : `Comment on ${title}`);
    const resolved = o.status === 'resolved';
    this.resolveBtn.hidden = false;
    this.resolveBtn.classList.toggle('on', resolved);
    this.resolveBtn.title = resolved ? 'Reopen' : 'Mark resolved';
    this.resolveBtn.setAttribute('aria-label', resolved ? 'Reopen' : 'Mark resolved');
    this.resolveBtn.setAttribute('aria-pressed', resolved ? 'true' : 'false');
    this.statusEl.hidden = !resolved;
    this.statusEl.textContent = resolved ? `Resolved${o.statusBy ? ` by ${o.statusBy}` : ''}${o.statusAt ? ` · ${relTime(o.statusAt)}` : ''}` : '';
    this.el.classList.toggle('resolved', resolved);
    this.text.placeholder = isNote ? 'Write a note…' : 'Add a comment…';
    if (document.activeElement !== this.text) {
      this.text.value = objText(o);
      requestAnimationFrame(() => this.text && autoGrow(this.text));
    }
    const replies: Reply[] = Array.isArray(o.replies) ? o.replies : [];
    this.repliesEl.hidden = !replies.length;
    this.repliesEl.replaceChildren(
      ...replies.map((r) =>
        h('div', { class: 'comments-pop-replyitem', role: 'listitem' },
          h('div', { class: 'comments-pop-replyhead' },
            h('strong', null, r.author || 'Unknown'),
            h('span', { class: 'comments-pop-when', title: fmtDateTime(r.created) }, relTime(r.created)),
            h('button', { class: 'comments-pop-icon comments-pop-del', title: 'Delete reply', 'aria-label': `Delete reply by ${r.author || 'unknown'}`, html: Trash2, onclick: () => this.objId && removeReply(app, this.objId, r.id) }),
          ),
          h('div', { class: 'comments-pop-replytext' }, r.text),
        ),
      ),
    );
  }

  // ------------------------------------------------------------------ position & live updates

  private onChange(c: ChangeInfo) {
    if (!this.el || !this.objId) return;
    const o = this.app.store.obj(this.objId);
    if (!o) {
      this.close(false);
      return;
    }
    if (!c.live) this.update(o);
    this.schedule();
  }

  private schedule() {
    if (!this.el || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.reposition();
    });
  }

  reposition() {
    const app = this.app;
    if (!this.el || !this.objId) return;
    const f = app.store.find(this.objId);
    const v = app.viewer;
    const pv = f && v.pageView(f.page.id);
    if (!f || !pv || app.activeView !== 'pages') {
      this.el.hidden = true;
      return;
    }
    this.el.hidden = false;
    const o = f.obj;
    const host = v.el.getBoundingClientRect();
    const pts = [
      [o.x, o.y],
      [o.x + o.w, o.y],
      [o.x, o.y + o.h],
      [o.x + o.w, o.y + o.h],
    ].map(([x, y]) => v.pageToClient(pv, x, y));
    const sx = v.el.scrollLeft - host.left, sy = v.el.scrollTop - host.top;
    const L = Math.min(...pts.map((p) => p.x)) + sx, R = Math.max(...pts.map((p) => p.x)) + sx;
    const T = Math.min(...pts.map((p) => p.y)) + sy, B = Math.max(...pts.map((p) => p.y)) + sy;
    const pw = this.el.offsetWidth || 300;
    const viewL = v.el.scrollLeft + 8, viewR = v.el.scrollLeft + v.el.clientWidth - 8;
    let left = R + 10, top = T;
    if (left + pw > viewR) {
      left = L - pw - 10;
      if (left < viewL) {
        // Not enough room on either side: drop below the object.
        left = Math.max(viewL, Math.min(L, viewR - pw));
        top = B + 10;
      }
    }
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(Math.max(4, top))}px`;
  }
}
