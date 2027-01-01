/**
 * The App facade: one object every feature receives in `install(app)`.
 * Owns the store, registry, platform, viewer and shell, and implements open/save.
 */
import { Emitter } from './events';
import { exportPdf, type ExportOptions, type ExportResult } from './export';
import { NeedPasswordError, detectEncryption, getPdfPage, getPdfTextItems, loadPdf } from './pdf';
import { createPlatform, type SaveResult } from './platform';
import type { Command, ExportHookEntry, Importer, Mode, ObjectType, PageLayer, Panel, TextProvider, Tool, View } from './registry';
import { Registry } from './registry';
import { Store } from './store';
import type { FieldValue, Obj, OpenedFile, Page, Source, TextItem } from './types';
import * as ui from './ui';
import { looksLikePdf, stripExt, uid } from './util';
import type { Viewer } from '../ui/viewer';
import type { Shell } from '../ui/shell';

export interface AppEvents {
  tool: string;
  mode: string;
  view: string;
  ready: void;
  saved: { name: string; path?: string; bytes: Uint8Array };
  /** Unsaved edits that live outside DocState. Never put passwords in the event. */
  externalChange: 'form' | 'security';
  /** `removedAnnotations` changed, so pages look different. */
  annotations: void;
  settings: { key: string; value: any };
  registry: void;
}

/** Persistent preferences (localStorage). */
export class Settings {
  private data: Record<string, any> = {};
  private pending = new Set<string>();
  constructor(private onChange: (key: string, value: any) => void) {
    this.read();
    window.addEventListener('storage', e => {
      if (e.key !== 'inkpad:settings' && e.key !== null) return;
      const old = this.data;
      this.read();
      for (const key of new Set([...Object.keys(old), ...Object.keys(this.data)])) {
        if (JSON.stringify(old[key]) !== JSON.stringify(this.data[key])) onChange(key, this.data[key]);
      }
    });
  }
  private read() {
    try {
      const parsed = JSON.parse(localStorage.getItem('inkpad:settings') || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      // Merge other windows' changes without losing edits that failed to persist here.
      for (const key of this.pending) {
        if (Object.hasOwn(this.data, key)) parsed[key] = this.data[key];
        else delete parsed[key];
      }
      this.data = parsed;
    } catch {
      /* storage unavailable: retain session preferences */
    }
  }
  get<T = any>(key: string, fallback: T): T {
    return key in this.data ? (this.data[key] as T) : fallback;
  }
  set(key: string, value: any) {
    // Merge with other windows' changes, including deletions of private data.
    this.read();
    if (value === undefined) delete this.data[key];
    else this.data[key] = value;
    try {
      localStorage.setItem('inkpad:settings', JSON.stringify(this.data));
      this.pending.clear();
    } catch {
      this.pending.add(key);
    }
    this.onChange(key, value);
  }
}

export class App extends Emitter<AppEvents> {
  /** PDF widget values live outside the undoable page model. Only Forms knows which are safe to keep. */
  formRecovery?: {
    capture(src: Source): FieldValue[];
    restore(src: Source, values: FieldValue[]): void;
  };
  readonly store = new Store();
  readonly registry = new Registry();
  readonly platform = createPlatform();
  readonly ui = ui;
  readonly settings = new Settings((key, value) => this.emit('settings', { key, value }));
  viewer!: Viewer;
  shell!: Shell;

  /**
   * Annotations of the opened files that the document no longer has: true for their subtypes ('Highlight', 'Stamp'...).
   * Whatever draws a page or lists comments leaves them out, and does so again on `annotations`.
   */
  removedAnnotations?: (subtype: string) => boolean;

  activeTool = 'select';
  activeMode = 'view';
  activeView = 'pages';
  /** Objects copied with Cmd+C. */
  clipboard: Obj[] | null = null;
  /** Saving or opening in progress. */
  busy = false;

  // ------------------------------------------------------------------ registration

