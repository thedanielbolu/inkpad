/**
 * Print: renders the chosen pages (with comments and edits, or the original pages) at ~200 dpi with
 * pdf.js, puts one image per page into a hidden iframe whose @page rules match each page's size and
 * orientation with no margins, and calls the iframe's print(). Works the same in Electron and in
 * browsers because it only uses the standard print pipeline.
 */
import type { App } from '../../core/app';
import { isIOS } from '../../core/util';
import { printCss } from './printcss';
import { canvasToBlob, checkbox, hasBurnIn, optionsDialog, pageChooser, preparePages, requireDoc, yieldUI } from './shared';

const PRINT_DPI = 200;
/** Above this many pages, use JPEG to keep memory reasonable. */
const PNG_LIMIT = 30;

let active: { cleanup(): void } | null = null;
let running = false;

export async function printDocument(app: App) {
  if (!requireDoc(app) || running) return;
  const pages = pageChooser(app, { initial: 'all' });
  const edits = checkbox(
    'Include comments and edits',
    app.settings.get('convert.print.edits', true),
    `Turn off to print the original pages without your changes.${hasBurnIn(app) ? ' Applied redactions are always printed.' : ''}`,
  );
  const ok = await optionsDialog(app, {
    title: 'Print',
    body: (() => {
      const b = document.createElement('div');
      b.className = 'ui-form';
      b.append(pages.el, edits.el);
      return b;
    })(),
    ok: 'Print…',
    validate: () => {
      const v = pages.value();
      return typeof v === 'string' ? v : undefined;
    },
  });
  if (!ok) return;
  const indices = pages.value() as number[];
  app.settings.set('convert.print.edits', edits.input.checked);
  running = true;
  try {
    await runPrint(app, indices, edits.input.checked);
  } finally {
    running = false;
  }
}

async function runPrint(app: App, indices: number[], withEdits: boolean) {
  active?.cleanup();
  const set = await preparePages(app, indices, withEdits, 'print', 'Preparing to print');
  if (!set) return;
  const prog = app.ui.progress('Preparing to print', { cancellable: true });
  const ctrl = new AbortController();
  const urls: string[] = [];
  const items: { url: string; w: number; h: number }[] = [];
  const type = set.pages.length > PNG_LIMIT ? 'image/jpeg' : 'image/png';
  let failed: unknown = null;
  // Abort an in-flight page render as soon as Cancel is pressed.
  const poll = setInterval(() => prog.cancelled && ctrl.abort(), 100);
  try {
    for (let i = 0; i < set.pages.length; i++) {
      if (prog.cancelled) break;
      const p = set.pages[i];
      prog.set(i / set.pages.length, `Page ${i + 1} of ${set.pages.length}`);
      const canvas = await p.render(PRINT_DPI / 72, ctrl.signal);
      if (!canvas) break;
      const blob = await canvasToBlob(canvas, type, 0.92);
      canvas.width = canvas.height = 0;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      items.push({ url, w: p.w, h: p.h });
      await yieldUI();
    }
  } catch (err) {
    failed = err;
  } finally {
    clearInterval(poll);
    prog.close();
    set.dispose();
  }
  const revoke = () => urls.forEach((u) => URL.revokeObjectURL(u));
  if (failed) {
    revoke();
    app.reportError('Could not prepare the pages for printing', failed);
    return;
  }
  if (prog.cancelled || items.length < set.pages.length) {
    revoke();
    return;
  }
  await printImages(app, items, revoke);
}

/** Print one image per sheet. Exported for tests. */
export async function printImages(app: App, items: { url: string; w: number; h: number }[], revoke: () => void) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  iframe.title = 'Print';
  // Off-screen rather than display:none / visibility:hidden, which some engines skip when printing.
  iframe.style.cssText = 'position:fixed;left:-10000px;top:0;width:10px;height:10px;border:0;opacity:0;pointer-events:none;';
  document.body.append(iframe);
  let cleaned = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(fallback);
    iframe.remove();
    revoke();
    if (active === handle) active = null;
  };
  const handle = { cleanup };
  active = handle;
  try {
    const win = iframe.contentWindow;
    const doc = iframe.contentDocument;
    if (!win || !doc) throw new Error('Printing is not available here.');
    doc.open();
    doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();
    doc.title = app.store.fileName || 'Document';
    const { css, classOf } = printCss(items);
    const style = doc.createElement('style');
    style.textContent = css;
    doc.head.append(style);
    const loads: Promise<void>[] = [];
    for (const it of items) {
      const div = doc.createElement('div');
      div.className = `pg ${classOf(it.w, it.h)}`;
      const img = doc.createElement('img');
      img.alt = '';
      loads.push(
        new Promise<void>((res) => {
          img.onload = () => res();
          img.onerror = () => res();
        }),
      );
      img.src = it.url;
      div.append(img);
      doc.body.append(div);
    }
    const prog = app.ui.progress('Opening the print dialog');
    try {
      await Promise.all(loads);
    } finally {
      prog.close();
    }
    // On an iPad this comes as soon as the print window opens, which then draws the pages again whenever an option
    // changes. Keep them there.
    if (!isIOS()) win.addEventListener('afterprint', () => setTimeout(cleanup, 1000), { once: true });
    // Safety net when afterprint never fires; the next print also cleans up.
    fallback = setTimeout(cleanup, 10 * 60 * 1000);
    iframe.focus();
    win.focus();
    win.print();
    // The frame stays on an iPad. Without this it would also keep the keys of a hardware keyboard to itself.
    if (isIOS()) iframe.blur();
  } catch (err) {
    cleanup();
    app.reportError('Could not print', err);
  }
}
