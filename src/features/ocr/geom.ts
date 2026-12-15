/**
 * OCR data model and pure geometry (no DOM, no pdf.js), shared by recognition, the text layer,
 * the text provider and export.
 *
 * Model: `page.data.ocr = {lang, words:[{t,x,y,w,h,c,b?,e?}], at, rot?}`.
 *  - `x,y,w,h`: the word's box in page display coordinates (scale 1, points, y down).
 *  - `c`: Tesseract confidence 0..100. `b`: distance in points from the top of the word box to the
 *    baseline, measured across the text. `e`: 1 when the word ends a line.
 *  - `rot`: the user rotation of the page when it was recognised. Pages are recognised the way the
 *    user sees them (so sideways scans the user turned upright read correctly); the text then runs
 *    at `-rot` degrees in display space. Rotating the page later does not change the data.
 */
import type { Obj, Page, Rect, Rot, TextItem } from '../../core/types';

export const OCR_KEY = 'ocr';

export interface OcrWord {
  t: string;
  x: number;
  y: number;
  w: number;
  h: number;
  c: number;
  b?: number;
  e?: 1;
}

export interface OcrData {
  lang: string;
  words: OcrWord[];
  at: number;
  rot?: Rot;
}

/** Languages offered in the dialog (Tesseract codes). */
export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'eng', label: 'English' },
  { code: 'spa', label: 'Spanish' },
  { code: 'fra', label: 'French' },
  { code: 'deu', label: 'German' },
  { code: 'ita', label: 'Italian' },
  { code: 'por', label: 'Portuguese' },
  { code: 'nld', label: 'Dutch' },
  { code: 'pol', label: 'Polish' },
  { code: 'rus', label: 'Russian' },
  { code: 'tur', label: 'Turkish' },
  { code: 'chi_sim', label: 'Chinese (simplified)' },
  { code: 'jpn', label: 'Japanese' },
  { code: 'ara', label: 'Arabic' },
];

export const languageLabel = (code: string) => LANGUAGES.find((l) => l.code === code)?.label ?? code;

/** OCR data of a page, or null. */
export function ocrOf(page: Page | undefined | null): OcrData | null {
  const d = page?.data?.[OCR_KEY];
  return d && Array.isArray(d.words) ? (d as OcrData) : null;
}

export const normRot = (r: number): Rot => ((((Math.round(r / 90) * 90) % 360) + 360) % 360) as Rot;

// ------------------------------------------------------------------ rendering scale

/**
 * Pixels per point for recognising a w x h point page: about `dpi`, capped so the canvas stays
 * under `maxPixels` and each side under `maxSide` pixels.
 */
export function ocrScale(w: number, h: number, dpi = 300, maxPixels = 30_000_000, maxSide = 16_000): number {
  let s = dpi / 72;
  if (w > 0 && h > 0) {
    s = Math.min(s, Math.sqrt(maxPixels / (w * h)));
    s = Math.min(s, maxSide / Math.max(w, h));
  }
  return Math.max(0.05, s);
}

// ------------------------------------------------------------------ view <-> display

/**
 * The "view" is the page as the user sees it: display space rotated clockwise by `rot`.
 * Size of the view for a w x h display page.
 */
export function viewSize(w: number, h: number, rot: Rot): { w: number; h: number } {
  return rot === 90 || rot === 270 ? { w: h, h: w } : { w, h };
}

/** View point -> display point (page w x h in display space). */
export function viewToDisplay(u: number, v: number, rot: Rot, w: number, h: number): [number, number] {
  switch (rot) {
    case 90:
      return [v, h - u];
    case 180:
      return [w - u, h - v];
    case 270:
      return [w - v, u];
    default:
      return [u, v];
  }
}

/** Display point -> view point. */
export function displayToView(x: number, y: number, rot: Rot, w: number, h: number): [number, number] {
  switch (rot) {
    case 90:
      return [h - y, x];
    case 180:
      return [w - x, h - y];
    case 270:
      return [y, w - x];
    default:
      return [x, y];
  }
}

