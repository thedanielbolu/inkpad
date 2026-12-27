/**
 * Left panel 'bookmarks': the primary source's outline (read-only until edited) and bookmark editing.
 * Once edited, the tree lives in extras.navigate.outline (undoable) and replaces /Outlines on save.
 */
import { BookmarkPlus, ChevronRight, ChevronsDownUp, ChevronsUpDown, Pencil, Trash2 } from 'lucide-static';
import { PDFHexString, PDFName, PDFNull, PDFNumber, PDFString, type PDFDocument, type PDFRef } from 'pdf-lib';
import type { App } from '../../core/app';
import type { ExportOptions } from '../../core/export';
import { getPdfPage } from '../../core/pdf';
import type { MenuItem } from '../../core/registry';
import { confirmDialog, contextMenu, h, progress, promptDialog, toast } from '../../core/ui';
import { clamp, uid } from '../../core/util';
import { displayToPdf } from './match';
import { keepInView, leftPanelVisible, pageForSourceIndex } from './shared';

/** Editable bookmark (stored in extras.navigate.outline). */
export interface BmNode {
  id: string;
  title: string;
  /** Page it leads to. Empty if that page was deleted before the bookmarks were edited. */
  pageId?: string;
  /** Top of the destination in page display coordinates. */
  y?: number;
  url?: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  open?: boolean;
  children: BmNode[];
}

type SrcItem = Awaited<ReturnType<import('pdfjs-dist').PDFDocumentProxy['getOutline']>>[number];

interface ViewNode {
  id: string;
  title: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  url?: string | null;
  children: ViewNode[];
  src?: SrcItem;
  bm?: BmNode;
}

const EXTRA = 'navigate';

