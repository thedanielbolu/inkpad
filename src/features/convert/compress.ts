/**
 * Compress (Reduce File Size):
 *  - Optimize: lossless re-save (unused objects dropped, identical streams merged, streams
 *    recompressed, object streams).
 *  - Reduce images: also downsamples JPEG images drawn above 150 dpi and re-encodes them at
 *    quality 0.7 (images with masks, unusual colour spaces or unknown use are left alone).
 * Works on the exported document (edits included). Never produces a bigger file.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import type { App } from '../../core/app';
import type { ExportOptions } from '../../core/export';
import { collectGarbage, renumber } from '../../core/garbage';
import { h } from '../../core/ui';
import { fmtBytes } from '../../core/util';
import { jpegSize, stripJpegApp1 } from './imagepage';
import { SAVE_OPTS, dedupeStreams, measureImages, recompressStreams, targetSize } from './optimize';
import { optionsDialog, requireDoc, yieldUI } from './shared';

export type CompressLevel = 'optimize' | 'images';

const IMAGE_DPI = 150;
const JPEG_QUALITY = 0.7;

interface Report {
  bytes: Uint8Array;
  images: number;
}

class Cancelled extends Error {}

const refKey = (r: PDFRef) => `${r.objectNumber} ${r.generationNumber}`;

/** Colour space we can safely re-encode as an RGB JPEG; returns the replacement or null. */
function rgbColorSpace(doc: PDFDocument, dict: PDFDict): PDFName | PDFArray | null {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs === PDFName.of('DeviceRGB') || cs === PDFName.of('DeviceGray')) return PDFName.of('DeviceRGB');
  if (cs instanceof PDFArray && cs.size() === 2 && cs.lookup(0) === PDFName.of('ICCBased')) {
    const icc = cs.lookup(1);
    const n = icc && 'dict' in icc ? (icc as any).dict.lookup(PDFName.of('N')) : null;
    if (n instanceof PDFNumber && n.asNumber() === 3) return cs;
    if (n instanceof PDFNumber && n.asNumber() === 1) return PDFName.of('DeviceRGB');
  }
  void doc;
  return null;
}

async function resample(bytes: Uint8Array, w: number, h: number): Promise<Uint8Array | null> {
  const blob = new Blob([stripJpegApp1(bytes) as BlobPart], { type: 'image/jpeg' });
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } as ImageBitmapOptions);
  } catch {
    return null;
  }
  try {
    // Halve in steps for good quality on large reductions, then draw at the exact size.
    let src: CanvasImageSource = bmp;
    let sw = bmp.width;
    let sh = bmp.height;
    const temps: HTMLCanvasElement[] = [];
    while (sw / 2 >= w * 1.05 && sh / 2 >= h * 1.05) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(sw / 2));
      c.height = Math.max(1, Math.round(sh / 2));
      const cx = c.getContext('2d')!;
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(src, 0, 0, c.width, c.height);
      temps.push(c);
      src = c;
      sw = c.width;
      sh = c.height;
    }
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, h);
    const res = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/jpeg', JPEG_QUALITY));
    for (const t of temps) t.width = t.height = 0;
    out.width = out.height = 0;
    return res ? new Uint8Array(await res.arrayBuffer()) : null;
  } finally {
    bmp.close();
  }
}

