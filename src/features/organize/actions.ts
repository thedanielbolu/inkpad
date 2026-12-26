/**
 * Page operations shared by the Organize view, its action tools, menus and commands.
 * Every document change is a single undo step through the store's page methods (or one transact).
 */
import type { App } from '../../core/app';
import { exportPdf } from '../../core/export';
import type { OpenedFile, Page } from '../../core/types';
import { stripExt, uid } from '../../core/util';
import { blankSource, imageExtensions, preparePdfFile } from './pdfgen';
import { PAPER, describePages, orient, parsePageList, partFileName, partsZipName, partsEveryN, partsIntoCount, parseSplitRanges } from './split';

/** What the Organize view exposes to the operations. */
export interface SelectionHost {
  /** True while the Organize view is on screen. */
  active(): boolean;
  /** Selected page ids in document order (falls back to the focused page). */
  selected(): string[];
  select(ids: string[], focus?: string): void;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export class Organizer {
  host: SelectionHost | null = null;

  constructor(private app: App) {}

  private get st() {
    return this.app.store;
  }

  /** Pages to act on: Organize selection, else a page-selection provider, else the current page. In document order. */
  targets(): string[] {
    const app = this.app;
    let ids: string[] = [];
    if (this.host?.active()) ids = this.host.selected();
    else {
      ids = app.shell?.selectedPageIds?.() || [];
      if (!ids.length) {
        const cur = app.viewer?.currentPageId;
        if (cur && this.st.page(cur)) ids = [cur];
        else if (this.st.pages[0]) ids = [this.st.pages[0].id];
      }
    }
    return this.ordered(ids);
  }

  ordered(ids: string[]) {
    const set = new Set(ids);
    return this.st.pages.filter((p) => set.has(p.id)).map((p) => p.id);
  }

  private indexesOf(ids: string[]) {
    return ids.map((id) => this.st.pageIndex(id)).filter((i) => i >= 0);
  }

  /** Index just after the targets (or at the end when nothing is selected in Organize). */
  private insertIndex(where: 'after' | 'before' | 'start' | 'end' = 'after'): number {
    const n = this.st.pages.length;
    if (where === 'start') return 0;
    if (where === 'end') return n;
    const idx = this.indexesOf(this.targets());
    if (!idx.length) return n;
    return where === 'before' ? Math.min(...idx) : Math.max(...idx) + 1;
  }

  private selectNew(pages: Page[]) {
    if (pages.length && this.host?.active()) this.host.select(pages.map((p) => p.id), pages[0].id);
    else if (pages.length) this.app.viewer?.goToPage(pages[0].id);
  }

  /** Ask for a page range (used when a command runs outside Organize). */
  private async askRange(title: string, ok: string, intro?: string): Promise<string[] | null> {
    const total = this.st.pages.length;
    const def = describePages(this.indexesOf(this.targets()));
    const v = await this.app.ui.formDialog({
      title,
      ok,
      intro,
      fields: [{ key: 'pages', label: `Pages (1–${total})`, kind: 'text', value: def, placeholder: 'e.g. 1-3, 5' }],
      validate: (x) => {
        const r = parsePageList(String(x.pages || ''), total);
        return r.ok ? undefined : r.error;
      },
    });
    if (!v) return null;
    const r = parsePageList(String(v.pages), total);
    return r.ok ? r.pages.map((i) => this.st.pages[i].id) : null;
  }

  // ------------------------------------------------------------------ insert

  fileExtensions() {
    return [...new Set(['.pdf', ...this.app.registry.importers.flatMap((i) => i.extensions), ...imageExtensions()])];
  }

  /** Insert files' pages at `at` as one undo step. Returns the new pages. */
  async insertFiles(files: OpenedFile[], at: number, label?: string): Promise<Page[]> {
    const app = this.app;
    const entries: Omit<Page, 'id'>[] = [];
    const names: string[] = [];
    for (const f of files) {
      const prepared = await preparePdfFile(app, f);
      if (!prepared) continue;
      const src = await app.loadSource(prepared);
      if (!src) continue;
      app.store.addSource(src);
      const prog = src.numPages > 60 ? app.ui.progress(`Reading ${src.name}`) : null;
      try {
        if (prog) {
          for (let i = 0; i < src.numPages; i += 50) {
            const idx = Array.from({ length: Math.min(50, src.numPages - i) }, (_, k) => i + k);
            entries.push(...(await app.pagesFromSource(src, idx)));
            prog.set(Math.min(1, (i + 50) / src.numPages));
          }
        } else entries.push(...(await app.pagesFromSource(src)));
      } finally {
        prog?.close();
      }
      names.push(src.name);
    }
    if (!entries.length) return [];
    const created = this.st.insertPages(at, entries, label || (names.length === 1 ? `Insert ${names[0]}` : `Insert ${names.length} files`));
    app.ui.toast(`Inserted ${plural(created.length, 'page')}`, { kind: 'success' });
    this.selectNew(created);
    return created;
  }

  async insertFromFile() {
    const files = await this.app.platform.pickFiles({ multiple: true, extensions: this.fileExtensions(), title: 'Insert pages from file' });
    if (!files.length) return;
    await this.insertFiles(files, this.insertIndex('after'));
  }

  async insertBlank() {
    const app = this.app;
    const ids = this.targets();
    const ref = this.st.page(ids[ids.length - 1]) || this.st.pages[this.st.pages.length - 1];
    if (!ref) return;
    const turned = ref.rotate === 90 || ref.rotate === 270;
    const rw = turned ? ref.h : ref.w;
    const rh = turned ? ref.w : ref.h;
    const last = app.settings.get<Record<string, any>>('organize.blank', {});
    const v = await app.ui.formDialog({
      title: 'Insert blank pages',
      ok: 'Insert',
      fields: [
        { key: 'size', label: 'Page size', kind: 'select', value: last.size || 'same', options: [{ value: 'same', label: `Same as page ${this.st.pageIndex(ref.id) + 1} (${Math.round(rw)} × ${Math.round(rh)} pt)` }, ...Object.entries(PAPER).map(([value, p]) => ({ value, label: p.label }))] },
        { key: 'orientation', label: 'Orientation', kind: 'radio', value: rw > rh ? 'landscape' : 'portrait', options: [{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }] },
        { key: 'count', label: 'Number of pages', kind: 'number', value: 1, min: 1, max: 500, step: 1 },
        { key: 'where', label: 'Position', kind: 'select', value: 'after', options: [{ value: 'after', label: 'After the selected page' }, { value: 'before', label: 'Before the selected page' }, { value: 'start', label: 'At the beginning' }, { value: 'end', label: 'At the end' }] },
      ],
      validate: (x) => (!(x.count >= 1 && x.count <= 500 && Number.isInteger(x.count)) ? 'Choose between 1 and 500 pages.' : undefined),
    });
    if (!v) return;
    app.settings.set('organize.blank', { size: v.size });
    const base = v.size === 'same' ? { w: rw, h: rh } : PAPER[v.size] || PAPER.letter;
    const { w, h } = orient(base.w, base.h, v.orientation === 'landscape' ? 'landscape' : 'portrait');
    const src = await blankSource(app, Math.round(w * 100) / 100, Math.round(h * 100) / 100);
    if (!src) return;
    const [proto] = await app.pagesFromSource(src, [0]);
    const at = this.insertIndex(v.where);
    const count = Number(v.count) || 1;
    const created = this.st.insertPages(at, Array.from({ length: count }, () => ({ ...proto })), count === 1 ? 'Insert blank page' : 'Insert blank pages');
    this.selectNew(created);
  }

  // ------------------------------------------------------------------ simple page edits

  rotate(delta: number, ids = this.targets()) {
    if (!ids.length) return;
    this.st.rotatePages(ids, delta, delta > 0 ? 'Rotate right' : 'Rotate left');
  }

  duplicate(ids = this.targets()) {
    if (!ids.length) return;
    const before = new Set(this.st.pages.map((p) => p.id));
    this.st.duplicatePages(ids, ids.length === 1 ? 'Duplicate page' : 'Duplicate pages');
    this.selectNew(this.st.pages.filter((p) => !before.has(p.id)));
  }

  /** Delete pages: confirms in Organize, asks for a range elsewhere. Refuses to delete every page. */
  async deletePages(ids?: string[]) {
    const app = this.app;
    let list = ids || (this.host?.active() ? this.targets() : await this.askRange('Delete pages', 'Delete', 'These pages will be removed from the document. You can undo this.'));
    if (!list || !list.length) return;
    list = this.ordered(list);
    if (list.length >= this.st.pages.length) {
      app.ui.toast('You can’t delete every page. A PDF needs at least one page.', { kind: 'warn' });
      return;
    }
    if (ids || this.host?.active()) {
      const desc = describePages(this.indexesOf(list));
      const ok = await app.ui.confirmDialog(list.length === 1 ? `Delete page ${desc}?` : `Delete ${list.length} pages?`, list.length === 1 ? 'The page will be removed from the document. You can undo this.' : `Pages ${desc} will be removed from the document. You can undo this.`, { ok: 'Delete', danger: true });
      if (!ok) return;
    }
    const firstIdx = Math.min(...this.indexesOf(list));
    if (!this.st.removePages(list, list.length === 1 ? 'Delete page' : 'Delete pages')) return;
    const next = this.st.pages[Math.min(firstIdx, this.st.pages.length - 1)];
    if (next && this.host?.active()) this.host.select([next.id], next.id);
  }

  /** Reverse the selected pages (2 or more) or the whole document. */
  reverse() {
    const sel = this.host?.active() ? this.targets() : [];
    const ids = sel.length >= 2 ? sel : this.st.pages.map((p) => p.id);
    if (ids.length < 2) return;
    const set = new Set(ids);
    this.st.transact(sel.length >= 2 ? 'Reverse selected pages' : 'Reverse page order', (s) => {
      const slots = s.pages.map((p, i) => (set.has(p.id) ? i : -1)).filter((i) => i >= 0);
      const moving = slots.map((i) => s.pages[i]).reverse();
      const next = [...s.pages];
      slots.forEach((slot, k) => (next[slot] = moving[k]));
      s.pages = next;
    }, { structure: true, pages: 'all' });
  }

  /** Replace pages with pages of another file, keeping comments and markup by default. */
  async replace() {
    const app = this.app;
    const ids = this.targets();
    if (!ids.length) return;
    const [picked] = await app.platform.pickFiles({ extensions: this.fileExtensions(), title: 'Replace pages with…' });
    if (!picked) return;
    const prepared = await preparePdfFile(app, picked);
    if (!prepared) return;
    const src = await app.loadSource(prepared);
    if (!src) return;
    const total = this.st.pages.length;
    const v = await app.ui.formDialog({
      title: 'Replace pages',
      ok: 'Replace',
      intro: `Replace pages of this document with pages from “${src.name}” (${plural(src.numPages, 'page')}).`,
      fields: [
        { key: 'mine', label: `Pages to replace (this document, 1–${total})`, kind: 'text', value: describePages(this.indexesOf(ids)) },
        { key: 'theirs', label: `With pages (from “${src.name}”, 1–${src.numPages})`, kind: 'text', value: `1-${Math.min(src.numPages, ids.length)}`.replace(/^1-1$/, '1') },
        { key: 'keep', label: 'Keep comments, markup and fields placed on the replaced pages', kind: 'checkbox', value: true },
      ],
      validate: (x) => {
        const a = parsePageList(String(x.mine || ''), total);
        if (!a.ok) return a.error;
        const b = parsePageList(String(x.theirs || ''), src.numPages);
        if (!b.ok) return b.error;
        if (a.pages.length !== b.pages.length) return `Choose the same number of pages on both sides (${a.pages.length} vs ${b.pages.length}).`;
      },
    });
    if (!v) {
      src.pdf.loadingTask.destroy().catch(() => {});
      return;
    }
    const mine = (parsePageList(String(v.mine), total) as { ok: true; pages: number[] }).pages.map((i) => this.st.pages[i].id);
    const theirs = (parsePageList(String(v.theirs), src.numPages) as { ok: true; pages: number[] }).pages;
    this.st.addSource(src);
    const fresh = await app.pagesFromSource(src, theirs);
    const created: string[] = [];
    this.st.transact(mine.length === 1 ? 'Replace page' : 'Replace pages', (s) => {
      mine.forEach((id, k) => {
        const i = s.pages.findIndex((p) => p.id === id);
        if (i < 0) return;
        const old = s.pages[i];
        const np: Page = { ...fresh[k], id: uid('p'), objs: v.keep ? old.objs : [] };
        created.push(np.id);
        s.pages[i] = np;
      });
    }, { structure: true, pages: 'all' });
    this.selectNew(created.map((id) => this.st.page(id)!).filter(Boolean));
    app.ui.toast(`Replaced ${plural(created.length, 'page')}`, { kind: 'success' });
  }

  // ------------------------------------------------------------------ extract & split

  private base() {
    return stripExt(this.st.fileName || 'Untitled');
  }

  /** Export several page lists with one progress overlay. Null when cancelled or failed. */
  private async exportParts(parts: string[][], names: string[], title: string): Promise<{ name: string; bytes: Uint8Array }[] | null> {
    const app = this.app;
    app.viewer?.commitEdits();
    const prog = app.ui.progress(title, { cancellable: parts.length > 1 });
    const warnings = new Set<string>();
    const out: { name: string; bytes: Uint8Array }[] = [];
    try {
      for (let i = 0; i < parts.length; i++) {
        if (prog.cancelled) return null;
        prog.set(i / parts.length, parts.length > 1 ? `File ${i + 1} of ${parts.length}` : undefined);
        const res = await exportPdf(app, {
          purpose: 'extract',
          pageIds: parts[i],
          onProgress: (f) => prog.set((i + Math.max(0, Math.min(1, f))) / parts.length),
        });
        res.warnings.forEach((w) => warnings.add(w));
        out.push({ name: names[i], bytes: res.bytes });
      }
      return out;
    } catch (err) {
      app.reportError('Could not create the PDF', err);
      return null;
    } finally {
      prog.close();
      if (warnings.size) app.ui.toast([...warnings].join(' '), { kind: 'warn', ms: 9000 });
    }
  }

  async extract() {
    const app = this.app;
    const total = this.st.pages.length;
    const last = app.settings.get<Record<string, any>>('organize.extract', {});
    const v = await app.ui.formDialog({
      title: 'Extract pages',
      ok: 'Extract',
      intro: 'Save a copy of some pages as a new PDF. Comments and edits on those pages are included.',
      fields: [
        { key: 'pages', label: `Pages (1–${total})`, kind: 'text', value: describePages(this.indexesOf(this.targets())), placeholder: 'e.g. 1-3, 5' },
        { key: 'separate', label: 'Save each page as a separate file', kind: 'checkbox', value: !!last.separate },
        { key: 'remove', label: 'Delete the pages from this document after extracting', kind: 'checkbox', value: false },
      ],
      validate: (x) => {
        const r = parsePageList(String(x.pages || ''), total);
        if (!r.ok) return r.error;
        if (x.remove && new Set(r.pages).size >= total) return 'You can’t delete every page. Untick “Delete the pages” or choose fewer pages.';
      },
    });
    if (!v) return;
    app.settings.set('organize.extract', { separate: !!v.separate });
    const idx = (parsePageList(String(v.pages), total) as { ok: true; pages: number[] }).pages;
    const ids = idx.map((i) => this.st.pages[i].id);
    let saved = false;
    if (v.separate && ids.length > 1) {
      const files = await this.exportParts(ids.map((id) => [id]), idx.map((i, k) => partFileName(this.base(), [i], k, idx.length)), 'Extracting pages');
      if (!files) return;
      const n = await app.platform.saveFiles(files, 'Save extracted pages', partsZipName(this.base(), files.length));
      saved = n > 0;
      if (saved && !app.platform.asksFirst) app.ui.toast(`Saved ${plural(n, 'file')}`, { kind: 'success' });
    } else {
      const res = await app.exportPdf({ purpose: 'extract', pageIds: ids }, 'Extracting pages');
      if (!res) return;
      saved = await app.saveCopy(res.bytes, partFileName(this.base(), idx, 0, 1), 'Save extracted pages');
    }
    if (saved && v.remove) this.st.removePages(ids, 'Delete extracted pages');
  }

  async split() {
    const app = this.app;
    const total = this.st.pages.length;
    if (total < 2) {
      app.ui.toast('This document has only one page.', { kind: 'info' });
      return;
    }
    const last = app.settings.get<Record<string, any>>('organize.split', {});
    const compute = (x: Record<string, any>): { parts?: number[][]; error?: string } => {
      if (x.method === 'ranges') {
        const r = parseSplitRanges(String(x.ranges || ''), total);
        return r.ok ? { parts: r.parts } : { error: r.error };
      }
      const n = Number(x.n);
      if (!Number.isInteger(n) || n < 1) return { error: 'Enter a whole number of 1 or more.' };
      if (x.method === 'count') return n > total ? { error: `This document has only ${total} pages.` } : { parts: partsIntoCount(total, n) };
      return { parts: partsEveryN(total, n) };
    };
    const v = await app.ui.formDialog({
      title: 'Split document',
      ok: 'Split',
      intro: `Save “${this.st.fileName || 'Untitled'}” (${total} pages) as several PDFs. This document is not changed.`,
      fields: [
        { key: 'method', label: 'Split', kind: 'radio', value: last.method || 'every', options: [{ value: 'every', label: 'Every N pages' }, { value: 'count', label: 'Into N files of equal size' }, { value: 'ranges', label: 'By page ranges' }] },
        { key: 'n', label: 'N', kind: 'number', value: last.n || (total > 2 ? 2 : 1), min: 1, max: total, step: 1 },
        { key: 'ranges', label: 'Ranges (one file per range, separated by ;)', kind: 'text', value: last.ranges || '', placeholder: `e.g. 1-3; 4-${total}` },
      ],
      validate: (x) => {
        const r = compute(x);
        if (r.error) return r.error;
        if (r.parts && r.parts.length < 2 && x.method !== 'ranges') return 'That makes only one file. Choose a smaller number.';
      },
      onChange: (x, form) => {
        const nField = form.querySelector<HTMLInputElement>('input[type="number"]')?.closest('.ui-field') as HTMLElement | null;
        const rField = form.querySelector<HTMLInputElement>('input[type="text"]')?.closest('.ui-field') as HTMLElement | null;
        if (nField) {
          nField.hidden = x.method === 'ranges';
          const lab = nField.querySelector('span');
          if (lab) lab.textContent = x.method === 'count' ? 'Number of files' : 'Pages per file';
        }
        if (rField) rField.hidden = x.method !== 'ranges';
        let prev = form.querySelector<HTMLElement>('.organize-split-preview');
        if (!prev) {
          prev = app.ui.h('p', { class: 'organize-split-preview' });
          form.querySelector('.ui-error')?.before(prev);
        }
        const r = compute(x);
        prev.textContent = r.parts ? `Creates ${plural(r.parts.length, 'file')}: ${r.parts.slice(0, 4).map((p) => describePages(p)).join(' · ')}${r.parts.length > 4 ? ' · …' : ''}` : '';
      },
    });
    if (!v) return;
    app.settings.set('organize.split', { method: v.method, n: v.n, ranges: v.ranges });
    const parts = compute(v).parts!;
    const files = await this.exportParts(
      parts.map((p) => p.map((i) => this.st.pages[i].id)),
      parts.map((p, k) => partFileName(this.base(), p, k, parts.length)),
      'Splitting document',
    );
    if (!files) return;
    const n = await app.platform.saveFiles(files, 'Save split files', partsZipName(this.base(), files.length));
    if (n && !app.platform.asksFirst) app.ui.toast(`Saved ${plural(n, 'file')}`, { kind: 'success' });
  }
}
