/**
 * Runs recognition over pages: renders each page at about 300 dpi the way the user sees it
 * (user rotation applied), recognises it with Tesseract and stores the words in display
 * coordinates. All results are committed in one undo step. Cancel keeps finished pages.
 */
import type { App } from '../../core/app';
import { getPdfTextItems, pdfjs, renderPageCanvas } from '../../core/pdf';
import type { Page, Rot } from '../../core/types';
import { nextFrame } from '../../core/util';
import { rememberDownloaded, downloadedLangs, type OcrOptions } from './dialog';
import { MB_PER_LANGUAGE, OcrCancelled, OcrLoadError, createEngine, type OcrEngine } from './engine';
import { OCR_KEY, hasPageText, normRot, ocrOf, ocrScale, wordsFromBlocks, type OcrData } from './geom';

let running = false;
export const isRunning = () => running;

/** Rotate a canvas clockwise by `rot` (returns the same canvas for 0). Frees the input. */
function rotateCanvas(src: HTMLCanvasElement, rot: Rot): HTMLCanvasElement {
  if (!rot) return src;
  const out = document.createElement('canvas');
  const side = rot === 90 || rot === 270;
  out.width = side ? src.height : src.width;
  out.height = side ? src.width : src.height;
  const g = out.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, out.width, out.height);
  if (rot === 90) g.translate(src.height, 0);
  else if (rot === 180) g.translate(src.width, src.height);
  else g.translate(0, src.width);
  g.rotate((rot * Math.PI) / 180);
  g.drawImage(src, 0, 0);
  src.width = src.height = 0;
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function runOcr(app: App, opts: OcrOptions): Promise<void> {
  if (running) {
    app.ui.toast('Text recognition is already running.', { kind: 'info' });
    return;
  }
  const store = app.store;
  const docAtStart = store.primarySourceId;
  const lang = opts.langs.join('+');
  const targets = opts.pageIds.map((id) => store.page(id)).filter((p): p is Page => !!p);
  if (!targets.length) return;

  running = true;
  const prog = app.ui.progress('Recognizing text', { cancellable: true });
  const ctl = new AbortController();
  const poll = setInterval(() => {
    if (prog.cancelled && !ctl.signal.aborted) ctl.abort();
  }, 120);
  const results = new Map<string, { data: OcrData; src: string; index: number }>();
  let skipped = 0;
  let engine: OcrEngine | null = null;
  let cancelled = false;
  let failure: unknown = null;
  let todo: Page[] = [];

  try {
    // 1. Which pages need recognition.
    if (opts.skipText) {
      for (let i = 0; i < targets.length; i++) {
        if (ctl.signal.aborted) throw new OcrCancelled();
        const page = targets[i];
        if (targets.length > 1) prog.set(i / targets.length, `Checking page ${i + 1} of ${targets.length} for text…`);
        else prog.set(null, 'Checking the page for text…');
        const prev = ocrOf(page);
        if (prev && prev.lang === lang) {
          skipped++;
          continue;
        }
        let text = false;
        try {
          text = hasPageText(await getPdfTextItems(store.source(page.src), page.index));
        } catch {
          /* unreadable text: recognise it */
        }
        if (text) skipped++;
        else todo.push(page);
        if (i % 25 === 24) await nextFrame();
      }
    } else todo = targets;

    if (prog.cancelled) throw new OcrCancelled();
    if (!todo.length) {
      app.ui.toast(`${targets.length === 1 ? 'This page already has' : 'These pages already have'} text. To recognize ${targets.length === 1 ? 'it' : 'them'} anyway, turn off “Skip pages that already have text”.`, { kind: 'info', ms: 7000 });
      return;
    }

    // 2. Engine and language data.
    const have = new Set(downloadedLangs(app));
    const missing = opts.langs.filter((l) => !have.has(l));
    const loadingText = missing.length ? `Downloading language data (about ${missing.length * MB_PER_LANGUAGE} MB, first time only)…` : 'Loading language data…';
    prog.set(null, 'Starting text recognition…');
    engine = await createEngine(opts.langs, ctl.signal, (status, p) => {
      if (status === 'loading language traineddata') prog.set(p > 0 && p < 1 ? p : null, loadingText);
      else if (/initializ/i.test(status)) prog.set(null, 'Starting text recognition…');
    });
    rememberDownloaded(app, opts.langs);

    // 3. Pages.
    const n = todo.length;
    for (let k = 0; k < n; k++) {
      if (ctl.signal.aborted) throw new OcrCancelled();
      const page = store.page(todo[k].id);
      if (!page) continue; // removed meanwhile
      const label = n === 1 ? 'Recognizing the page' : `Recognizing page ${store.pageIndex(page.id) + 1} (${k + 1} of ${n})`;
      prog.set(k / n, `${label}…`);
      const rot = normRot(page.rotate || 0);
      const scale = ocrScale(page.w, page.h);
      let canvas: HTMLCanvasElement | null = await renderPageCanvas(store.source(page.src), page.index, scale, {
        annotationMode: pdfjs.AnnotationMode.DISABLE,
        background: 'white',
        signal: ctl.signal,
      });
      let blocks;
      try {
        if (prog.cancelled || ctl.signal.aborted) throw new OcrCancelled();
        canvas = rotateCanvas(canvas, rot);
        blocks = await engine.recognize(canvas, scale * 72, (f) => prog.set((k + Math.max(0, Math.min(1, f))) / n, `${label} (${Math.round(f * 100)}%)`));
        if (prog.cancelled || ctl.signal.aborted) throw new OcrCancelled();
      } finally {
        canvas.width = canvas.height = 0;
        canvas = null;
      }
      const words = wordsFromBlocks(blocks, scale, rot, page.w, page.h);
      results.set(page.id, { data: { lang, words, at: Date.now(), rot }, src: page.src, index: page.index });
      await nextFrame();
    }
    prog.set(1, 'Saving recognized text…');
  } catch (err) {
    if (err instanceof OcrCancelled || ctl.signal.aborted) cancelled = true;
    else failure = err;
  } finally {
    clearInterval(poll);
    engine?.terminate();
    prog.close();
    running = false;
  }

  // 4. Commit (one undo step), unless the document changed underneath.
  const committed: string[] = [];
  if (results.size && store.primarySourceId === docAtStart) {
    store.transact(
      'Recognize text',
      (s) => {
        for (const p of s.pages) {
          const r = results.get(p.id);
          if (!r || p.src !== r.src || p.index !== r.index) continue;
          p.data = { ...(p.data || {}), [OCR_KEY]: r.data };
          committed.push(p.id);
        }
      },
      { pages: [...results.keys()] },
    );
  }

  const words = committed.reduce((sum, id) => sum + (ocrOf(store.page(id))?.words.length || 0), 0);
  const skippedNote = skipped ? ` Skipped ${plural(skipped, 'page')} that already had text.` : '';
  if (failure) {
    const msg = failure instanceof OcrLoadError ? failure.message : 'Text recognition stopped because of an error.';
    if (!(failure instanceof OcrLoadError)) console.error('[inkpad] OCR failed', failure);
    app.ui.toast(committed.length ? `${msg} Text was recognized on ${plural(committed.length, 'page')}.` : msg, { kind: 'error', ms: 8000 });
    return;
  }
  if (cancelled) {
    app.ui.toast(committed.length ? `Stopped. Text was recognized on ${plural(committed.length, 'page')}; undo to remove it.` : 'Text recognition was cancelled.', { kind: 'info' });
    return;
  }
  if (!words) {
    app.ui.toast(`No text was found.${skippedNote}`, { kind: 'warn', ms: 7000 });
    return;
  }
  app.ui.toast(`Recognized ${plural(words, 'word')} on ${plural(committed.length, 'page')}.${skippedNote} Find, copy and save now include it.`, {
    kind: 'success',
    ms: 8000,
    action: app.tool()?.textSelect
      ? undefined
      : {
          label: 'Select text',
          run: () => {
            app.setMode('view');
            app.setTool('text-select');
          },
        },
  });
}