/** View rect -> display rect (axis aligned; rotations are multiples of 90°). */
export function viewRectToDisplay(r: Rect, rot: Rot, w: number, h: number): Rect {
  const [ax, ay] = viewToDisplay(r.x, r.y, rot, w, h);
  const [bx, by] = viewToDisplay(r.x + r.w, r.y + r.h, rot, w, h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

// ------------------------------------------------------------------ Tesseract output -> words

interface TBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface TWord {
  text: string;
  confidence: number;
  bbox: TBox;
}
export interface TLine {
  words?: TWord[];
  bbox: TBox;
  baseline?: TBox & { has_baseline?: boolean };
}
export interface TBlock {
  paragraphs?: { lines?: TLine[] }[];
}

/** Stored precision: 0.1 pt (a 300 dpi pixel is 0.24 pt); keeps undo snapshots small. */
const r1 = (v: number) => Math.round(v * 10) / 10;

/** True for Tesseract noise: very low confidence and no run of two letters or digits. */
function isNoise(text: string, conf: number) {
  return conf < 10 && !/[\p{L}\p{N}]{2,}/u.test(text);
}

/**
 * Convert Tesseract blocks (pixel boxes of an image `pxPerPt` pixels per point, showing the page
 * rotated by `rot`) into words in display coordinates of a w x h page.
 */
export function wordsFromBlocks(blocks: TBlock[] | null | undefined, pxPerPt: number, rot: Rot, w: number, h: number): OcrWord[] {
  const out: OcrWord[] = [];
  for (const block of blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const words = (line.words || []).filter((wd) => wd?.bbox && typeof wd.text === 'string' && wd.text.trim() && !isNoise(wd.text.trim(), wd.confidence ?? 0));
        if (!words.length) continue;
        const lt = line.bbox?.y0 ?? Math.min(...words.map((wd) => wd.bbox.y0));
        const lb = line.bbox?.y1 ?? Math.max(...words.map((wd) => wd.bbox.y1));
        const maxWordH = Math.max(...words.map((wd) => wd.bbox.y1 - wd.bbox.y0), 1);
        // Straight lines: every word gets the line's height (even, readable highlights). Skewed
        // lines are much taller than their words: keep each word's own box.
        const useLine = lb - lt <= 1.3 * maxWordH;
        const bl = line.baseline;
        const hasBase = !!bl && bl.has_baseline !== false && Number.isFinite(bl.y0) && Number.isFinite(bl.y1);
        words.forEach((wd, i) => {
          const top = useLine ? Math.min(lt, wd.bbox.y0) : wd.bbox.y0;
          const bottom = useLine ? Math.max(lb, wd.bbox.y1) : wd.bbox.y1;
          if (wd.bbox.x1 <= wd.bbox.x0 || bottom <= top) return;
          const view: Rect = { x: wd.bbox.x0 / pxPerPt, y: top / pxPerPt, w: (wd.bbox.x1 - wd.bbox.x0) / pxPerPt, h: (bottom - top) / pxPerPt };
          const d = viewRectToDisplay(view, rot, w, h);
          const word: OcrWord = { t: wd.text.trim(), x: r1(d.x), y: r1(d.y), w: r1(d.w), h: r1(d.h), c: Math.round(Math.max(0, Math.min(100, wd.confidence ?? 0))) };
          if (hasBase) {
            const cx = (wd.bbox.x0 + wd.bbox.x1) / 2;
            const yb = bl!.x1 !== bl!.x0 ? bl!.y0 + ((bl!.y1 - bl!.y0) * (cx - bl!.x0)) / (bl!.x1 - bl!.x0) : bl!.y0;
            if (yb > top && yb <= bottom) word.b = r1((yb - top) / pxPerPt);
          }
          if (i === words.length - 1) word.e = 1;
          out.push(word);
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ text frame

export interface TextFrame {
  /** Extent along the text direction and across it (points). */
  len: number;
  height: number;
  /** Distance from the top of the text to its baseline. */
  base: number;
  /** Baseline origin (start of the word) in display coordinates. */
  bx: number;
  by: number;
  /** Top-left corner of the word in its own (rotated) frame, display coordinates. */
  tlx: number;
  tly: number;
  /** Text direction in display space (radians, y down; 0 = left to right). */
  angle: number;
  /** Counter-clockwise rotation of the text as seen on the page, in degrees (0, 90, 180, 270). */
  ccw: number;
}

const DIR: Record<Rot, { cos: number; sin: number; angle: number }> = {
  0: { cos: 1, sin: 0, angle: 0 },
  90: { cos: 0, sin: -1, angle: -Math.PI / 2 },
  180: { cos: -1, sin: 0, angle: Math.PI },
  270: { cos: 0, sin: 1, angle: Math.PI / 2 },
};

/** Default baseline position as a fraction of the word height. */
export const DEFAULT_BASE = 0.78;

/** Geometry of a stored word recognised on a page shown rotated by `rot`. */
export function textFrame(word: Pick<OcrWord, 'x' | 'y' | 'w' | 'h' | 'b'>, rot: Rot, base?: number): TextFrame {
  const side = rot === 90 || rot === 270;
  const len = side ? word.h : word.w;
  const height = side ? word.w : word.h;
  const b = base ?? (word.b !== undefined && word.b > 0 && word.b <= height ? word.b : DEFAULT_BASE * height);
  const { x, y, w, h } = word;
  let bx: number, by: number;
  switch (rot) {
    case 90: // runs up, starts at the bottom, top of the letters on the left
      bx = x + b;
      by = y + h;
      break;
    case 180: // runs left, starts at the right, upside down
      bx = x + w;
      by = y + h - b;
      break;
    case 270: // runs down, starts at the top, top of the letters on the right
      bx = x + w - b;
      by = y;
      break;
    default:
      bx = x;
      by = y + b;
  }
  const d = DIR[rot];
  // "Up" (towards the top of the letters) is (sin, -cos) in display space.
  return { len, height, base: b, bx, by, tlx: bx + b * d.sin, tly: by - b * d.cos, angle: d.angle, ccw: rot };
}

/**
 * A stored word as a core TextItem. Rotated items follow the convention of the core pdf.js items
 * (x,y = baseline origin moved by 0.8·h along (-sin, -cos)), so search highlights land on the box.
 */
export function wordToTextItem(word: OcrWord, rot: Rot): TextItem {
  const f = textFrame(word, rot, 0.8 * (rot === 90 || rot === 270 ? word.w : word.h));
  const d = DIR[rot];
  const asc = 0.8 * f.height;
  return {
    str: word.t,
    x: rot === 0 ? word.x : f.bx - asc * d.sin,
    y: rot === 0 ? word.y : f.by - asc * d.cos,
    w: f.len,
    h: f.height,
    fontSize: f.height,
    fontFamily: 'sans-serif',
    angle: f.angle,
    origin: 'ocr',
    eol: !!word.e,
  };
}

// ------------------------------------------------------------------ export helpers

/**
 * Font size so that text `widthAt1` wide at size 1 fills `len`, capped by the box height.
 * 0 when nothing sensible fits.
 */
export function fitFontSize(widthAt1: number, len: number, height: number): number {
  if (!(widthAt1 > 0) || !(len > 0) || !(height > 0)) return 0;
  const s = Math.min(len / widthAt1, height);
  return s >= 0.5 ? s : 0;
}

/** Horizontal scaling (percent) that stretches text of `widthAt1` at `size` to `len`. */
export function fitHorizontalScale(widthAt1: number, size: number, len: number): number {
  if (!(widthAt1 > 0) || !(size > 0)) return 100;
  const z = (len / (widthAt1 * size)) * 100;
  return Math.max(10, Math.min(1000, z));
}

/** Keep the characters `canEncode` accepts (drops control characters). */
export function encodableText(text: string, canEncode: (ch: string) => boolean): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
    if (canEncode(ch)) out += ch;
  }
  return out.trim();
}

// ------------------------------------------------------------------ redactions

/** Areas of applied redactions on a page. */
export function redactionRects(page: Page): Rect[] {
  const out: Rect[] = [];
  for (const o of page.objs as Obj[]) {
    if (o.type !== 'redact' || o.state !== 'applied') continue;
    const rects: Rect[] = Array.isArray(o.rects) && o.rects.length ? o.rects : [{ x: o.x, y: o.y, w: o.w, h: o.h }];
    for (const r of rects) if (r && r.w > 0 && r.h > 0) out.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  }
  return out;
}

/** True when the word box overlaps any of the rects (more than a hairline). */
export function underRects(word: Rect, rects: Rect[]): boolean {
  for (const r of rects) {
    const ix = Math.min(word.x + word.w, r.x + r.w) - Math.max(word.x, r.x);
    const iy = Math.min(word.y + word.h, r.y + r.h) - Math.max(word.y, r.y);
    if (ix > 0.25 && iy > 0.25) return true;
  }
  return false;
}

/** The page's OCR words that are not under applied redactions. */
export function visibleWords(page: Page): OcrWord[] {
  const data = ocrOf(page);
  if (!data?.words.length) return [];
  const rects = redactionRects(page);
  return rects.length ? data.words.filter((w) => !underRects(w, rects)) : data.words;
}

/** True when pdf.js found real text on the page (more than a stray label or page number). */
export function hasPageText(items: TextItem[], minChars = 16): boolean {
  let n = 0;
  for (const it of items) {
    if (it.origin && it.origin !== 'pdf') continue;
    n += it.str.replace(/\s+/g, '').length;
    if (n >= minChars) return true;
  }
  return false;
}