function rgbHex(c: Uint8ClampedArray | undefined): string | undefined {
  if (!c || c.length < 3 || (c[0] === 0 && c[1] === 0 && c[2] === 0)) return undefined;
  return '#' + [c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export class Bookmarks {
  private srcOutline: SrcItem[] | null = null;
  private srcId: string | null = null;
  private loading: Promise<void> | null = null;
  /** Expanded node ids (UI state; also written as /Count sign on save). */
  expanded = new Set<string>();
  private selId: string | null = null;
  private focusId: string | null = null;
  private el: HTMLElement | null = null;
  private tree: HTMLElement | null = null;
  private empty: HTMLElement | null = null;
  private busy = false;
  private idMap = new Map<string, string>();

  constructor(private app: App) {
    app.store.on('doc', () => {
      this.srcOutline = null;
      this.srcId = null;
      this.loading = null;
      this.expanded.clear();
      this.selId = null;
      this.idMap.clear();
      if (this.el) void this.refresh();
    });
    app.store.on('change', (c) => {
      if ((c.meta || c.structure) && !c.live && this.el) this.render();
    });
    app.registerExportHook({ id: 'navigate-outline', finalizeDoc: (pdf, opts) => this.writeOutline(pdf, opts) });
  }

  edited(): BmNode[] | undefined {
    return this.app.store.state.extras[EXTRA]?.outline;
  }

  private load(): Promise<void> {
    const st = this.app.store;
    const id = st.primarySourceId;
    if (!id) return Promise.resolve();
    if (this.srcId === id && this.loading) return this.loading;
    this.srcId = id;
    this.loading = st
      .source(id)
      .pdf.getOutline()
      .then((o) => {
        if (this.srcId !== id) return;
        this.srcOutline = o || [];
        const walk = (items: SrcItem[], path: string) =>
          items.forEach((it, i) => {
            const pid = `${path}${i}`;
            if ((it.count ?? 0) > 0) this.expanded.add(pid);
            walk(it.items || [], `${pid}.`);
          });
        if (!this.edited()) walk(this.srcOutline, 's');
      })
      .catch((err) => {
        console.warn('[inkpad] outline failed', err);
        this.srcOutline = [];
      });
    return this.loading;
  }

  private viewNodes(): ViewNode[] {
    const ed = this.edited();
    if (ed) {
      const conv = (n: BmNode): ViewNode => ({ id: n.id, title: n.title, bold: n.bold, italic: n.italic, color: n.color, url: n.url, bm: n, children: n.children.map(conv) });
      return ed.map(conv);
    }
    const conv = (it: SrcItem, id: string): ViewNode => ({
      id,
      title: it.title || 'Untitled',
      bold: it.bold,
      italic: it.italic,
      color: rgbHex(it.color),
      url: it.url,
      src: it,
      children: (it.items || []).map((c: SrcItem, i: number) => conv(c, `${id}.${i}`)),
    });
    return (this.srcOutline || []).map((it, i) => conv(it, `s${i}`));
  }

  // ------------------------------------------------------------------ destinations

  /** Resolve a pdf.js destination to a source page index and display y. */
  private async resolveDest(dest: SrcItem['dest']): Promise<{ index: number; y?: number } | null> {
    const st = this.app.store;
    if (!st.primarySourceId || !dest) return null;
    const src = st.source(st.primarySourceId);
    try {
      const d = typeof dest === 'string' ? await src.pdf.getDestination(dest) : dest;
      if (!Array.isArray(d) || !d.length) return null;
      const ref = d[0];
      const index = ref && typeof ref === 'object' ? await src.pdf.getPageIndex(ref) : Number.isInteger(ref) ? (ref as number) : -1;
      if (index < 0 || index >= src.numPages) return null;
      const kind = d[1]?.name;
      let left: number | null = null;
      let top: number | null = null;
      if (kind === 'XYZ') [left, top] = [d[2], d[3]];
      else if (kind === 'FitH' || kind === 'FitBH') top = d[2];
      else if (kind === 'FitR') [left, top] = [d[2], d[5]];
      if (typeof top !== 'number') return { index };
      const vp = (await getPdfPage(src, index)).getViewport({ scale: 1 });
      const [, y] = vp.convertToViewportPoint(typeof left === 'number' ? left : 0, top);
      // On 90/270° source pages the display y comes from /XYZ left; without it there is no usable y.
      const yy = vp.rotation % 180 !== 0 && typeof left !== 'number' ? undefined : y;
      return { index, y: yy === undefined ? undefined : clamp(yy, 0, vp.height) };
    } catch (err) {
      console.warn('[inkpad] bad destination', err);
      return null;
    }
  }

  private goTo(pageId: string, y?: number) {
    const v = this.app.viewer;
    const page = this.app.store.page(pageId);
    if (!page) return;
    if (y === undefined || page.rotate !== 0) {
      v.goToPage(pageId, y === undefined ? {} : { y });
      return;
    }
    // goToPage puts y a quarter down the viewport; put the destination near the top instead.
    v.goToPage(pageId, { y: y - (v.el.clientHeight * 0.25 - 10) / v.scale });
  }

  private async activate(n: ViewNode) {
    const url = n.url || n.bm?.url;
    if (url) {
      if (await confirmDialog('Open link?', `This bookmark opens ${url} in your browser.`, { ok: 'Open' })) this.app.platform.openExternal(url);
      return;
    }
    if (n.bm) {
      if (n.bm.pageId && this.app.store.page(n.bm.pageId)) this.goTo(n.bm.pageId, n.bm.y);
      else toast('This bookmark points to a page that is no longer in the document.', { kind: 'warn' });
      return;
    }
    const r = await this.resolveDest(n.src?.dest ?? null);
    if (!r) return;
    const page = pageForSourceIndex(this.app, r.index);
    if (!page) {
      toast('This bookmark points to a page that is no longer in the document.', { kind: 'warn' });
      return;
    }
    this.goTo(page.id, r.y);
  }

  // ------------------------------------------------------------------ editing

  /** The editable tree, converting the source outline on first edit. */
  private async editable(): Promise<BmNode[] | null> {
    const ed = this.edited();
    if (ed) return structuredClone(ed);
    await this.load();
    const src = this.srcOutline || [];
    let count = 0;
    const countAll = (items: SrcItem[]) => items.forEach((i) => (count++, countAll(i.items || [])));
    countAll(src);
    const prog = count > 50 ? progress('Preparing bookmarks') : null;
    let done = 0;
    const idMap = this.idMap;
    idMap.clear();
    const conv = async (it: SrcItem, path: string): Promise<BmNode> => {
      const r = it.url ? null : await this.resolveDest(it.dest);
      prog?.set(++done / count);
      const page = r ? pageForSourceIndex(this.app, r.index) : undefined;
      const id = uid('bm');
      idMap.set(path, id);
      const children: BmNode[] = [];
      for (let i = 0; i < (it.items || []).length; i++) children.push(await conv(it.items[i], `${path}.${i}`));
      return { id, title: it.title || 'Untitled', pageId: page?.id ?? (r ? '' : undefined), y: r?.y, url: it.url || undefined, bold: it.bold || undefined, italic: it.italic || undefined, color: rgbHex(it.color), children };
    };
    try {
      const out: BmNode[] = [];
      for (let i = 0; i < src.length; i++) out.push(await conv(src[i], `s${i}`));
      // Carry over UI state to the new ids.
      for (const [path, id] of idMap) {
        if (this.expanded.has(path)) this.expanded.add(id);
        if (this.selId === path) this.selId = id;
        if (this.focusId === path) this.focusId = id;
      }
      return out;
    } finally {
      prog?.close();
    }
  }

  private save(tree: BmNode[], label: string) {
    const cur = this.app.store.state.extras[EXTRA] || {};
    this.app.store.setExtra(EXTRA, { ...cur, outline: tree }, label);
  }

  private async edit(label: string, fn: (tree: BmNode[]) => void | false) {
    if (this.busy || !this.app.store.isOpen) return;
    this.busy = true;
    try {
      const tree = await this.editable();
      if (!tree) return;
      if (fn(tree) === false) return;
      this.save(tree, label);
    } finally {
      this.busy = false;
    }
  }

  /** Locate a node by id: its sibling array and index. */
  private static locate(tree: BmNode[], id: string): { list: BmNode[]; i: number; node: BmNode } | null {
    for (let i = 0; i < tree.length; i++) {
      if (tree[i].id === id) return { list: tree, i, node: tree[i] };
      const r = Bookmarks.locate(tree[i].children, id);
      if (r) return r;
    }
    return null;
  }

  /** Current view position (page + top y) for a new bookmark. */
  private currentDest(): { pageId: string; y?: number } | null {
    const v = this.app.viewer;
    const id = v.currentPageId || this.app.store.pages[0]?.id;
    if (!id) return null;
    const pv = v.pageView(id);
    if (!pv) return { pageId: id };
    const box = v.el.getBoundingClientRect();
    const p = v.clientToPage(pv, box.left + box.width / 2, box.top + 1);
    return { pageId: id, y: pv.page.rotate === 0 ? clamp(p.y, 0, pv.page.h) : undefined };
  }

  async addBookmark() {
    if (!this.app.store.isOpen) return;
    const dest = this.currentDest();
    if (!dest) return;
    const sel = (window.getSelection()?.toString() || '').replace(/\s+/g, ' ').trim();
    const title = await promptDialog('New bookmark', { label: 'Name', value: sel.slice(0, 120) || `Page ${this.app.store.pageIndex(dest.pageId) + 1}`, ok: 'Add' });
    if (title === null || !title.trim()) return;
    const node: BmNode = { id: uid('bm'), title: title.trim(), pageId: dest.pageId, y: dest.y, children: [] };
    await this.edit('Add bookmark', (tree) => {
      const at = this.selId ? Bookmarks.locate(tree, this.selId) : null;
      if (at) at.list.splice(at.i + 1, 0, node);
      else tree.push(node);
    });
    this.selId = node.id;
    this.focusId = node.id;
    this.render();
    if (!leftPanelVisible('bookmarks')) this.app.shell.showLeft('bookmarks');
  }

  private async rename(id: string) {
    const n = this.viewNodes();
    const find = (l: ViewNode[]): ViewNode | undefined => l.find((x) => x.id === id) || l.map((x) => find(x.children)).find(Boolean);
    const cur = find(n);
    if (!cur) return;
    const title = await promptDialog('Rename bookmark', { label: 'Name', value: cur.title, ok: 'Rename' });
    if (title === null || !title.trim() || title.trim() === cur.title) return;
    await this.edit('Rename bookmark', (tree) => {
      const at = Bookmarks.locate(tree, this.mapId(id));
      if (!at) return false;
      at.node.title = title.trim();
    });
  }

  private async remove(id: string) {
    await this.edit('Delete bookmark', (tree) => {
      const at = Bookmarks.locate(tree, this.mapId(id));
      if (!at) return false;
      at.list.splice(at.i, 1);
      this.selId = at.list[at.i]?.id || at.list[at.i - 1]?.id || null;
    });
  }

  private async setDest(id: string) {
    const dest = this.currentDest();
    if (!dest) return;
    await this.edit('Set bookmark destination', (tree) => {
      const at = Bookmarks.locate(tree, this.mapId(id));
      if (!at) return false;
      at.node.pageId = dest.pageId;
      at.node.y = dest.y;
      delete at.node.url;
    });
  }

  /** Source-outline ids ('s0.1') get new ids when the outline is first converted for editing. */
  private mapId(id: string) {
    return this.idMap.get(id) ?? id;
  }

  // ------------------------------------------------------------------ export

  private async writeOutline(pdf: PDFDocument, opts: ExportOptions) {
    const edited = this.edited();
    if (!edited) return;
    const st = this.app.store;
    const ids = opts.pageIds ?? st.pages.map((p) => p.id);
    const pageAt = new Map(ids.map((id, i) => [id, i]));
    /** Without the bookmarks of pages that aren't in this file. The ones below them move up. */
    const present = (nodes: BmNode[]): BmNode[] =>
      nodes.flatMap((n) => {
        const children = present(n.children);
        const lost = n.pageId === undefined ? n.children.length && !children.length : !pageAt.has(n.pageId);
        return lost && !n.url ? children : [{ ...n, children }];
      });
    const tree = present(edited);
    const ctx = pdf.context;
    const visible = (nodes: BmNode[]): number => nodes.reduce((n, c) => n + 1 + (this.isOpen(c) ? visible(c.children) : 0), 0);
    const build = (nodes: BmNode[], parent: PDFRef): { first: PDFRef; last: PDFRef } | null => {
      if (!nodes.length) return null;
      const refs = nodes.map(() => ctx.nextRef());
      nodes.forEach((n, i) => {
        const d = ctx.obj({}) as any;
        d.set(PDFName.of('Title'), PDFHexString.fromText(n.title));
        d.set(PDFName.of('Parent'), parent);
        if (i > 0) d.set(PDFName.of('Prev'), refs[i - 1]);
        if (i < nodes.length - 1) d.set(PDFName.of('Next'), refs[i + 1]);
        const pi = n.pageId !== undefined ? pageAt.get(n.pageId) : undefined;
        if (n.url) {
          d.set(PDFName.of('A'), ctx.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(n.url) }));
        } else if (pi !== undefined && pi < pdf.getPageCount()) {
          const pg = pdf.getPage(pi);
          const page = st.page(n.pageId!)!;
          let top: any = PDFNull;
          if (n.y !== undefined) {
            const cb = pg.getCropBox();
            const box = { x: cb.x, y: cb.y, w: cb.width, h: cb.height };
            const srcRot = (((pg.getRotation().angle - page.rotate) % 360) + 360) % 360;
            top = PDFNumber.of(Math.round(displayToPdf(0, n.y, box, srcRot).y * 100) / 100);
          }
          d.set(PDFName.of('Dest'), ctx.obj([pg.ref, PDFName.of('XYZ'), PDFNull, top, PDFNull]));
        }
        const flags = (n.italic ? 1 : 0) | (n.bold ? 2 : 0);
        if (flags) d.set(PDFName.of('F'), PDFNumber.of(flags));
        if (n.color && /^#[0-9a-f]{6}$/i.test(n.color)) {
          const c = [1, 3, 5].map((k) => Math.round((parseInt(n.color!.slice(k, k + 2), 16) / 255) * 1000) / 1000);
          d.set(PDFName.of('C'), ctx.obj(c));
        }
        const sub = build(n.children, refs[i]);
        if (sub) {
          d.set(PDFName.of('First'), sub.first);
          d.set(PDFName.of('Last'), sub.last);
          const cnt = visible(n.children);
          d.set(PDFName.of('Count'), PDFNumber.of(this.isOpen(n) ? cnt : -cnt));
        }
        ctx.assign(refs[i], d);
      });
      return { first: refs[0], last: refs[refs.length - 1] };
    };
    if (!tree.length) {
      pdf.catalog.delete(PDFName.of('Outlines'));
      return;
    }
    const root = ctx.nextRef();
    const top = build(tree, root)!;
    ctx.assign(root, ctx.obj({ Type: 'Outlines', First: top.first, Last: top.last, Count: visible(tree) }));
    pdf.catalog.set(PDFName.of('Outlines'), root);
  }

  private isOpen(n: BmNode) {
    return this.expanded.has(n.id);
  }

  // ------------------------------------------------------------------ UI

  mount(el: HTMLElement) {
    this.el = el;
    el.classList.add('navigate-bm');
    const mk = (icon: string, label: string, run: () => void) => h('button', { class: 'navigate-tool', type: 'button', title: label, 'aria-label': label, html: icon, onclick: run });
    const bar = h('div', { class: 'navigate-bar' },
      mk(BookmarkPlus, 'Add bookmark for the current view', () => void this.addBookmark()),
      mk(Pencil, 'Rename selected bookmark (F2)', () => this.selId && void this.rename(this.selId)),
      mk(Trash2, 'Delete selected bookmark', () => this.selId && void this.remove(this.selId)),
      h('span', { class: 'navigate-bar-gap' }),
      mk(ChevronsUpDown, 'Expand all', () => this.setAll(true)),
      mk(ChevronsDownUp, 'Collapse all', () => this.setAll(false)),
    );
    this.tree = h('ul', { class: 'navigate-tree', role: 'tree', 'aria-label': 'Bookmarks' });
    this.empty = h('p', { class: 'navigate-empty' });
    el.append(bar, h('div', { class: 'navigate-scroll' }, this.tree, this.empty));
    this.tree.addEventListener('keydown', (e) => this.onKey(e));
    void this.refresh();
  }

  private async refresh() {
    await this.load();
    this.render();
  }

  private setAll(open: boolean) {
    const walk = (l: ViewNode[]) => l.forEach((n) => (n.children.length && (open ? this.expanded.add(n.id) : this.expanded.delete(n.id)), walk(n.children)));
    walk(this.viewNodes());
    this.render();
  }

  render() {
    if (!this.tree || !this.empty) return;
    const nodes = this.viewNodes();
    const st = this.app.store;
    this.empty.hidden = nodes.length > 0;
    this.empty.textContent = !st.isOpen ? 'Open a document to see its bookmarks.' : 'This document has no bookmarks. Use + to bookmark the current view.';
    const frag = document.createDocumentFragment();
    const all: string[] = [];
    const build = (list: ViewNode[], level: number, parent: HTMLElement | DocumentFragment) => {
      for (const n of list) {
        all.push(n.id);
        const open = this.expanded.has(n.id);
        const has = n.children.length > 0;
        const twisty = h('span', { class: `navigate-twisty${has ? '' : ' leaf'}`, html: has ? ChevronRight : '', 'aria-hidden': 'true' });
        const title = h('span', { class: 'navigate-bm-title' }, n.title);
        if (n.bold) title.style.fontWeight = '600';
        if (n.italic) title.style.fontStyle = 'italic';
        if (n.color) title.style.color = n.color;
        const row = h('div', { class: 'navigate-bm-row', style: `padding-left:${6 + level * 14}px` }, twisty, title);
        const li = h('li', { role: 'treeitem', 'aria-level': String(level + 1), 'aria-selected': String(this.selId === n.id), tabIndex: -1, class: `navigate-bm-item${this.selId === n.id ? ' selected' : ''}`, dataset: { id: n.id }, title: n.url || n.title }, row);
        if (has) li.setAttribute('aria-expanded', String(open));
        twisty.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggle(n.id);
        });
        row.addEventListener('click', () => {
          this.select(n.id);
          void this.activate(n);
        });
        row.addEventListener('dblclick', () => n.children.length && this.toggle(n.id));
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          this.select(n.id);
          this.menu(n, e.clientX, e.clientY);
        });
        parent.append(li);
        if (has && open) {
          const ul = h('ul', { role: 'group' });
          li.append(ul);
          build(n.children, level + 1, ul);
        }
      }
    };
    build(nodes, 0, frag);
    this.tree.replaceChildren(frag);
    const focus = (this.focusId && all.includes(this.focusId) ? this.focusId : null) || (this.selId && all.includes(this.selId) ? this.selId : null) || all[0];
    const li = focus ? (this.tree.querySelector(`li[data-id="${CSS.escape(focus)}"]`) as HTMLElement | null) : null;
    if (li) {
      li.tabIndex = 0;
      if (this.focusId === focus && this.el?.contains(document.activeElement)) li.focus();
    }
  }

  private toggle(id: string) {
    if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    this.focusId = id;
    this.render();
  }

  private select(id: string) {
    this.selId = id;
    this.focusId = id;
    this.tree?.querySelectorAll('li.selected').forEach((x) => (x.classList.remove('selected'), x.setAttribute('aria-selected', 'false')));
    const li = this.tree?.querySelector(`li[data-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    if (li) {
      li.classList.add('selected');
      li.setAttribute('aria-selected', 'true');
      this.tree!.querySelectorAll('li[tabindex="0"]').forEach((x) => ((x as HTMLElement).tabIndex = -1));
      li.tabIndex = 0;
    }
  }

  private menu(n: ViewNode, x: number, y: number) {
    const items: MenuItem[] = [
      { label: 'Go to Bookmark', run: () => void this.activate(n) },
      '-',
      { label: 'Add Bookmark After', icon: BookmarkPlus, run: () => void this.addBookmark() },
      { label: 'Rename…', icon: Pencil, shortcut: 'F2', run: () => void this.rename(n.id) },
      { label: 'Set Destination to Current View', run: () => void this.setDest(n.id) },
      '-',
      { label: 'Delete', icon: Trash2, danger: true, run: () => void this.remove(n.id) },
    ];
    contextMenu(x, y, items);
  }

  private onKey(e: KeyboardEvent) {
    const li = (e.target as HTMLElement).closest('li[data-id]') as HTMLElement | null;
    if (!li || !this.tree) return;
    const id = li.dataset.id!;
    const rows = [...this.tree.querySelectorAll('li[data-id]')] as HTMLElement[];
    const i = rows.indexOf(li);
    const focus = (el?: HTMLElement | null) => {
      if (!el) return;
      rows.forEach((r) => (r.tabIndex = -1));
      el.tabIndex = 0;
      el.focus();
      this.focusId = el.dataset.id!;
      const scroller = this.tree!.parentElement!;
      keepInView(scroller, el.querySelector('.navigate-bm-row') as HTMLElement);
    };
    const nodes = this.viewNodes();
    const find = (l: ViewNode[]): ViewNode | undefined => l.find((x) => x.id === id) || l.map((x) => find(x.children)).find(Boolean);
    const n = find(nodes);
    switch (e.key) {
      case 'ArrowDown':
        focus(rows[i + 1]);
        break;
      case 'ArrowUp':
        focus(rows[i - 1]);
        break;
      case 'Home':
        focus(rows[0]);
        break;
      case 'End':
        focus(rows[rows.length - 1]);
        break;
      case 'ArrowRight':
        if (n?.children.length && !this.expanded.has(id)) this.toggle(id);
        else if (n?.children.length) focus(rows[i + 1]);
        break;
      case 'ArrowLeft':
        if (this.expanded.has(id)) this.toggle(id);
        else focus(li.parentElement?.closest('li[data-id]') as HTMLElement | null);
        break;
      case 'Enter':
      case ' ':
        this.select(id);
        if (n) void this.activate(n);
        break;
      case 'F2':
        this.select(id);
        void this.rename(id);
        break;
      case 'Delete':
      case 'Backspace':
        this.select(id);
        void this.remove(id);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}

