/**
 * Images → PDF: the importer that lets Open (and drag & drop) accept images, and
 * "Create PDF from Images" with page size, margins and page order.
 */
import { ArrowDown, ArrowUp, X } from 'lucide-static';
import { PDFDocument, type PDFImage } from 'pdf-lib';
import type { App } from '../../core/app';
import type { OpenedFile } from '../../core/types';
import { h, svgEl } from '../../core/ui';
import { fmtBytes, sniffImage, stripExt } from '../../core/util';
import { MARGINS, imagePlacement, jpegOrientation, jpegSize, type PageSizeChoice } from './imagepage';
import { field, optionsDialog, selectEl, yieldUI } from './shared';

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];

const extOf = (name: string) => (name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();

function mimeOf(bytes: Uint8Array, name: string): string {
  const sniffed = sniffImage(bytes);
  if (sniffed) return sniffed;
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  const ext = extOf(name).slice(1);
  return ext ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : 'application/octet-stream';
}

/** Decode with the browser (EXIF orientation applied) and re-encode for PDF embedding. */
async function decodeToCanvas(bytes: Uint8Array, mime: string): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    if (!c.width || !c.height) throw new Error('The image is empty.');
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c;
  } catch (err) {
    if (err instanceof Error && err.message === 'The image is empty.') throw err;
    throw new Error('the image is damaged or in a format this system cannot decode');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function hasAlpha(c: HTMLCanvasElement): boolean {
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const rows = Math.min(c.height, 512);
  const step = Math.max(1, Math.floor(c.height / rows));
  for (let y = 0; y < c.height; y += step) {
    const d = ctx.getImageData(0, y, c.width, 1).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
  }
  return false;
}

function encode(c: HTMLCanvasElement, type: string, q?: number): Promise<Uint8Array> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? b.arrayBuffer().then((ab) => res(new Uint8Array(ab)), rej) : rej(new Error('Could not encode the image.'))), type, q));
}

/** Embed one image file into `doc`, converting formats pdf-lib cannot embed directly. */
export async function embedImageFile(doc: PDFDocument, bytes: Uint8Array, name: string): Promise<PDFImage> {
  const mime = mimeOf(bytes, name);
  if (mime === 'image/jpeg') {
    const size = jpegSize(bytes);
    if (jpegOrientation(bytes) === 1 && size && size.components !== 4) {
      try {
        return await doc.embedJpg(bytes);
      } catch {
        /* fall through to re-encode */
      }
    }
    const c = await decodeToCanvas(bytes, mime);
    const out = await encode(c, 'image/jpeg', 0.92);
    c.width = c.height = 0;
    return doc.embedJpg(out);
  }
  if (mime === 'image/png') {
    try {
      return await doc.embedPng(bytes);
    } catch {
      /* unusual PNG: let the browser decode it */
    }
  }
  const c = await decodeToCanvas(bytes, mime);
  const photo = mime === 'image/webp' && !hasAlpha(c);
  const out = await encode(c, photo ? 'image/jpeg' : 'image/png', 0.92);
  c.width = c.height = 0;
  return photo ? doc.embedJpg(out) : doc.embedPng(out);
}

export interface ImagesToPdfOptions {
  size: PageSizeChoice;
  margin: number;
  title?: string;
  onProgress?: (fraction: number, text: string) => void;
  cancelled?: () => boolean;
}

/** One page per image. Null when cancelled. */
export async function imagesToPdf(files: { name: string; bytes: Uint8Array }[], o: ImagesToPdfOptions): Promise<Uint8Array | null> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    if (o.cancelled?.()) return null;
    o.onProgress?.(i / files.length, `Image ${i + 1} of ${files.length}`);
    const f = files[i];
    let img: PDFImage;
    try {
      img = await embedImageFile(doc, f.bytes, f.name);
    } catch (err) {
      throw new Error(`“${f.name}” could not be read${err instanceof Error && err.message ? ` (${err.message})` : ''}`);
    }
    const pl = imagePlacement(img.width, img.height, o.size, o.margin);
    const page = doc.addPage([pl.pageW, pl.pageH]);
    page.drawImage(img, { x: pl.x, y: pl.y, width: pl.w, height: pl.h });
    await yieldUI();
  }
  if (o.title) doc.setTitle(o.title);
  doc.setCreator('Inkpad');
  doc.setProducer('Inkpad');
  o.onProgress?.(1, 'Writing PDF');
  return doc.save({ useObjectStreams: true });
}

