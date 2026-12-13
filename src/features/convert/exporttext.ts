/**
 * Export text (.txt) and Word (.docx) from the document's text in reading order.
 * Text comes from app.getTextItems (PDF text plus OCR or other text providers), filtered to what
 * the user sees: text under applied redactions, white-out and edited lines is left out, and the
 * text of text boxes, edited lines and fill-in text is added (see visibletext.ts).
 */
import { strToU8 } from 'fflate';
import type { App } from '../../core/app';
import type { TextItem } from '../../core/types';
import { buildDocx, type DocxParagraph } from './docx';
import { baseName, requireDoc, yieldUI } from './shared';
import { bodySize, buildLines, buildParagraphs, documentText, headingLevel, type TextParagraph } from './textlayout';
import { visibleText } from './visibletext';

/** Collect text items for every page with a cancellable progress overlay. Null when cancelled. */
async function collectText(app: App, title: string): Promise<TextItem[][] | null> {
  app.viewer?.commitEdits?.();
  const pages = app.store.pages;
  const prog = app.ui.progress(title, { cancellable: true });
  const out: TextItem[][] = [];
  try {
    for (let i = 0; i < pages.length; i++) {
      if (prog.cancelled) return null;
      prog.set(i / pages.length, `Reading page ${i + 1} of ${pages.length}`);
      out.push(visibleText(await app.getTextItems(pages[i].id), pages[i].objs));
      if (i % 4 === 3) await yieldUI();
    }
    return out;
  } finally {
    prog.close();
  }
}

function noText(app: App, pages: TextItem[][]): boolean {
  if (pages.some((p) => p.some((it) => it.str.trim()))) return false;
  const hasOcr = app.registry.commands.has('ocr');
  app.ui.toast(`This PDF has no selectable text${hasOcr ? '. Run Recognize Text (OCR) first, then export again.' : '.'}`, { kind: 'warn', ms: 7000 });
  return true;
}

export async function exportText(app: App) {
  if (!requireDoc(app)) return;
  const pages = await collectText(app, 'Exporting text');
  if (!pages || noText(app, pages)) return;
  const text = documentText(pages);
  // UTF-8 with BOM so Windows Notepad and Excel detect the encoding.
  const body = strToU8(text);
  const bytes = new Uint8Array(body.length + 3);
  bytes.set([0xef, 0xbb, 0xbf]);
  bytes.set(body, 3);
  await app.saveCopy(bytes, `${baseName(app)}.txt`, 'Export Text');
}

/** Paragraphs for Word, with heading levels from font size relative to the body size. */
export function docxPages(pages: TextItem[][]): { pages: DocxParagraph[][]; body: number } {
  const paras: TextParagraph[][] = pages.map((items) => buildParagraphs(buildLines(items)));
  const body = bodySize(paras.flat());
  return {
    body,
    pages: paras.map((list) => list.map((p) => ({ text: p.text, size: p.size, level: headingLevel(p, body) }))),
  };
}

export async function exportWord(app: App) {
  if (!requireDoc(app)) return;
  const pages = await collectText(app, 'Exporting to Word');
  if (!pages || noText(app, pages)) return;
  const { pages: docPages, body } = docxPages(pages);
  const first = app.store.pages[0];
  const rot = first.rotate % 180 !== 0;
  const serifCount = pages.flat().filter((it) => it.fontFamily === 'serif').length;
  const bytes = buildDocx({
    pages: docPages,
    bodySize: Math.max(8, Math.min(14, Math.round(body * 2) / 2)),
    pageSize: { w: rot ? first.h : first.w, h: rot ? first.w : first.h },
    serif: serifCount > pages.flat().length / 2,
    title: app.store.state.meta.title || baseName(app),
  });
  await app.saveCopy(bytes, `${baseName(app)}.docx`, 'Export to Word');
}
