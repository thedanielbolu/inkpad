/**
 * Export pages as images: PNG or JPEG at 72-600 dpi. One page → one image file; several pages →
 * a zip ("<name>-images.zip", stored without recompression since images are already compressed),
 * written page by page so encoded pages are not all held in memory at once.
 */
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import { imageFileName, safeScale, setImageDpi } from './imagepage';
import { baseName, canvasToBytes, checkbox, field, hasBurnIn, optionsDialog, pageChooser, preparePages, requireDoc, selectEl, yieldUI } from './shared';
import { ZipStream } from './zipstream';

const DPIS = [72, 150, 300, 600];

export async function exportImages(app: App) {
  if (!requireDoc(app)) return;
  const s = app.settings;
  const format = selectEl(
    [
      { value: 'png', label: 'PNG (lossless, best for text)' },
      { value: 'jpeg', label: 'JPEG (smaller, best for photos)' },
    ],
    s.get('convert.images.format', 'png'),
    'Format',
  );
  const dpi = selectEl(
    DPIS.map((d) => ({ value: String(d), label: d === 72 ? '72 dpi (screen)' : d === 150 ? '150 dpi (standard)' : d === 300 ? '300 dpi (print)' : '600 dpi (high detail)' })),
    String(s.get('convert.images.dpi', 150)),
    'Resolution',
  );
  const quality = h('input', { type: 'range', min: 30, max: 100, step: 1, value: s.get('convert.images.quality', 85), 'aria-label': 'JPEG quality' });
  const qOut = h('output', null, `${quality.value}%`);
  quality.addEventListener('input', () => (qOut.textContent = `${quality.value}%`));
  const qField = field('JPEG quality', h('div', { class: 'ui-range' }, quality, qOut));
  const sync = () => (qField.hidden = format.value !== 'jpeg');
  format.addEventListener('change', sync);
  sync();
  const pages = pageChooser(app);
  const edits = checkbox('Include comments and edits', s.get('convert.images.edits', true), hasBurnIn(app) ? 'Applied redactions are always included.' : undefined);
  const body = h('div', { class: 'ui-form' }, h('div', { class: 'convert-row' }, field('Format', format), field('Resolution', dpi)), qField, pages.el, edits.el);
  const ok = await optionsDialog(app, {
    title: 'Export as Images',
    body,
    ok: 'Export…',
    validate: () => {
      const v = pages.value();
      return typeof v === 'string' ? v : undefined;
    },
  });
  if (!ok) return;
  const indices = pages.value() as number[];
  const fmt = format.value === 'jpeg' ? 'jpeg' : 'png';
  const d = Number(dpi.value) || 150;
  const q = Number(quality.value) / 100;
  s.set('convert.images.format', fmt);
  s.set('convert.images.dpi', d);
  s.set('convert.images.quality', Math.round(q * 100));
  s.set('convert.images.edits', edits.input.checked);
  await runExport(app, indices, fmt, d, q, edits.input.checked);
}

/** Rough upper estimate of the output size (scans and photos; text pages are much smaller). */
export function estimateImageBytes(pages: { w: number; h: number }[], dpi: number, fmt: 'png' | 'jpeg', quality: number): number {
  const perPixel = fmt === 'png' ? 1.5 : 0.1 + 0.5 * quality * quality;
  let total = 0;
  for (const p of pages) {
    const s = safeScale(p.w, p.h, dpi / 72);
    total += p.w * s * p.h * s * perPixel;
  }
  return total;
}

/** Above this estimated size, warn before starting. */
const LARGE_EXPORT = 1024 * 1024 * 1024;

async function runExport(app: App, indices: number[], fmt: 'png' | 'jpeg', dpi: number, quality: number, withEdits: boolean) {
  const sizes = indices.map((i) => app.store.pages[i]).filter(Boolean).map((p) => (p.rotate % 180 ? { w: p.h, h: p.w } : { w: p.w, h: p.h }));
  const estimate = estimateImageBytes(sizes, dpi, fmt, quality);
  if (estimate > LARGE_EXPORT) {
    const gb = Math.max(1, Math.round(estimate / 1024 / 1024 / 1024));
    const go = await app.ui.confirmDialog(
      'Export as Images',
      `These ${sizes.length} pages at ${dpi} dpi could add up to about ${gb} GB${fmt === 'png' ? ' as PNG' : ''}, which may take a long time and a lot of memory. A lower resolution${fmt === 'png' ? ' or JPEG' : ''} makes much smaller files.`,
      { ok: 'Export Anyway' },
    );
    if (!go) return;
  }
  const set = await preparePages(app, indices, withEdits, 'export', 'Preparing pages');
  if (!set) return;
  const base = baseName(app);
  const ext = fmt === 'jpeg' ? 'jpg' : 'png';
  const mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
  const total = app.store.pages.length;
  // Several pages: each image goes into the zip stream as soon as it is encoded and is not kept.
  const zip = set.pages.length > 1 ? new ZipStream() : null;
  let single: { name: string; bytes: Uint8Array } | null = null;
  let done = 0;
  const prog = app.ui.progress('Exporting images', { cancellable: true });
  const ctrl = new AbortController();
  let reduced = false;
  // Abort an in-flight page render as soon as Cancel is pressed.
  const poll = setInterval(() => prog.cancelled && ctrl.abort(), 100);
  try {
    for (let i = 0; i < set.pages.length; i++) {
      if (prog.cancelled) break;
      const p = set.pages[i];
      prog.set(i / set.pages.length, `Page ${i + 1} of ${set.pages.length}`);
      const wanted = dpi / 72;
      const scale = safeScale(p.w, p.h, wanted);
      if (scale < wanted * 0.999) reduced = true;
      const canvas = await p.render(wanted, ctrl.signal);
      if (!canvas) break;
      let bytes = await canvasToBytes(canvas, mime, fmt === 'jpeg' ? quality : undefined);
      canvas.width = canvas.height = 0;
      bytes = setImageDpi(bytes, Math.round(scale * 72));
      const name = imageFileName(base, p.number, total, ext);
      if (zip) zip.add(name, bytes);
      else single = { name, bytes };
      done++;
      await yieldUI();
    }
  } catch (err) {
    clearInterval(poll);
    prog.close();
    set.dispose();
    app.reportError('Could not export the images', err);
    return;
  }
  clearInterval(poll);
  prog.close();
  set.dispose();
  if (prog.cancelled || done < set.pages.length) return;
  if (reduced) app.ui.toast('Some pages are very large, so they were exported at a lower resolution to stay within image size limits.', { kind: 'warn', ms: 7000 });
  if (!zip) {
    if (single) await app.saveCopy(single.bytes, single.name, 'Export Image');
    return;
  }
  const zprog = app.ui.progress('Creating zip file');
  let out: Uint8Array;
  try {
    await yieldUI();
    out = await zip.bytes();
  } catch (err) {
    app.reportError('Could not create the zip file', err);
    return;
  } finally {
    zprog.close();
  }
  await app.saveCopy(out, `${base}-images.zip`, 'Export Images');
}
