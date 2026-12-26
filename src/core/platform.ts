/**
 * Platform adapter: the only code that differs between the desktop (Electron) app and the web app.
 * Features must go through `app.platform` for files, never touch `window.inkpadDesktop` directly.
 */
import { zipSync } from 'fflate';
import type { OpenedFile } from './types';
import { dialog, h, onPressOutside, toast } from './ui';
import { isIOS } from './util';

export interface SaveRequest {
  bytes: Uint8Array;
  /** Suggested file name including extension. */
  name: string;
  /** Existing path to overwrite (desktop) when not `saveAs`. */
  path?: string | null;
  /** Existing handle to overwrite (web) when not `saveAs`. */
  handle?: any;
  /** Always ask where to save. */
  saveAs?: boolean;
  /** MIME type, default application/pdf. */
  mime?: string;
  /** Dialog title. */
  title?: string;
}

export interface SaveResult {
  name: string;
  path?: string;
  handle?: any;
  /** Saved or sent through the share window of an iPad or iPhone, which confirms it itself. */
  shared?: boolean;
}

export interface RecentFile {
  name: string;
  path: string;
}

export interface Platform {
  kind: 'web' | 'desktop';
  os: 'mac' | 'win' | 'linux' | 'other';
  /** Ask the user for files. `extensions` like ['.pdf', '.png']. Returns [] when cancelled. */
  pickFiles(o?: { multiple?: boolean; extensions?: string[]; title?: string }): Promise<OpenedFile[]>;
  /** Save bytes. Returns null when cancelled. */
  saveFile(o: SaveRequest): Promise<SaveResult | null>;
  /**
   * Save several files at once (desktop: pick a folder; web: one download each; iPad and iPhone: the share window,
   * or one zip with the name `zipName` where that is missing). Returns count saved.
   */
  saveFiles(files: { name: string; bytes: Uint8Array; mime?: string }[], title: string, zipName: string): Promise<number>;
  /** Window title / edited dot / represented file. */
  setDocumentState(o: { title: string; dirty: boolean; path?: string | null }): void;
  /** Files opened from Finder, the Dock, the command line or the OS "Open with". */
  onOpenFiles(cb: (files: OpenedFile[]) => void): void;
  /** Native menu commands (desktop). */
  onMenuCommand(cb: (id: string) => void): void;
  /** Window close request: resolve true to allow closing. */
  onCloseRequest(cb: () => Promise<boolean>): void;
  /** Open files in a new window (desktop). Returns false when unsupported. */
  openInNewWindow(files: OpenedFile[]): Promise<boolean>;
  addRecent(path: string): void;
  getRecent(): Promise<RecentFile[]>;
  clearRecent(): Promise<void>;
  /** Read a file by path (desktop recents). */
  readPath(path: string): Promise<OpenedFile | null>;
  openExternal(url: string): void;
  revealInFolder?(path: string): void;
  /** Tell the host the UI is ready to receive files. */
  ready(): void;
}

declare global {
  interface Window {
    inkpadDesktop?: any;
  }
}

function detectOs(): Platform['os'] {
  const p = (navigator as any).userAgentData?.platform || navigator.platform || navigator.userAgent;
  if (/mac/i.test(p)) return 'mac';
  if (/win/i.test(p)) return 'win';
  if (/linux/i.test(p)) return 'linux';
  return 'other';
}

function toBytes(v: any): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return new Uint8Array(v || []);
}

// ------------------------------------------------------------------ desktop

class DesktopPlatform implements Platform {
  kind = 'desktop' as const;
  os: Platform['os'];
  private api = window.inkpadDesktop;
  constructor() {
    const p = this.api.platform;
    this.os = p === 'darwin' ? 'mac' : p === 'win32' ? 'win' : p === 'linux' ? 'linux' : 'other';
  }
  async pickFiles(o: { multiple?: boolean; extensions?: string[]; title?: string } = {}) {
    const res = await this.api.pickFiles(o);
    return (res || []).map((f: any) => ({ ...f, bytes: toBytes(f.bytes) }));
  }
  async saveFile(o: SaveRequest) {
    return (await this.api.saveFile({ ...o, bytes: o.bytes })) || null;
  }
  async saveFiles(files: { name: string; bytes: Uint8Array }[], title?: string) {
    return (await this.api.saveFiles({ files, title })) || 0;
  }
  setDocumentState(o: { title: string; dirty: boolean; path?: string | null }) {
    this.api.setDocumentState(o);
  }
  onOpenFiles(cb: (files: OpenedFile[]) => void) {
    this.api.onOpenFiles((files: any[]) => cb(files.map((f) => ({ ...f, bytes: toBytes(f.bytes) }))));
  }
  onMenuCommand(cb: (id: string) => void) {
    this.api.onMenu(cb);
  }
  onCloseRequest(cb: () => Promise<boolean>) {
    this.api.onCloseRequest(cb);
  }
  async openInNewWindow(files: OpenedFile[]) {
    await this.api.openInNewWindow(files);
    return true;
  }
  addRecent(path: string) {
    this.api.addRecent(path);
  }
  async getRecent() {
    return (await this.api.getRecent()) || [];
  }
  async clearRecent() {
    await this.api.clearRecent();
  }
  async readPath(path: string) {
    const f = await this.api.readPath(path);
    return f ? { ...f, bytes: toBytes(f.bytes) } : null;
  }
  openExternal(url: string) {
    this.api.openExternal(url);
  }
  revealInFolder(path: string) {
    this.api.reveal(path);
  }
  ready() {
    this.api.ready();
  }
}

