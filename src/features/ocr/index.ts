/**
 * Text recognition (OCR): makes scanned pages searchable, selectable and exportable.
 *
 *  - Command 'ocr' (Recognize text…) asks for pages, languages and options, then runs Tesseract
 *    locally (see engine.ts / run.ts). Results live in `page.data.ocr` (see geom.ts), one undo step
 *    per run. Command 'ocr-remove' clears them.
 *  - Text provider 'ocr' feeds Find, Redact and Export text; words under applied redactions are
 *    left out everywhere.
 *  - Page layer 'ocr' makes the words selectable while a text-selecting tool is active.
 *  - Export hook 'ocr' writes the words as invisible text, so saved PDFs are searchable.
 */
import { Eraser, ScanText } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import { getPdfTextItems } from '../../core/pdf';
import type { Page } from '../../core/types';
import { ocrDialog } from './dialog';
import { OCR_KEY, hasPageText, normRot, ocrOf, visibleWords, wordToTextItem } from './geom';
import { installLayer } from './layer';
import { drawInvisibleWords } from './pdfwrite';
import { isRunning, runOcr } from './run';
import './style.css';

const needDoc = (app: App) => {
  if (app.store.isOpen) return true;
  app.ui.toast('Open a PDF first.', { kind: 'info' });
  return false;
};

/** Ask for options and recognise text. `pageId` preselects one page. */
export async function openOcr(app: App, pageId?: string) {
  if (!needDoc(app)) return;
  if (isRunning()) {
    app.ui.toast('Text recognition is already running.', { kind: 'info' });
    return;
  }
  app.viewer.commitEdits();
  const opts = await ocrDialog(app, { pageId });
  if (opts) await runOcr(app, opts);
}

const pagesWithOcr = (app: App, ids?: string[]) => app.store.pages.filter((p) => (!ids || ids.includes(p.id)) && ocrOf(p));

/** Remove recognised text (all pages, or some). One undo step. */
export function removeOcr(app: App, ids?: string[]) {
  const pages = pagesWithOcr(app, ids);
  if (!pages.length) {
    app.ui.toast('There is no recognized text to remove.', { kind: 'info' });
    return;
  }
  const set = new Set(pages.map((p) => p.id));
  app.store.transact(
    'Remove recognized text',
    (s) => {
      for (const p of s.pages) {
        if (!set.has(p.id) || !p.data) continue;
        const { [OCR_KEY]: _gone, ...rest } = p.data;
        p.data = rest;
      }
    },
    { pages: [...set] },
  );
  app.ui.toast(`Removed recognized text from ${pages.length === 1 ? '1 page' : `${pages.length} pages`}.`, {
    kind: 'success',
    action: { label: 'Undo', run: () => void app.run('undo') },
  });
}

const feature: Feature = {
  id: 'ocr',
  install(app) {
    // ---------------------------------------------------------------- commands
    app.registerCommand({
      id: 'ocr',
      label: 'Recognize text (OCR)…',
      menu: 'tools',
      icon: ScanText,
      keywords: 'ocr scan scanned recognize text searchable optical character recognition',
      run: () => openOcr(app),
    });
    app.registerCommand({
      id: 'ocr-remove',
      label: 'Remove recognized text',
      menu: 'tools',
      icon: Eraser,
      keywords: 'ocr remove clear delete recognized text',
      enabled: () => app.store.isOpen && !isRunning() && app.store.pages.some((p) => ocrOf(p)),
      run: () => removeOcr(app),
    });

    // ---------------------------------------------------------------- tools
    app.registerTool({ id: 'ocr-recognize', mode: 'tools', label: 'Recognize text', icon: ScanText, order: 70, hint: 'Make scanned pages searchable and selectable (OCR).', action: (a) => openOcr(a) });
    app.registerTool({
      id: 'ocr-remove',
      mode: 'tools',
      label: 'Remove recognized text',
      icon: Eraser,
      order: 71,
      hint: 'Clear the text added by text recognition.',
      action: (a) => (needDoc(a) ? removeOcr(a) : undefined),
    });
    app.registerTool({ id: 'ocr-edit-recognize', mode: 'edit', label: 'Recognize text', icon: ScanText, order: 90, hint: 'Make scanned pages searchable and selectable (OCR).', action: (a) => openOcr(a) });

    // ---------------------------------------------------------------- page context menu
    app.registerPageMenu((page, _x, _y, a) =>
      ocrOf(page)
        ? [
            { label: 'Recognize text again…', icon: ScanText, run: () => void openOcr(a, page.id) },
            { label: 'Remove recognized text from this page', icon: Eraser, run: () => removeOcr(a, [page.id]) },
          ]
        : [{ label: 'Recognize text on this page…', icon: ScanText, run: () => void openOcr(a, page.id) }],
    );

    // ---------------------------------------------------------------- text for Find, Redact, Export
    app.registerTextProvider('ocr', (page) => {
      const data = ocrOf(page);
      if (!data) return [];
      const rot = normRot(data.rot ?? 0);
      return visibleWords(page).map((w) => wordToTextItem(w, rot));
    });

    // ---------------------------------------------------------------- selectable text layer
    installLayer(app);

    // ---------------------------------------------------------------- export: invisible text
    app.registerExportHook({
      id: 'ocr',
      order: 100,
      async decoratePage(ctx) {
        const data = ocrOf(ctx.page);
        if (!data?.words.length) return;
        const words = visibleWords(ctx.page);
        if (!words.length) return;
        const font = await ctx.font('helvetica');
        drawInvisibleWords(ctx.pdfPage, font, words, normRot(data.rot ?? 0), ctx.toPdf, ctx.rotate.angle);
      },
    });

    // ---------------------------------------------------------------- hint on scanned pages
    let hinted = false;
    app.store.on('doc', () => (hinted = false));
    app.on('tool', async () => {
      if (hinted || !app.tool()?.textSelect || !app.store.isOpen || isRunning()) return;
      const page: Page | undefined = app.store.page(app.viewer.currentPageId || '');
      if (!page || ocrOf(page)) return;
      try {
        if (hasPageText(await getPdfTextItems(app.store.source(page.src), page.index), 1)) return;
      } catch {
        return;
      }
      if (hinted || !app.tool()?.textSelect) return;
      hinted = true;
      app.ui.toast('This page is a scanned image, so its text can’t be selected yet.', {
        kind: 'info',
        ms: 8000,
        action: { label: 'Recognize text', run: () => void openOcr(app, page.id) },
      });
    });
  },
};

export default feature;
