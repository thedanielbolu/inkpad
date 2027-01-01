/**
 * Small pdf-lib helpers for Organize: blank pages, image files turned into one-page PDFs
 * (used when no importer handles an image type) and merging files into one new PDF.
 */
import { PDFDocument } from 'pdf-lib';
import type { App } from '../../core/app';
import { copyPages } from '../../core/copypages';
import { detachPages } from '../../core/pagetree';
import type { OpenedFile, Source } from '../../core/types';
import { looksLikePdf, sniffImage, stripExt } from '../../core/util';

/** One empty page of `w` x `h` points. */
export async function blankPdf(w: number, h: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([w, h]);
  doc.setCreator('InkPad');
  doc.setProducer('InkPad');
  return doc.save();
}

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'];
export const imageExtensions = () => [...IMAGE_EXTS];

function extOf(name: string) {
  return (name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();
}

/** Decode any browser-supported image to PNG bytes. */
async function toPngBytes(bytes: Uint8Array, mime: string): Promise<{ png: Uint8Array; w: number; h: number }> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the image'))), 'image/png'));
  return { png: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height };
}

/** One page per image, sized at 96 dpi and scaled down to fit a Letter/A4 sheet when larger. */
export async function imageToPdf(bytes: Uint8Array, nameHint = 'image'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const mime = sniffImage(bytes);
  let img;
  if (mime === 'image/png') img = await doc.embedPng(bytes);
  else if (mime === 'image/jpeg') img = await doc.embedJpg(bytes);
  else {
    const t = mime || (extOf(nameHint) === '.bmp' ? 'image/bmp' : 'image/*');
    img = await doc.embedPng((await toPngBytes(bytes, t)).png);
  }
  let w = img.width * 0.75;
  let h = img.height * 0.75;
  const long = 792;
  const short = 612;
  const k = Math.min(1, (w >= h ? long : short) / w, (w >= h ? short : long) / h);
  w *= k;
  h *= k;
  const page = doc.addPage([w, h]);
  page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  doc.setTitle(stripExt(nameHint));
  doc.setCreator('InkPad');
  return doc.save();
}

/**
 * Make a file loadable by app.loadSource: PDFs and types with a registered importer pass through;
 * images without an importer are turned into a PDF here. Returns null for unsupported files.
 */
export async function preparePdfFile(app: App, file: OpenedFile): Promise<OpenedFile | null> {
  if (looksLikePdf(file.bytes)) return file;
  const ext = extOf(file.name);
  if (app.registry.importers.some((i) => i.extensions.includes(ext))) return file;
  if (sniffImage(file.bytes) || IMAGE_EXTS.includes(ext)) {
    try {
      return { name: `${stripExt(file.name)}.pdf`, bytes: await imageToPdf(file.bytes, file.name) };
    } catch (err) {
      app.reportError(`Could not read the image “${file.name}”`, err);
      return null;
    }
  }
  return file; // loadSource explains that the type is not supported
}

/** PDF bytes for a file (converting through importers or the image fallback). */
async function pdfBytesFor(app: App, file: OpenedFile): Promise<Uint8Array> {
  if (looksLikePdf(file.bytes)) return file.bytes;
  const ext = extOf(file.name);
  const imp = app.registry.importers.find((i) => i.extensions.includes(ext));
  if (imp) return imp.toPdf(file, app);
  if (sniffImage(file.bytes) || IMAGE_EXTS.includes(ext)) return imageToPdf(file.bytes, file.name);
  throw new Error(`“${file.name}” is not a PDF or a supported file type.`);
}

/** Merge files into one new PDF (in order). Throws a readable error for protected files. */
export async function mergeFiles(app: App, files: OpenedFile[], onProgress?: (f: number, text: string) => void): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    onProgress?.(i / files.length, f.name);
    const bytes = await pdfBytesFor(app, f);
    let src: PDFDocument;
    try {
      src = await PDFDocument.load(bytes, { updateMetadata: false });
    } catch (err: any) {
      if (/encrypt/i.test(String(err?.message || err))) throw new Error(`“${f.name}” is password-protected. Open it and remove the protection first, or add it to the open document instead.`);
      throw err;
    }
    detachPages(src);
    copyPages(out, src, src.getPageIndices()).forEach((p) => out.addPage(p));
    await new Promise((r) => setTimeout(r, 0));
  }
  out.setCreator('InkPad');
  out.setProducer('InkPad');
  onProgress?.(1, 'Finishing');
  return out.save();
}

/** Sources for blank pages, cached per size while they stay loaded in the store. */
const blankCache = new Map<string, Source>();

export async function blankSource(app: App, w: number, h: number): Promise<Source | null> {
  const key = `${w.toFixed(2)}x${h.toFixed(2)}`;
  const cached = blankCache.get(key);
  if (cached && app.store.sources.get(cached.id) === cached) return cached;
  const src = await app.loadSource({ name: 'Blank page.pdf', bytes: await blankPdf(w, h) });
  if (!src) return null;
  app.store.addSource(src);
  blankCache.set(key, src);
  return src;
}