/** Downsample eligible JPEG images in place. Returns how many were replaced. */
async function reduceImages(doc: PDFDocument, prog: (f: number, t: string) => void, cancelled: () => boolean): Promise<number> {
  const ctx = doc.context;
  const { uses, unsafe } = measureImages(doc);
  const candidates: { ref: PDFRef; stream: PDFRawStream; target: { w: number; h: number }; cs: PDFName | PDFArray }[] = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const k = refKey(ref);
    const use = uses.get(k);
    if (!use || unsafe.has(k)) continue;
    const f = d.lookup(PDFName.of('Filter'));
    const dct = f === PDFName.of('DCTDecode') || (f instanceof PDFArray && f.size() === 1 && f.lookup(0) === PDFName.of('DCTDecode'));
    if (!dct) continue;
    if (d.has(PDFName.of('SMask')) || d.has(PDFName.of('Mask')) || d.has(PDFName.of('Decode')) || d.has(PDFName.of('DecodeParms')) || d.has(PDFName.of('SMaskInData'))) continue;
    if (d.lookup(PDFName.of('ImageMask'))?.toString() === 'true') continue;
    const bpc = d.lookup(PDFName.of('BitsPerComponent'));
    if (!(bpc instanceof PDFNumber) || bpc.asNumber() !== 8) continue;
    const cs = rgbColorSpace(doc, d);
    if (!cs) continue;
    const contents = obj.getContents();
    const info = jpegSize(contents);
    if (!info || (info.components !== 1 && info.components !== 3)) continue;
    const target = targetSize({ w: info.w, h: info.h }, use, IMAGE_DPI);
    if (!target) continue;
    candidates.push({ ref, stream: obj, target, cs });
  }
  let replaced = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (cancelled()) throw new Cancelled();
    const c = candidates[i];
    prog(0.25 + (0.5 * i) / candidates.length, `Reducing image ${i + 1} of ${candidates.length}`);
    const before = c.stream.getContents();
    const out = await resample(before, c.target.w, c.target.h);
    await yieldUI();
    if (!out || out.length >= before.length * 0.9) continue;
    const d = c.stream.dict.clone(ctx);
    d.set(PDFName.of('Width'), PDFNumber.of(c.target.w));
    d.set(PDFName.of('Height'), PDFNumber.of(c.target.h));
    d.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
    d.set(PDFName.of('ColorSpace'), c.cs);
    d.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
    d.delete(PDFName.of('DecodeParms'));
    ctx.assign(c.ref, PDFRawStream.of(d, out));
    replaced++;
  }
  return replaced;
}

/** Run the chosen level on PDF bytes. */
export async function compressBytes(input: Uint8Array, level: CompressLevel, prog: (f: number, t: string) => void, cancelled: () => boolean): Promise<Report> {
  prog(0.02, 'Reading document');
  const doc = await PDFDocument.load(input, { updateMetadata: false, throwOnInvalidObject: false } as any);
  await yieldUI();
  collectGarbage(doc);
  let images = 0;
  if (level === 'images') images = await reduceImages(doc, prog, cancelled);
  if (cancelled()) throw new Cancelled();
  prog(0.78, 'Removing duplicates');
  await yieldUI();
  dedupeStreams(doc);
  prog(0.82, 'Compressing streams');
  await recompressStreams(doc, { onYield: yieldUI, cancelled });
  if (cancelled()) throw new Cancelled();
  if (images) collectGarbage(doc); // the replaced ones can have had a color profile
  renumber(doc); // qpdf needs that to set a password
  prog(0.95, 'Writing file');
  await yieldUI();
  const bytes = await doc.save(SAVE_OPTS);
  return { bytes, images };
}

/** Size of the file on disk when the document is unchanged (what the user knows), otherwise null. */
function fileSizeIfUnchanged(app: App): number | null {
  const st = app.store;
  const src = st.primarySourceId ? st.source(st.primarySourceId) : null;
  if (!src || st.dirty) return null;
  const unchanged = st.pages.length === src.numPages && st.pages.every((p, i) => p.src === src.id && p.index === i && p.rotate === 0 && !p.objs.length);
  return unchanged ? Math.max(src.bytes.length, 1) : null;
}

/**
 * Run the export's output hooks (password protection, signatures) on bytes that were exported with
 * `skipPostProcess`. `protect: true` makes the protection hook treat this copy like a saved file:
 * a password the document was opened with, or one the user set, is applied to the copy too.
 */
export async function finishOutput(app: Pick<App, 'registry'>, bytes: Uint8Array, opts: Partial<ExportOptions>): Promise<Uint8Array> {
  const o = { ...opts, skipPostProcess: false, protect: true } as ExportOptions;
  let out = bytes;
  for (const hk of app.registry.sortedHooks()) if (hk.postProcess) out = await hk.postProcess(out, o, app as App);
  return out;
}

/**
 * Final bytes of the compressed copy and the size to compare them with. Both go through the same
 * output hooks, so an encrypted copy is never compared with unencrypted bytes (or the reverse).
 * `onDisk` is the size of the unchanged original file, which is already in its final form.
 */
