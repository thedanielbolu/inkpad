/**
 * Writes recognised words into a PDF page as invisible, searchable text (the "searchable image"
 * layer every OCR tool adds): Helvetica, filled with opacity 0 and text render mode 3, each word
 * sized to its box width (capped by its height) and stretched to the exact box width.
 *
 * All words of a page go into one text object with one shared graphics state, which keeps big
 * documents small (pdf-lib's drawText would add a graphics state and a text object per word).
 */
import {
  PDFFont,
  PDFPage,
  TextRenderingMode,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setCharacterSqueeze,
  setFillingGrayscaleColor,
  setFontAndSize,
  setGraphicsState,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  type PDFOperator,
} from 'pdf-lib';
import type { Rot } from '../../core/types';
import { encodableText, fitFontSize, fitHorizontalScale, textFrame, type OcrWord } from './geom';

/** Characters a pdf-lib font can encode (cached per font). */
const encCache = new WeakMap<PDFFont, Map<string, boolean>>();
export function fontCanEncode(font: PDFFont): (ch: string) => boolean {
  let m = encCache.get(font);
  if (!m) encCache.set(font, (m = new Map()));
  const cache = m;
  return (ch) => {
    let ok = cache.get(ch);
    if (ok === undefined) {
      try {
        font.encodeText(ch);
        ok = true;
      } catch {
        ok = false;
      }
      cache.set(ch, ok);
    }
    return ok;
  };
}

/**
 * Draw `words` (display coordinates, recognised with the page shown rotated by `rot`) on `page`.
 * `toPdf` maps display points to PDF user space; `baseAngle` is the rotation (degrees,
 * counter-clockwise) that makes text upright on the displayed page (the page's own /Rotate for
 * vector pages, 0 for re-built raster pages). Returns the number of words written.
 */
export function drawInvisibleWords(page: PDFPage, font: PDFFont, words: OcrWord[], rot: Rot, toPdf: (x: number, y: number) => { x: number; y: number }, baseAngle: number): number {
  const canEncode = fontCanEncode(font);
  const ops: PDFOperator[] = [];
  let count = 0;
  let fontKey: ReturnType<PDFPage['node']['newFontDictionary']> | null = null;
  let lastZ = 100;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const text = encodableText(w.t, canEncode);
    if (!text) continue;
    const f = textFrame(w, rot);
    const w1 = font.widthOfTextAtSize(text, 1);
    const size = fitFontSize(w1, f.len, f.height);
    if (!size) continue;
    if (!fontKey) fontKey = page.node.newFontDictionary('OCR', font.ref);
    // A trailing space (outside the fitted width) separates words for copy and search.
    const next = words[i + 1];
    const shown = next && !w.e && encodableText(next.t, canEncode) ? `${text} ` : text;
    const z = fitHorizontalScale(w1, size, f.len);
    const p = toPdf(f.bx, f.by);
    const a = (((baseAngle + f.ccw) % 360) + 360) % 360;
    const rad = (a * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)) < 1e-9 ? 0 : Math.cos(rad);
    const sin = Math.abs(Math.sin(rad)) < 1e-9 ? 0 : Math.sin(rad);
    ops.push(setFontAndSize(fontKey, round(size)));
    if (Math.abs(z - lastZ) > 0.05) {
      ops.push(setCharacterSqueeze(round(z)));
      lastZ = z;
    }
    ops.push(setTextMatrix(cos, sin, -sin, cos, round(p.x), round(p.y)), showText(font.encodeText(shown)));
    count++;
  }
  if (!count) return 0;
  const gs = page.node.newExtGState('OCRGS', page.doc.context.obj({ Type: 'ExtGState', ca: 0, CA: 0 }));
  page.pushOperators(pushGraphicsState(), setGraphicsState(gs), beginText(), setTextRenderingMode(TextRenderingMode.Invisible), setFillingGrayscaleColor(0));
  for (let i = 0; i < ops.length; i += 4096) page.pushOperators(...ops.slice(i, i + 4096));
  page.pushOperators(endText(), popGraphicsState());
  return count;
}

const round = (v: number) => Math.round(v * 1000) / 1000;