/** Importer: opening an image creates a one-page PDF. */
export async function imageFileToPdf(file: OpenedFile): Promise<Uint8Array> {
  const bytes = await imagesToPdf([file], { size: 'fit', margin: 0, title: stripExt(file.name) });
  return bytes!;
}

// ------------------------------------------------------------------ Create PDF from images

interface Entry {
  file: OpenedFile;
  url: string;
}

export async function createFromImages(app: App, initial?: OpenedFile[]) {
  let files = initial;
  if (!files) files = await app.platform.pickFiles({ multiple: true, extensions: IMAGE_EXTS, title: 'Choose Images' });
  files = files.filter((f) => f.bytes?.length);
  if (!files.length) return;

  const entries: Entry[] = [];
  const addFiles = (list: OpenedFile[]) => {
    for (const f of list) {
      if (!IMAGE_EXTS.includes(extOf(f.name)) && !sniffImage(f.bytes)) {
        app.ui.toast(`“${f.name}” is not a supported image.`, { kind: 'warn' });
        continue;
      }
      entries.push({ file: f, url: URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: mimeOf(f.bytes, f.name) })) });
    }
  };
  addFiles(files);
  if (!entries.length) return;

  const s = app.settings;
  const size = selectEl(
    [
      { value: 'fit', label: 'Fit to image' },
      { value: 'letter', label: 'US Letter (8.5 × 11 in)' },
      { value: 'a4', label: 'A4 (210 × 297 mm)' },
    ],
    s.get('convert.fromImages.size', 'fit'),
    'Page size',
  );
  const margin = selectEl(
    [
      { value: 'none', label: 'None' },
      { value: 'small', label: 'Small (0.25 in)' },
      { value: 'normal', label: 'Normal (0.5 in)' },
      { value: 'large', label: 'Large (1 in)' },
    ],
    s.get('convert.fromImages.margin', 'none'),
    'Margins',
  );

  const list = h('ol', { class: 'convert-list', 'aria-label': 'Page order' });
  const count = h('span', { class: 'convert-count' });
  const iconBtn = (icon: string, label: string, onclick: () => void, disabled = false) =>
    h('button', { class: 'convert-icon-btn', type: 'button', title: label, 'aria-label': label, disabled, onclick }, svgEl(icon));
  const move = (i: number, d: number, refocus = true) => {
    const j = i + d;
    if (j < 0 || j >= entries.length) return;
    [entries[i], entries[j]] = [entries[j], entries[i]];
    render(refocus ? j : -1);
  };
  const render = (focus = -1) => {
    list.replaceChildren(
      ...entries.map((e, i) => {
        const row = h(
          'li',
          { class: 'convert-item', tabindex: 0, 'aria-label': `${i + 1}. ${e.file.name}. Alt+Up or Alt+Down to move, Delete to remove.` },
          h('span', { class: 'convert-num' }, String(i + 1)),
          h('img', { class: 'convert-thumb', src: e.url, alt: '', loading: 'lazy' }),
          h('span', { class: 'convert-name' }, h('span', { class: 'convert-name-text', title: e.file.name }, e.file.name), h('small', null, fmtBytes(e.file.bytes.length))),
          h(
            'span',
            { class: 'convert-actions' },
            iconBtn(ArrowUp, 'Move up', () => move(i, -1), i === 0),
            iconBtn(ArrowDown, 'Move down', () => move(i, 1), i === entries.length - 1),
            iconBtn(X, 'Remove', () => remove(i), entries.length === 1),
          ),
        );
        row.addEventListener('keydown', (ev) => {
          if (ev.target !== row) return;
          if (ev.altKey && ev.key === 'ArrowUp') move(i, -1);
          else if (ev.altKey && ev.key === 'ArrowDown') move(i, 1);
          else if (ev.key === 'ArrowUp') (row.previousElementSibling as HTMLElement | null)?.focus();
          else if (ev.key === 'ArrowDown') (row.nextElementSibling as HTMLElement | null)?.focus();
          else if ((ev.key === 'Delete' || ev.key === 'Backspace') && entries.length > 1) remove(i);
          else return;
          ev.preventDefault();
          ev.stopPropagation();
        });
        return row;
      }),
    );
    count.textContent = entries.length === 1 ? '1 image' : `${entries.length} images · one page each`;
    if (focus >= 0) (list.children[Math.min(focus, entries.length - 1)] as HTMLElement | undefined)?.focus();
  };
  const remove = (i: number) => {
    if (entries.length <= 1) return;
    URL.revokeObjectURL(entries[i].url);
    entries.splice(i, 1);
    render(i);
  };
  const addBtn = h('button', { class: 'ui-btn', type: 'button' }, 'Add Images…');
  addBtn.addEventListener('click', async () => {
    const more = await app.platform.pickFiles({ multiple: true, extensions: IMAGE_EXTS, title: 'Add Images' });
    addFiles(more.filter((f) => f.bytes?.length));
    render();
  });
  render();

  const open = app.store.isOpen;
  const name = `convert-dest-${Math.random().toString(36).slice(2)}`;
  const destNew = h('input', { type: 'radio', name, value: 'new', checked: true });
  const destAppend = h('input', { type: 'radio', name, value: 'append' });
  const dest = open
    ? h(
        'div',
        { class: 'ui-field' },
        h('span', null, 'Destination'),
        h('div', { class: 'convert-radios', role: 'radiogroup', 'aria-label': 'Destination' }, h('label', { class: 'convert-radio' }, destNew, h('span', null, 'Create a new PDF')), h('label', { class: 'convert-radio' }, destAppend, h('span', null, `Add to the end of “${app.store.fileName || 'this document'}”`))),
      )
    : null;

  const body = h(
    'div',
    { class: 'ui-form' },
    h('div', { class: 'convert-row' }, field('Page size', size), field('Margins', margin)),
    h('div', { class: 'ui-field' }, h('div', { class: 'convert-list-head' }, h('span', null, 'Page order'), count), list, h('div', { class: 'convert-list-foot' }, addBtn)),
    dest,
  );
  let ok = false;
  try {
    ok = await optionsDialog(app, { title: 'Create PDF from Images', body, ok: open ? 'Continue' : 'Create PDF', width: 520 });
  } finally {
    if (!ok) entries.forEach((e) => URL.revokeObjectURL(e.url));
  }
  if (!ok) return;
  entries.forEach((e) => URL.revokeObjectURL(e.url));
  s.set('convert.fromImages.size', size.value);
  s.set('convert.fromImages.margin', margin.value);

  const append = open && destAppend.checked;
  const first = entries[0].file.name;
  const outName = entries.length === 1 ? `${stripExt(first)}.pdf` : `${stripExt(first)} and ${entries.length - 1} more.pdf`;
  const prog = app.ui.progress(append ? 'Adding images' : 'Creating PDF', { cancellable: true });
  let bytes: Uint8Array | null;
  try {
    bytes = await imagesToPdf(
      entries.map((e) => e.file),
      {
        size: size.value as PageSizeChoice,
        margin: MARGINS[margin.value] ?? 0,
        title: entries.length === 1 ? stripExt(first) : undefined,
        onProgress: (f, t) => prog.set(f, t),
        cancelled: () => prog.cancelled,
      },
    );
  } catch (err) {
    app.reportError('Could not create the PDF', err);
    return;
  } finally {
    prog.close();
  }
  if (!bytes) return;
  if (append) {
    const at = app.store.pages.length;
    const added = await app.appendFile({ name: outName, bytes }, at);
    if (added.length) {
      app.viewer?.goToPage?.(at);
      app.ui.toast(`Added ${added.length} page${added.length === 1 ? '' : 's'}.`, { kind: 'success' });
    }
  } else await app.openBytes(bytes, outName);
}