export async function finishCompressed(
  app: Pick<App, 'registry'>,
  exported: Uint8Array,
  compressed: Uint8Array,
  opts: Partial<ExportOptions>,
  onDisk: number | null,
): Promise<{ bytes: Uint8Array; reference: number }> {
  const smaller = compressed.length < exported.length;
  const bytes = await finishOutput(app, smaller ? compressed : exported, opts);
  if (onDisk != null) return { bytes, reference: onDisk };
  return { bytes, reference: smaller ? (await finishOutput(app, exported, opts)).length : bytes.length };
}

export async function compressDocument(app: App) {
  if (!requireDoc(app)) return;
  const name = `convert-level-${Math.random().toString(36).slice(2)}`;
  const saved = app.settings.get<CompressLevel>('convert.compress.level', 'images');
  const option = (value: CompressLevel, title: string, desc: string) =>
    h(
      'label',
      { class: 'convert-choice' },
      h('input', { type: 'radio', name, value, checked: value === saved }),
      h('span', null, h('strong', null, title), h('small', null, desc)),
    );
  const body = h(
    'div',
    { class: 'ui-form' },
    h('p', { class: 'ui-intro' }, 'InkPad saves a smaller copy. Your open document is not changed.'),
    h(
      'div',
      { class: 'convert-choices', role: 'radiogroup', 'aria-label': 'Compression level' },
      option('optimize', 'Optimize', 'Lossless: removes unused and duplicate data and compresses it better. Looks identical.'),
      option('images', 'Reduce images', 'Also lowers photos to 150 dpi at good JPEG quality. Much smaller for scans and photos.'),
    ),
  );
  if (!(await optionsDialog(app, { title: 'Reduce File Size', body, ok: 'Compress' }))) return;
  const level = ((body.querySelector('input:checked') as HTMLInputElement | null)?.value as CompressLevel) || 'images';
  app.settings.set('convert.compress.level', level);

  app.viewer?.commitEdits?.();
  const opts = { purpose: 'export' as const, skipPostProcess: true };
  const exported = await app.exportPdf(opts, 'Preparing PDF');
  if (!exported) return;
  const prog = app.ui.progress('Reducing file size', { cancellable: true });
  let result: Report;
  try {
    result = await compressBytes(exported.bytes, level, (f, t) => prog.set(f, t), () => prog.cancelled);
  } catch (err) {
    prog.close();
    if (err instanceof Cancelled) return;
    app.reportError('Could not compress the PDF', err);
    return;
  }
  // Re-apply output hooks (password protection, signatures) to the smaller file.
  let bytes: Uint8Array;
  let reference: number;
  try {
    prog.set(0.97, 'Finishing');
    ({ bytes, reference } = await finishCompressed(app, exported.bytes, result.bytes, opts, fileSizeIfUnchanged(app)));
  } catch (err) {
    prog.close();
    app.reportError('Could not finish the compressed PDF', err);
    return;
  }
  prog.close();

  if (bytes.length >= reference) {
    await app.ui.dialog({
      title: 'Reduce File Size',
      body: h('p', null, `This PDF is already compact (${fmtBytes(reference)}). InkPad could not make it any smaller${level === 'optimize' ? '. Try “Reduce images” for documents with photos or scans.' : '.'}`),
      actions: [{ label: 'OK', primary: true }],
    }).result;
    return;
  }
  const pct = Math.round((1 - bytes.length / reference) * 100);
  const summary = h(
    'div',
    { class: 'convert-result' },
    h('div', { class: 'convert-sizes' }, h('div', null, h('small', null, 'Original'), h('strong', null, fmtBytes(reference))), h('div', { class: 'convert-arrow', 'aria-hidden': 'true' }, '→'), h('div', null, h('small', null, 'Compressed'), h('strong', null, fmtBytes(bytes.length)))),
    h('div', { class: 'convert-bar', role: 'img', 'aria-label': `${pct}% smaller` }, h('div', { class: 'convert-bar-fill', style: `width:${Math.max(2, 100 - pct)}%` })),
    h('p', { class: 'convert-saving' }, `${pct}% smaller${result.images ? ` · ${result.images} image${result.images === 1 ? '' : 's'} reduced` : ''}`),
  );
  const d = app.ui.dialog({
    title: 'Reduce File Size',
    body: summary,
    actions: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Save a Copy…', primary: true, value: 'save' },
    ],
  });
  if ((await d.result) !== 'save') return;
  await app.saveCopy(bytes, app.outputName(' (compressed)'), 'Save Compressed PDF');
}