  registerMode(m: Mode) {
    this.registry.modes = [...this.registry.modes.filter((x) => x.id !== m.id), m].sort((a, b) => a.order - b.order);
    this.registerCommand({ id: `mode-${m.id}`, label: `Show ${m.label} tools`, menu: 'view', run: () => this.setMode(m.id) });
    this.emit('registry');
  }
  registerTool(t: Tool) {
    this.registry.tools = [...this.registry.tools.filter((x) => x.id !== t.id), t].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    this.emit('registry');
  }
  registerObjectType<T extends Obj>(t: ObjectType<T>) {
    this.registry.objectTypes.set(t.type, t as ObjectType<any>);
  }
  registerPanel(p: Panel) {
    this.registry.panels = [...this.registry.panels.filter((x) => x.id !== p.id), p].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    this.emit('registry');
  }
  registerView(v: View) {
    this.registry.views = [...this.registry.views.filter((x) => x.id !== v.id), v];
    this.emit('registry');
  }
  registerPageLayer(l: PageLayer) {
    this.registry.pageLayers = [...this.registry.pageLayers.filter((x) => x.id !== l.id), l].sort((a, b) => a.z - b.z);
  }
  registerCommand(c: Command) {
    this.registry.commands.set(c.id, c);
    this.emit('registry');
  }
  registerImporter(i: Importer) {
    this.registry.importers = [...this.registry.importers.filter((x) => x.id !== i.id), i];
  }
  registerExportHook(h: ExportHookEntry) {
    this.registry.exportHooks = [...this.registry.exportHooks.filter((x) => x.id !== h.id), h];
  }
  registerTextProvider(id: string, fn: TextProvider) {
    this.registry.textProviders = [...this.registry.textProviders.filter((x) => x.id !== id), { id, fn }];
  }
  /** Handle paste events (when no text field is focused). Return true when handled. */
  registerPasteHandler(fn: Registry['pasteHandlers'][number]) {
    this.registry.pasteHandlers.push(fn);
  }
  /** Extra context-menu items for selected objects. */
  registerObjectMenu(fn: Registry['objectMenu'][number]) {
    this.registry.objectMenu.push(fn);
  }
  /** Extra context-menu items when right-clicking a page. */
  registerPageMenu(fn: Registry['pageMenu'][number]) {
    this.registry.pageMenu.push(fn);
  }
  /** Extra pdf.js render() parameters for page canvases (e.g. annotationMode). */
  registerRenderParams(fn: Registry['renderParams'][number]) {
    this.registry.renderParams.push(fn);
  }

  // ------------------------------------------------------------------ tools, modes, views

  tool(id = this.activeTool): Tool | undefined {
    return this.registry.tools.find((t) => t.id === id);
  }

  setTool(id: string) {
    const next = this.tool(id);
    if (!next) return;
    if (next.action) {
      void Promise.resolve(next.action(this)).catch((err) => this.reportError('That action failed', err));
      return;
    }
    if (this.activeTool === id) return;
    this.tool()?.deactivate?.(this);
    this.activeTool = id;
    next.activate?.(this);
    this.emit('tool', id);
  }

  /** Value of a tool setting (falls back to the PropSpec default). */
  toolProp<T = any>(toolId: string, key: string, fallback?: T): T {
    const spec = this.tool(toolId)?.props?.find((p) => p.key === key);
    return this.settings.get(`tool.${toolId}.${key}`, (fallback ?? spec?.default) as T);
  }
  setToolProp(toolId: string, key: string, value: any) {
    this.settings.set(`tool.${toolId}.${key}`, value);
  }

  setMode(id: string) {
    const m = this.registry.modes.find((x) => x.id === id);
    if (!m) return;
    this.activeMode = id;
    this.emit('mode', id);
    this.showView(m.view || 'pages');
    this.setTool(m.defaultTool || 'select');
  }

  showView(id: string) {
    if (this.activeView === id) return;
    this.activeView = id;
    this.emit('view', id);
  }

  // ------------------------------------------------------------------ commands

  commandEnabled(id: string) {
    const c = this.registry.commands.get(id);
    if (!c) return false;
    return c.enabled ? c.enabled(this) : this.store.isOpen;
  }

  async run(id: string) {
    const c = this.registry.commands.get(id);
    if (!c) {
      console.warn(`[inkpad] unknown command ${id}`);
      return;
    }
    if (!this.commandEnabled(id)) return;
    try {
      await c.run(this);
    } catch (err) {
      this.reportError(`${c.label} failed`, err);
    }
  }

  reportError(message: string, err: unknown) {
    console.error(`[inkpad] ${message}`, err);
    const detail = err instanceof Error ? err.message : String(err ?? '');
    ui.toast(detail && detail.length < 160 ? `${message}: ${detail}` : message, { kind: 'error' });
  }

  /** Take annotations of the opened files off the pages. Pass the same function for as long as nothing changes. */
  setRemovedAnnotations(removed: App['removedAnnotations']) {
    if (removed === this.removedAnnotations) return;
    this.removedAnnotations = removed;
    this.emit('annotations');
  }

  // ------------------------------------------------------------------ settings helpers

