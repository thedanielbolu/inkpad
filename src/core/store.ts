/**
 * The document store: sources, pages, objects, selection and undo/redo.
 *
 * Mutations:
 *  - One-shot edits: `store.transact(label, s => { ...mutate s... }, change)`.
 *  - Drags and other live edits: `const before = store.checkpoint()`, mutate objects directly and call
 *    `store.touch({pages:[id], live:true})` while dragging, then `store.commit(before, label, change)`.
 *  - Helpers below (addObj, updateObj, ...) wrap transact for the common cases.
 *
 * Events: 'change' (ChangeInfo), 'selection' (string[]), 'doc' (document opened/closed),
 * 'dirty' (boolean), 'history' (void).
 */
import { Emitter } from './events';
import type { Asset, ChangeInfo, DocState, Obj, Page, Rot, Source } from './types';
import { uid } from './util';

export interface StoreEvents {
  change: ChangeInfo;
  selection: string[];
  doc: void;
  dirty: boolean;
  history: void;
}

const MAX_HISTORY = 150;

export const emptyState = (): DocState => ({ pages: [], meta: {}, extras: {} });

export class Store extends Emitter<StoreEvents> {
  sources = new Map<string, Source>();
  /** The source opened as "the document" (its metadata, forms and outline are preserved on save). */
  primarySourceId: string | null = null;
  /** Recovery may need an earlier source to rebuild edits. Security still belongs to the opened file. */
  recoveryBaseId: string | null = null;
  state: DocState = emptyState();
  assets = new Map<string, Asset>();

  /** Display name, e.g. "contract.pdf". */
  fileName = '';
  /** Path on disk (desktop). */
  filePath: string | null = null;
  /** File System Access handle (web). */
  fileHandle: any = null;

  dirty = false;
  selection: string[] = [];
  private undoStack: { s: string; label: string }[] = [];
  private redoStack: { s: string; label: string }[] = [];

  get isOpen() {
    return this.state.pages.length > 0;
  }
  get pages() {
    return this.state.pages;
  }

  // ---------------------------------------------------------------- lifecycle

  /** Clear everything (no document open). */
  reset() {
    for (const s of this.sources.values()) s.pdf.loadingTask.destroy().catch(() => {});
    this.sources.clear();
    this.primarySourceId = null;
    this.recoveryBaseId = null;
    this.state = emptyState();
    this.fileName = '';
    this.filePath = null;
    this.fileHandle = null;
    this.selection = [];
    this.undoStack = [];
    this.redoStack = [];
    this.setDirty(false);
    this.emit('doc');
    this.emit('history');
  }

  addSource(src: Source) {
    this.sources.set(src.id, src);
    if (!this.primarySourceId) this.primarySourceId = src.id;
  }

  source(id: string) {
    const s = this.sources.get(id);
    if (!s) throw new Error(`Unknown source ${id}`);
    return s;
  }

  addAsset(a: Omit<Asset, 'id'> & { id?: string }): Asset {
    const asset = { ...a, id: a.id || uid('as') } as Asset;
    this.assets.set(asset.id, asset);
    return asset;
  }

  asset(id: string) {
    return this.assets.get(id);
  }

  setDirty(d: boolean) {
    if (this.dirty === d) return;
    this.dirty = d;
    this.emit('dirty', d);
  }

  /** Mark unsaved changes that live outside DocState (e.g. form values). */
  markDirty() {
    this.setDirty(true);
  }

  markSaved() {
    this.setDirty(false);
  }

  // ---------------------------------------------------------------- history

  checkpoint(): string {
    return JSON.stringify(this.state);
  }

  /** Record `before` as an undo step if the state changed since. Returns true if recorded. */
  commit(before: string, label = 'Edit', change: ChangeInfo = { pages: 'all' }): boolean {
    if (before === this.checkpoint()) {
      this.emit('change', { ...change, live: false });
      return false;
    }
    this.undoStack.push({ s: before, label });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.setDirty(true);
    this.emit('change', { ...change, live: false });
    this.emit('history');
    return true;
  }

  /** Mutate the state inside `fn` and record one undo step. */
  transact(label: string, fn: (s: DocState) => void, change: ChangeInfo = { pages: 'all' }) {
    const before = this.checkpoint();
    fn(this.state);
    return this.commit(before, label, change);
  }