// ------------------------------------------------------------------ web

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.txt': 'text/plain',
  '.zip': 'application/zip',
  '.json': 'application/json',
  '.p12': 'application/x-pkcs12',
  '.pfx': 'application/x-pkcs12',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.fdf': 'application/vnd.fdf',
  '.html': 'text/html',
};

const extOf = (name: string) => (name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();

const mimeOf = (name: string) => MIME_BY_EXT[extOf(name)] || 'application/octet-stream';

/** One zip with all the files. PDFs are compressed already, so they are stored as they are. */
function zip(files: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const byName = new Map<string, Uint8Array>();
  for (const f of files) {
    let { name } = f;
    for (let n = 2; byName.has(name); n++) name = f.name.replace(/(\.[^.]+)?$/, ` (${n})$1`);
    byName.set(name, f.bytes);
  }
  return zipSync(Object.fromEntries(byName), { level: 0 });
}

class WebPlatform implements Platform {
  kind = 'web' as const;
  os = detectOs();
  private openCbs: ((f: OpenedFile[]) => void)[] = [];
  /** Where downloads start on iPad and iPhone. It stays, since Safari may still be asking about the last one. */
  private frame?: HTMLIFrameElement;

  constructor() {
    // Files launched through the installed PWA's file handler.
    const lq = (window as any).launchQueue;
    if (lq?.setConsumer) {
      lq.setConsumer(async (params: any) => {
        const files: OpenedFile[] = [];
        for (const h of params.files || []) {
          const f = await h.getFile();
          files.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), handle: h, type: f.type });
        }
        if (files.length) this.openCbs.forEach((cb) => cb(files));
      });
    }
  }

  async pickFiles(o: { multiple?: boolean; extensions?: string[]; title?: string } = {}): Promise<OpenedFile[]> {
    const exts = o.extensions || ['.pdf'];
    const w = window as any;
    if (w.showOpenFilePicker) {
      try {
        const accept: Record<string, string[]> = {};
        for (const e of exts) {
          const m = MIME_BY_EXT[e] || 'application/octet-stream';
          (accept[m] ||= []).push(e);
        }
        const handles = await w.showOpenFilePicker({ multiple: !!o.multiple, types: [{ description: o.title || 'Files', accept }], excludeAcceptAllOption: false });
        const out: OpenedFile[] = [];
        for (const h of handles) {
          const f = await h.getFile();
          out.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), handle: h, type: f.type });
        }
        return out;
      } catch (err: any) {
        if (err?.name === 'AbortError') return [];
        // fall through to <input>
      }
    }
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = !!o.multiple;
      input.accept = exts.join(',');
      input.style.display = 'none';
      let settled = false;
      input.onchange = async () => {
        settled = true;
        const out: OpenedFile[] = [];
        for (const f of Array.from(input.files || [])) out.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), type: f.type });
        input.remove();
        resolve(out);
      };
      input.addEventListener('cancel', () => {
        if (!settled) resolve([]);
        input.remove();
      });
      document.body.append(input);
      input.click();
    });
  }

  async saveFile(o: SaveRequest): Promise<SaveResult | null> {
    const w = window as any;
    const mime = o.mime || mimeOf(o.name);
    if (o.handle && !o.saveAs && o.handle.createWritable) {
      try {
        const perm = await o.handle.requestPermission?.({ mode: 'readwrite' });
        if (!perm || perm === 'granted') {
          const ws = await o.handle.createWritable();
          await ws.write(o.bytes);
          await ws.close();
          return { name: o.handle.name || o.name, handle: o.handle };
        }
      } catch (err) {
        console.warn('Save in place failed, falling back to Save As', err);
      }
    }
    if (w.showSaveFilePicker) {
      try {
        const ext = extOf(o.name) || '.pdf';
        const handle = await w.showSaveFilePicker({ suggestedName: o.name, types: [{ description: o.title || 'File', accept: { [mime]: [ext] } }] });
        const ws = await handle.createWritable();
        await ws.write(o.bytes);
        await ws.close();
        return { name: handle.name, handle };
      } catch (err: any) {
        if (err?.name === 'AbortError') return null;
        console.warn('showSaveFilePicker failed, downloading instead', err);
      }
    }
    if (isIOS()) return (await this.share([{ name: o.name, bytes: o.bytes, mime }], o.name)) ? { name: o.name, shared: true } : null;
    this.download(o.bytes, o.name, mime);
    return { name: o.name };
  }

  /**
   * Save on an iPad or iPhone. The share window there has "Save to Files", can replace the file that was opened, and
   * tells us whether anything came of it. Returns false when nothing was saved, as far as we know.
   */
  private async share(files: { name: string; bytes: Uint8Array; mime?: string }[], zipName: string): Promise<boolean> {
    const data = { files: files.map((f) => new File([f.bytes as BlobPart], f.name, { type: f.mime || mimeOf(f.name) })) };
    const send = async (): Promise<string> => {
      // A tap beside the share window closes it and goes on to the page, where a pen would leave a dot. Catch it.
      // It also counts as a dialog, so that no key reaches the document meanwhile.
      const shield = h('div', { class: 'ui-backdrop ui-shield' });
      onPressOutside(shield, () => shield.remove());
      document.body.append(shield);
      try {
        await navigator.share(data); // called during the tap, or Safari refuses
        return 'done';
      } catch (err: any) {
        return String(err?.name);
      } finally {
        shield.remove();
      }
    };
    let outcome = navigator.canShare?.(data) ? await send() : '';
    if (outcome === 'NotAllowedError') {
      // Preparing the file took so long that the tap no longer counts. Ask for another one.
      let again: Promise<string> | undefined;
      const ready = dialog({
        title: files.length > 1 ? `${files.length} files are ready` : `“${files[0].name}” is ready`,
        body: h('p', null, 'Tap Save to choose where to put it.'),
        actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Save…', primary: true, value: 'save', run: () => void (again = send()) }],
      });
      outcome = (await ready.result) === 'save' ? await again! : 'AbortError';
    }
    if (outcome === 'done' || outcome === 'AbortError') return outcome === 'done';
    // No share window, for example on a page without https. Safari asks about each download, and a new question replaces
    // the one before, so several files go into one.
    if (files.length > 1) this.download(zip(files), zipName, MIME_BY_EXT['.zip']);
    else this.download(files[0].bytes, files[0].name, mimeOf(files[0].name));
    toast('Safari is asking about a download. InkPad can’t see your answer, so it doesn’t count the file as saved.', { ms: 9000 });
    return false;
  }

  private download(bytes: Uint8Array, name: string, mime: string) {
    // Safari on iPad and iPhone follows a download link like any other. It opens a file it can show in place of
    // InkPad, but offers to download plain data, and the name still makes that a PDF. By then it has begun to leave
    // the page, and a page in that state never loads another font: PDFs opened later stay blank. So the link goes
    // in a hidden frame, and only that one is left.
    const ios = isIOS();
    if (ios && !this.frame) {
      this.frame = document.createElement('iframe');
      this.frame.hidden = true;
      this.frame.title = 'Downloads';
      document.body.append(this.frame);
    }
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: ios ? 'application/octet-stream' : mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    (this.frame?.contentDocument ?? document).body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async saveFiles(files: { name: string; bytes: Uint8Array; mime?: string }[], _title: string, zipName: string) {
    const w = window as any;
    if (isIOS()) return (await this.share(files, zipName)) ? files.length : 0;
    if (w.showDirectoryPicker && files.length > 1) {
      try {
        const dir = await w.showDirectoryPicker({ mode: 'readwrite' });
        for (const f of files) {
          const h = await dir.getFileHandle(f.name, { create: true });
          const ws = await h.createWritable();
          await ws.write(f.bytes);
          await ws.close();
        }
        return files.length;
      } catch (err: any) {
        if (err?.name === 'AbortError') return 0;
      }
    }
    for (const f of files) {
      this.download(f.bytes, f.name, f.mime || mimeOf(f.name));
      await new Promise((r) => setTimeout(r, 250));
    }
    return files.length;
  }

  setDocumentState(o: { title: string; dirty: boolean }) {
    document.title = `${o.dirty ? '• ' : ''}${o.title ? o.title + ' — ' : ''}InkPad`;
  }
  onOpenFiles(cb: (files: OpenedFile[]) => void) {
    this.openCbs.push(cb);
  }
  onMenuCommand() {}
  onCloseRequest(cb: () => Promise<boolean>) {
    // Browsers only allow the generic prompt; the shell decides whether to show it.
    void cb;
  }
  async openInNewWindow() {
    return false;
  }
  addRecent() {}
  async getRecent() {
    return [];
  }
  async clearRecent() {}
  async readPath() {
    return null;
  }
  openExternal(url: string) {
    window.open(url, '_blank', 'noopener');
  }
  ready() {}
}

export function createPlatform(): Platform {
  return window.inkpadDesktop ? new DesktopPlatform() : new WebPlatform();
}