  /** Name used for comments. */
  author(): string {
    return this.settings.get('author', '') || 'Me';
  }

  // ------------------------------------------------------------------ documents

  /** Ask for files and open them. */
  async openDialog() {
    const exts = ['.pdf', ...this.registry.importers.flatMap((i) => i.extensions)];
    const files = await this.platform.pickFiles({ multiple: true, extensions: exts, title: 'Open' });
    if (files.length) await this.openFiles(files);
  }

  /**
   * Open files. With a document already open: desktop opens a new window; web asks to replace it.
   * Several files at once are combined into one document.
   */
  async openFiles(files: OpenedFile[], opts: { replace?: boolean } = {}) {
    if (!files.length) return;
    if (this.store.isOpen && !opts.replace) {
      if (this.platform.kind === 'desktop' && (await this.platform.openInNewWindow(files))) return;
      if (!(await this.confirmDiscard())) return;
    }
    const [first, ...rest] = files;
    const ok = await this.openDocument(first);
    if (ok && rest.length) {
      for (const f of rest) await this.appendFile(f, this.store.pages.length);
      this.store.markSaved();
    }
  }

  /** Returns false if the user cancelled. */
  async confirmDiscard(): Promise<boolean> {
    if (!this.store.dirty) return true;
    const r = await ui.saveChangesDialog(this.store.fileName || 'Untitled');
    if (r === 'cancel') return false;
    if (r === 'save') return this.save();
    return true;
  }

  /** Convert (if needed), decrypt-prompt and load a file as a Source. Null if cancelled/failed. */
  async loadSource(file: OpenedFile): Promise<Source | null> {
    let bytes = file.bytes;
    let name = file.name;
    if (!looksLikePdf(bytes)) {
      const ext = (name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();
      const imp = this.registry.importers.find((i) => i.extensions.includes(ext));
      if (!imp) {
        ui.toast(`“${name}” is not a PDF${this.registry.importers.length ? ' or a supported file type' : ''}.`, { kind: 'error' });
        return null;
      }
      try {
        bytes = await imp.toPdf(file, this);
        name = `${stripExt(name)}.pdf`;
      } catch (err) {
        this.reportError(`Could not convert “${name}”`, err);
        return null;
      }
    }
    let password: string | undefined;
    let wrong = false;
    for (;;) {
      try {
        const pdf = await loadPdf(bytes, password);
        const encrypted = await detectEncryption(pdf, bytes);
        return { id: uid('s'), name, bytes, pdf, numPages: pdf.numPages, encrypted, password };
      } catch (err) {
        if (err instanceof NeedPasswordError) {
          wrong = err.wrong || wrong;
          const pw = await ui.promptDialog('Password required', {
            type: 'password',
            label: 'Password',
            ok: 'Open',
            message: wrong ? `That password didn’t work. Try again to open “${name}”.` : `“${name}” is protected. Enter its password to open it.`,
          });
          if (pw === null) return null;
          password = pw;
          wrong = true;
          continue;
        }
        this.reportError(`Could not open “${name}”`, err);
        return null;
      }
    }
  }

  /** Page entries for (some of) a source's pages. */
  async pagesFromSource(src: Source, indices?: number[]): Promise<Omit<Page, 'id'>[]> {
    const list = indices ?? Array.from({ length: src.numPages }, (_, i) => i);
    const out: Omit<Page, 'id'>[] = [];
    for (const index of list) {
      const p = await getPdfPage(src, index);
      const vp = p.getViewport({ scale: 1 });
      out.push({ src: src.id, index, rotate: 0, w: vp.width, h: vp.height, objs: [] });
    }
    return out;
  }

  /** Replace the current document with a file. */
  async openDocument(file: OpenedFile): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const src = await this.loadSource(file);
      if (!src) return false;
      const pages = await this.pagesFromSource(src);
      this.store.reset();
      this.store.addSource(src);
      this.store.state.pages = pages.map((p) => ({ ...p, id: uid('p') }) as Page);
      this.store.fileName = src.name;
      this.store.filePath = file.path || null;
      this.store.fileHandle = file.handle || null;
      if (file.path) this.platform.addRecent(file.path);
      this.store.emit('change', { structure: true, pages: 'all', meta: true });
      this.store.emit('doc');
      if (src.encrypted)
        ui.toast(
          this.registry.exportHooks.some((h) => h.prepareSource && /protect/.test(h.id))
            ? 'This PDF is password protected. Your changes will be saved with the same protection (Protect › Remove Password to save it without).'
            : 'This PDF is protected. You can view and mark it up; saving keeps edits but may store pages as images unless you remove the protection.',
          { kind: 'info', ms: 7000 },
        );
      return true;
    } finally {
      this.busy = false;
    }
  }