  /** Notify views without recording history (use during drags). */
  touch(change: ChangeInfo = { pages: 'all', live: true }) {
    this.emit('change', change);
  }

  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }
  undoLabel() {
    return this.undoStack.at(-1)?.label;
  }
  redoLabel() {
    return this.redoStack.at(-1)?.label;
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    this.redoStack.push({ s: this.checkpoint(), label: e.label });
    this.restore(e.s);
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    this.undoStack.push({ s: this.checkpoint(), label: e.label });
    this.restore(e.s);
  }

  private restore(s: string) {
    const prevStructure = this.state.pages.map((p) => `${p.id}:${p.rotate}`).join(',');
    this.state = JSON.parse(s);
    const structure = prevStructure !== this.state.pages.map((p) => `${p.id}:${p.rotate}`).join(',');
    const live = new Set(this.allObjs().map((o) => o.id));
    this.selection = this.selection.filter((id) => live.has(id));
    this.setDirty(true);
    this.emit('change', { pages: 'all', structure, meta: true });
    this.emit('selection', this.selection);
    this.emit('history');
  }

  // ---------------------------------------------------------------- queries

  page(id: string): Page | undefined {
    return this.state.pages.find((p) => p.id === id);
  }

  pageIndex(id: string): number {
    return this.state.pages.findIndex((p) => p.id === id);
  }

  /** Find an object and its page. */
  find(objId: string): { page: Page; obj: Obj; index: number } | null {
    for (const page of this.state.pages) {
      const index = page.objs.findIndex((o) => o.id === objId);
      if (index >= 0) return { page, obj: page.objs[index], index };
    }
    return null;
  }

  obj(objId: string): Obj | undefined {
    return this.find(objId)?.obj;
  }

  allObjs(): Obj[] {
    return this.state.pages.flatMap((p) => p.objs);
  }

  selectedObjs(): Obj[] {
    return this.selection.map((id) => this.obj(id)).filter(Boolean) as Obj[];
  }

  // ---------------------------------------------------------------- selection

  select(ids: string[], additive = false) {
    const next = additive ? [...new Set([...this.selection, ...ids])] : [...ids];
    if (next.join() === this.selection.join()) return;
    this.selection = next;
    this.emit('selection', next);
  }

  toggleSelect(id: string) {
    this.select(this.selection.includes(id) ? this.selection.filter((x) => x !== id) : [...this.selection, id]);
  }

  clearSelection() {
    this.select([]);
  }

  // ---------------------------------------------------------------- objects

  /** Add an object to a page and select it. Fills id/created; returns the stored object. */
  addObj<T extends Partial<Obj> & { type: string }>(pageId: string, obj: T, opts: { select?: boolean; label?: string } = {}): Obj {
    const page = this.page(pageId);
    if (!page) throw new Error('Unknown page');
    const o = { x: 0, y: 0, w: 0, h: 0, ...obj, id: obj.id || uid('o'), created: obj.created ?? Date.now() } as Obj;
    this.transact(opts.label || 'Add', () => page.objs.push(o), { pages: [pageId] });
    if (opts.select !== false) this.select([o.id]);
    return o;
  }

  /** Shallow-merge `patch` into an object (one undo step). */
  updateObj(id: string, patch: Partial<Obj>, label = 'Change') {
    const f = this.find(id);
    if (!f) return;
    this.transact(label, () => Object.assign(f.obj, patch, { modified: Date.now() }), { pages: [f.page.id] });
  }

  /** Apply `fn` to several objects in one undo step. */
  updateObjs(ids: string[], fn: (o: Obj) => void, label = 'Change') {
    const found = ids.map((id) => this.find(id)).filter(Boolean) as { page: Page; obj: Obj }[];
    if (!found.length) return;
    this.transact(
      label,
      () => found.forEach((f) => {
        fn(f.obj);
        f.obj.modified = Date.now();
      }),
      { pages: [...new Set(found.map((f) => f.page.id))] },
    );
  }

  removeObjs(ids: string[], label = 'Delete') {
    const set = new Set(ids);
    const pages = this.state.pages.filter((p) => p.objs.some((o) => set.has(o.id))).map((p) => p.id);
    if (!pages.length) return;
    this.transact(label, (s) => s.pages.forEach((p) => (p.objs = p.objs.filter((o) => !set.has(o.id)))), { pages });
    this.select(this.selection.filter((id) => !set.has(id)));
  }

  /** Copy objects (same page) offset by dx,dy; selects the copies. */
  duplicateObjs(ids: string[], dx = 12, dy = 12): Obj[] {
    const copies: Obj[] = [];
    const pages = new Set<string>();
    this.transact('Duplicate', () => {
      for (const id of ids) {
        const f = this.find(id);
        if (!f) continue;
        const c = { ...structuredClone(f.obj), id: uid('o'), x: f.obj.x + dx, y: f.obj.y + dy, created: Date.now() };
        moveObjPoints(c, dx, dy);
        f.page.objs.push(c);
        copies.push(c);
        pages.add(f.page.id);
      }
    }, { pages: [...pages] });
    this.select(copies.map((c) => c.id));
    return copies;
  }

  /** Paste objects (deep copies) onto a page; selects them. */
  pasteObjs(pageId: string, objs: Obj[], dx = 0, dy = 0): Obj[] {
    const page = this.page(pageId);
    if (!page) return [];
    const copies = objs.map((o) => {
      const c = { ...structuredClone(o), id: uid('o'), x: o.x + dx, y: o.y + dy, created: Date.now() };
      moveObjPoints(c, dx, dy);
      return c;
    });
    this.transact('Paste', () => page.objs.push(...copies), { pages: [pageId] });
    this.select(copies.map((c) => c.id));
    return copies;
  }

  /** Move an object in its page's z-order. */
  reorderObj(id: string, where: 'front' | 'back' | 'forward' | 'backward') {
    const f = this.find(id);
    if (!f) return;
    this.transact('Arrange', () => {
      const list = f.page.objs;
      const [o] = list.splice(f.index, 1);
      const to = where === 'front' ? list.length : where === 'back' ? 0 : where === 'forward' ? Math.min(list.length, f.index + 1) : Math.max(0, f.index - 1);
      list.splice(to, 0, o);
    }, { pages: [f.page.id] });
  }

  /** Move objects by dx,dy (one undo step). Handles point-based objects too. */
  moveObjs(ids: string[], dx: number, dy: number) {
    this.updateObjs(ids, (o) => {
      o.x += dx;
      o.y += dy;
      moveObjPoints(o, dx, dy);
    }, 'Move');
  }

  // ---------------------------------------------------------------- pages

  /** Insert page entries (new ids) at an index. Returns the new pages. */
  insertPages(at: number, pages: (Omit<Page, 'id' | 'objs'> & { objs?: Obj[] })[], label = 'Insert pages'): Page[] {
    const created = pages.map((p) => ({ ...p, id: uid('p'), objs: p.objs ? structuredClone(p.objs) : [] }) as Page);
    this.transact(label, (s) => s.pages.splice(Math.max(0, Math.min(at, s.pages.length)), 0, ...created), { structure: true, pages: 'all' });
    return created;
  }

  /** Remove pages. Refuses to remove every page (returns false). */
  removePages(ids: string[], label = 'Delete pages'): boolean {
    const set = new Set(ids);
    if (this.state.pages.every((p) => set.has(p.id))) return false;
    this.transact(label, (s) => (s.pages = s.pages.filter((p) => !set.has(p.id))), { structure: true, pages: 'all' });
    return true;
  }

  /** Move pages (keeping their relative order) so the first lands at `to` in the resulting list. */
  movePages(ids: string[], to: number, label = 'Move pages') {
    const set = new Set(ids);
    this.transact(label, (s) => {
      const moving = s.pages.filter((p) => set.has(p.id));
      const rest = s.pages.filter((p) => !set.has(p.id));
      rest.splice(Math.max(0, Math.min(to, rest.length)), 0, ...moving);
      s.pages = rest;
    }, { structure: true, pages: 'all' });
  }

  /** Rotate pages clockwise by `delta` (multiple of 90). */
  rotatePages(ids: string[], delta: number, label = 'Rotate pages') {
    const set = new Set(ids);
    this.transact(label, (s) => s.pages.forEach((p) => {
      if (set.has(p.id)) p.rotate = ((((p.rotate + delta) % 360) + 360) % 360) as Rot;
    }), { structure: true, pages: 'all' });
  }

  /** Duplicate pages (with their objects) right after each original. */
  duplicatePages(ids: string[], label = 'Duplicate pages') {
    const set = new Set(ids);
    this.transact(label, (s) => {
      const out: Page[] = [];
      for (const p of s.pages) {
        out.push(p);
        if (set.has(p.id)) {
          const c = structuredClone(p);
          c.id = uid('p');
          c.objs.forEach((o) => (o.id = uid('o')));
          out.push(c);
        }
      }
      s.pages = out;
    }, { structure: true, pages: 'all' });
  }

  /** Update document metadata (one undo step). */
  setMeta(patch: Partial<DocState['meta']>) {
    this.transact('Document properties', (s) => Object.assign(s.meta, patch), { meta: true });
  }

  /** Update a feature's document-level data (one undo step). */
  setExtra(key: string, value: any, label = 'Change') {
    this.transact(label, (s) => {
      if (value === undefined) delete s.extras[key];
      else s.extras[key] = value;
    }, { meta: true, pages: 'all' });
  }
}

/** Shift any point arrays an object carries (ink strokes, line endpoints, quads). */
export function moveObjPoints(o: Obj, dx: number, dy: number) {
  if (Array.isArray(o.points)) o.points = o.points.map((p: number[]) => [p[0] + dx, p[1] + dy, ...p.slice(2)]);
  if (Array.isArray(o.strokes)) o.strokes = o.strokes.map((s: number[][]) => s.map((p) => [p[0] + dx, p[1] + dy, ...p.slice(2)]));
  if (Array.isArray(o.rects)) o.rects = o.rects.map((r: any) => ({ ...r, x: r.x + dx, y: r.y + dy }));
}
