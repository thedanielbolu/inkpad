/** Left panel: lazy page thumbnails with selection, context menu and keyboard navigation. */
import { Copy, RotateCcw, RotateCw, Trash2 } from 'lucide-static';
import type { App } from '../../core/app';
import { renderToCanvas } from '../../core/pdf';
import type { MenuItem } from '../../core/registry';
import type { Page } from '../../core/types';
import { contextMenu, h, isMac, toast } from '../../core/ui';
import { keepInView, leftPanelVisible, type PageLabels } from './shared';

const BOX_W = 132;
const BOX_H = 172;

interface Thumb {
  page: Page;
  el: HTMLButtonElement;
  frame: HTMLElement;
  canvas: HTMLCanvasElement;
  label: HTMLElement;
  /** `${src}:${index}` the canvas shows, '' when not rendered. */
  drawn: string;
  /** In view, or close to it. */
  visible: boolean;
}

export function mountThumbnails(el: HTMLElement, app: App, labels: PageLabels) {
  const st = app.store;
  const list = h('div', { class: 'navigate-thumbs', role: 'listbox', 'aria-label': 'Pages', 'aria-multiselectable': 'true' });
  const empty = h('p', { class: 'navigate-empty' }, 'Open a document to see its pages.');
  el.append(list, empty);
  const thumbs = new Map<string, Thumb>();
  const selected = new Set<string>();
  let anchor: string | null = null;
  let focusId: string | null = null;
  const pending = new Set<string>();
  let running = false;
  let docGen = 0;

  const visible = () => leftPanelVisible('thumbnails');
  const provider = () => (visible() ? st.pages.filter((p) => selected.has(p.id)).map((p) => p.id) : []);
  const claimProvider = () => app.shell?.setPageSelectionProvider(provider);

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const id = (e.target as HTMLElement).dataset.pageId!;
      const t = thumbs.get(id);
      if (t) t.visible = e.isIntersecting;
      if (e.isIntersecting) pending.add(id);
      else pending.delete(id);
    }
    void pump();
  }, { root: el, rootMargin: '400px 0px' });

  async function pump() {
    if (running) return;
    running = true;
    const gen = docGen;
    try {
      while (pending.size && gen === docGen) {
        const id = pending.values().next().value as string;
        pending.delete(id);
        const t = thumbs.get(id);
        if (!t) continue;
        const key = `${t.page.src}:${t.page.index}`;
        if (t.drawn === key) continue;
        try {
          const src = st.source(t.page.src);
          const s = fitScale(t.page);
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const c = h('canvas', { class: 'navigate-thumb-canvas' });
          if (await renderToCanvas(src, t.page.index, c, s * dpr, { leaveOut: app.removedAnnotations })) {
            if (gen !== docGen) return;
            c.style.width = `${t.page.w * s}px`;
            c.style.height = `${t.page.h * s}px`;
            c.style.transform = t.canvas.style.transform;
            t.canvas.replaceWith(c);
            t.canvas.width = t.canvas.height = 0;
            t.canvas = c;
            t.drawn = key;
          }
        } catch (err) {
          console.warn('[inkpad] thumbnail failed', err);
        }
      }
    } finally {
      running = false;
      // A rebuild interrupted this run: continue with the new document state.
      if (pending.size && gen !== docGen) void pump();
    }
  }

  /** Queue the visible thumbnails that still need drawing. */
  function requeue() {
    for (const t of thumbs.values()) if (!t.drawn) {
      io.unobserve(t.el);
      io.observe(t.el);
    }
  }

  function fitScale(p: Page) {
    const r = p.rotate % 180 !== 0;
    const dw = r ? p.h : p.w, dh = r ? p.w : p.h;
    return Math.min(BOX_W / dw, BOX_H / dh);
  }

  function layoutThumb(t: Thumb, n: number) {
    const p = t.page;
    const s = fitScale(p);
    const W = p.w * s, H = p.h * s;
    const r = p.rotate % 180 !== 0;
    t.frame.style.width = `${r ? H : W}px`;
    t.frame.style.height = `${r ? W : H}px`;
    const tf: Record<number, string> = { 0: 'none', 90: `rotate(90deg) translate(0, -${H}px)`, 180: `rotate(180deg) translate(-${W}px, -${H}px)`, 270: `rotate(270deg) translate(-${W}px, 0)` };
    t.canvas.style.width = `${W}px`;
    t.canvas.style.height = `${H}px`;
    t.canvas.style.transform = tf[p.rotate] || 'none';
    const lab = labels.label(p);
    t.label.textContent = lab ? `${lab} (${n})` : String(n);
    t.el.setAttribute('aria-label', `Page ${n}${lab ? `, ${lab}` : ''}`);
  }

  function makeThumb(page: Page): Thumb {
    const canvas = h('canvas', { class: 'navigate-thumb-canvas' });
    const frame = h('div', { class: 'navigate-thumb-frame' }, canvas);
    const label = h('span', { class: 'navigate-thumb-label' });
    const b = h('button', { class: 'navigate-thumb', type: 'button', role: 'option', tabIndex: -1, dataset: { pageId: page.id } }, frame, label);
    return { page, el: b, frame, canvas, label, drawn: '', visible: false };
  }

  function rebuild() {
    docGen++;
    pending.clear();
    const pages = st.pages;
    empty.hidden = pages.length > 0;
    const keep = new Set(pages.map((p) => p.id));
    for (const [id, t] of thumbs) {
      if (keep.has(id)) continue;
      io.unobserve(t.el);
      t.canvas.width = t.canvas.height = 0;
      thumbs.delete(id);
      selected.delete(id);
    }
    const frag = document.createDocumentFragment();
    pages.forEach((p, i) => {
      let t = thumbs.get(p.id);
      if (!t) {
        t = makeThumb(p);
        thumbs.set(p.id, t);
        io.observe(t.el);
      } else if (t.page.src !== p.src || t.page.index !== p.index) t.drawn = '';
      t.page = p;
      layoutThumb(t, i + 1);
      frag.append(t.el);
    });
    list.replaceChildren(frag);
    requeue();
    syncSelection();
    markCurrent(false);
  }

  function syncSelection() {
    for (const [id, t] of thumbs) {
      const on = selected.has(id);
      t.el.classList.toggle('selected', on);
      t.el.setAttribute('aria-selected', String(on));
    }
  }

  function markCurrent(scroll = true) {
    const cur = app.viewer?.currentPageId;
    for (const [id, t] of thumbs) t.el.classList.toggle('current', id === cur);
    const id = focusId && thumbs.has(focusId) ? focusId : cur;
    for (const [tid, t] of thumbs) t.el.tabIndex = tid === id ? 0 : -1;
    if (!id && st.pages[0]) thumbs.get(st.pages[0].id)!.el.tabIndex = 0;
    const t = cur ? thumbs.get(cur) : undefined;
    if (scroll && t && visible()) keepInView(el, t.el, 12);
  }

  function selectOnly(id: string) {
    selected.clear();
    selected.add(id);
    anchor = id;
    syncSelection();
    claimProvider();
  }

  function onClick(id: string, ev: MouseEvent | KeyboardEvent) {
    const mod = isMac ? ev.metaKey : ev.ctrlKey;
    if (ev.shiftKey && anchor && thumbs.has(anchor)) {
      const a = st.pageIndex(anchor), b = st.pageIndex(id);
      selected.clear();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(st.pages[i].id);
      syncSelection();
      claimProvider();
    } else if (mod) {
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      anchor = id;
      syncSelection();
      claimProvider();
    } else selectOnly(id);
    focusId = id;
    app.viewer.goToPage(id);
  }

  function targets(id: string) {
    if (!selected.has(id)) selectOnly(id);
    return st.pages.filter((p) => selected.has(p.id)).map((p) => p.id);
  }

  function deletePages(ids: string[]) {
    if (!ids.length) return;
    if (!st.removePages(ids, ids.length > 1 ? `Delete ${ids.length} pages` : 'Delete page')) {
      toast('A document needs at least one page.', { kind: 'warn' });
      return;
    }
    ids.forEach((id) => selected.delete(id));
  }

  function menuFor(id: string, x: number, y: number) {
    const ids = targets(id);
    const n = ids.length;
    const s = n > 1 ? `${n} Pages` : 'Page';
    const items: MenuItem[] = [
      { label: `Rotate ${s} Right`, icon: RotateCw, run: () => st.rotatePages(ids, 90) },
      { label: `Rotate ${s} Left`, icon: RotateCcw, run: () => st.rotatePages(ids, -90) },
      { label: `Duplicate ${s}`, icon: Copy, run: () => st.duplicatePages(ids) },
      '-',
      { label: `Delete ${s}`, icon: Trash2, danger: true, disabled: n >= st.pages.length, run: () => deletePages(ids) },
    ];
    contextMenu(x, y, items);
  }

  list.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('.navigate-thumb') as HTMLElement | null;
    if (b) onClick(b.dataset.pageId!, e);
  });
  list.addEventListener('contextmenu', (e) => {
    const b = (e.target as HTMLElement).closest('.navigate-thumb') as HTMLElement | null;
    if (!b) return;
    e.preventDefault();
    menuFor(b.dataset.pageId!, e.clientX, e.clientY);
  });
  list.addEventListener('keydown', (e) => {
    const b = (e.target as HTMLElement).closest('.navigate-thumb') as HTMLElement | null;
    if (!b) return;
    const id = b.dataset.pageId!;
    const i = st.pageIndex(id);
    let to = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') to = i + 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') to = i - 1;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = st.pages.length - 1;
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deletePages(targets(id));
      return;
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = b.getBoundingClientRect();
      menuFor(id, r.left + r.width / 2, r.top + r.height / 2);
      return;
    } else return;
    e.preventDefault();
    if (to < 0 || to >= st.pages.length) return;
    const nid = st.pages[to].id;
    onClick(nid, e);
    const t = thumbs.get(nid);
    if (t) {
      markCurrent(false);
      t.el.focus();
      keepInView(el, t.el, 12);
    }
  });
  list.addEventListener('focusout', (e) => {
    if (!list.contains(e.relatedTarget as Node)) focusId = null;
  });

  st.on('doc', () => {
    selected.clear();
    anchor = focusId = null;
    for (const t of thumbs.values()) {
      io.unobserve(t.el);
      t.canvas.width = t.canvas.height = 0;
    }
    thumbs.clear();
    rebuild();
    if (st.isOpen) void labels.load().then(rebuild);
  });
  st.on('change', (c) => {
    if (c.structure) rebuild();
  });
  app.on('annotations', () => {
    docGen++; // the one being drawn is out of date as well
    for (const t of thumbs.values()) {
      t.drawn = '';
      if (!t.visible) t.canvas.width = t.canvas.height = 0; // the old picture would show for a moment once it is
    }
    requeue();
  });
  app.viewer?.on('page', () => markCurrent(true));
  app.on('view', (v) => {
    // After other views (Organize) have released the provider.
    if (v === 'pages') setTimeout(() => visible() && claimProvider(), 0);
  });
  rebuild();
  if (st.isOpen) void labels.load().then(rebuild);

  return {
    onShow() {
      claimProvider();
      markCurrent(true);
      void pump();
    },
  };
}