  /** Insert all pages of a file at `at` (undoable). Returns the new pages. */
  async appendFile(file: OpenedFile, at = this.store.pages.length, indices?: number[]): Promise<Page[]> {
    const src = await this.loadSource(file);
    if (!src) return [];
    this.store.addSource(src);
    const pages = await this.pagesFromSource(src, indices);
    return this.store.insertPages(at, pages, `Insert ${src.name}`);
  }

  /** Create a new document from PDF bytes (e.g. "Create from images"). */
  async openBytes(bytes: Uint8Array, name: string) {
    return this.openFiles([{ name, bytes }]);
  }

  closeDocument() {
    this.store.reset();
  }

  // ------------------------------------------------------------------ text

  /** All text on a page (pdf.js text plus providers such as OCR), display coordinates. */
  async getTextItems(pageId: string): Promise<TextItem[]> {
    const page = this.store.page(pageId);
    if (!page) return [];
    const src = this.store.source(page.src);
    const items = [...(await getPdfTextItems(src, page.index))];
    for (const p of this.registry.textProviders) {
      try {
        items.push(...(await p.fn(page, this)));
      } catch (err) {
        console.warn('[inkpad] text provider failed', p.id, err);
      }
    }
    return items;
  }

  // ------------------------------------------------------------------ export & save

  /** Build PDF bytes with a progress overlay. Shows warnings. Null on failure. */
  async exportPdf(opts: Partial<ExportOptions> = {}, title = 'Preparing PDF'): Promise<ExportResult | null> {
    if (!this.store.isOpen) return null;
    const prog = ui.progress(title);
    try {
      const res = await exportPdf(this, { purpose: 'save', ...opts, onProgress: (f, t) => prog.set(f, t) } as ExportOptions);
      if (res.warnings.length) ui.toast([...new Set(res.warnings)].join(' '), { kind: 'warn', ms: 9000 });
      return res;
    } catch (err) {
      this.reportError('Could not create the PDF', err);
      return null;
    } finally {
      prog.close();
    }
  }

  /** Suggested output name, e.g. "contract.pdf". */
  outputName(suffix = '') {
    const base = stripExt(this.store.fileName || 'Untitled');
    return `${base}${suffix}.pdf`;
  }

  /** Save in place when possible, otherwise Save As. Resolves true when saved. */
  async save(): Promise<boolean> {
    const inPlace = (this.platform.kind === 'desktop' && !!this.store.filePath) || (this.platform.kind === 'web' && !!this.store.fileHandle?.createWritable);
    return this.saveTo(!inPlace);
  }

  async saveAs(): Promise<boolean> {
    return this.saveTo(true);
  }

  private async saveTo(saveAs: boolean): Promise<boolean> {
    if (!this.store.isOpen || this.busy) return false;
    this.viewer?.commitEdits();
    this.busy = true;
    try {
      const res = await this.exportPdf({ purpose: 'save' }, 'Saving');
      if (!res) return false;
      const r = await this.platform.saveFile({
        bytes: res.bytes,
        name: this.outputName(),
        path: this.store.filePath,
        handle: this.store.fileHandle,
        saveAs,
        title: 'Save PDF',
      });
      if (!r) return false;
      this.store.fileName = r.name;
      if (r.path) {
        this.store.filePath = r.path;
        this.platform.addRecent(r.path);
      }
      if (r.handle) this.store.fileHandle = r.handle;
      this.store.markSaved();
      this.store.emit('change', { meta: true });
      this.emit('saved', { name: r.name, path: r.path, bytes: res.bytes });
      this.announceSaved(r);
      return true;
    } catch (err) {
      this.reportError('Could not save', err);
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** Say that a file was saved, unless the system already did. */
  announceSaved(r: SaveResult) {
    if (r.shared) return;
    ui.toast(this.platform.kind === 'web' && !r.handle ? `Downloaded ${r.name}` : `Saved ${r.name}`, { kind: 'success' });
  }

  /** Save arbitrary bytes as a new file (exports, extracted pages...). */
  async saveCopy(bytes: Uint8Array, name: string, title = 'Save'): Promise<boolean> {
    const r = await this.platform.saveFile({ bytes, name, saveAs: true, title });
    if (r) this.announceSaved(r);
    return !!r;
  }
}

/** The application singleton. Features receive it in install(app); import it only when unavoidable. */
export const app = new App();
