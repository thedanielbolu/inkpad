/**
 * Text measurement shared by the editor DOM and the PDF writer.
 *
 * Widths are sums of per-character advances with kerning and ligatures switched off, which is how
 * pdf-lib draws standard-font text (one Tj) and how our DOM draws it (`font-kerning: none;
 * font-variant-ligatures: none`). On screen the advances come from a canvas using the same CSS font
 * stack as the DOM (FONT_CSS), so wrapping in the editor and in the saved file are identical. Without
 * a canvas (tests) the PDF standard-font metrics (AFM) are used.
 */
import { StandardFontEmbedder } from 'pdf-lib';
import { FontNames } from '@pdf-lib/standard-fonts';
import { FONT_CSS, type FontFamily } from '../../core/export';

export interface FontSpec {
  family: FontFamily;
  bold?: boolean;
  italic?: boolean;
}

const STD: Record<FontFamily, [FontNames, FontNames, FontNames, FontNames]> = {
  helvetica: [FontNames.Helvetica, FontNames.HelveticaBold, FontNames.HelveticaOblique, FontNames.HelveticaBoldOblique],
  times: [FontNames.TimesRoman, FontNames.TimesRomanBold, FontNames.TimesRomanItalic, FontNames.TimesRomanBoldItalic],
  courier: [FontNames.Courier, FontNames.CourierBold, FontNames.CourierOblique, FontNames.CourierBoldOblique],
};

/** Advance used when no source knows a character (em fraction). */
const FALLBACK_ADVANCE = 0.55;

export const fontKey = (s: FontSpec) => `${s.family}|${s.bold ? 1 : 0}|${s.italic ? 1 : 0}`;

/** CSS `font` shorthand for a spec at a pixel size and line height. */
export function cssFont(s: FontSpec, px: number, lineHeight?: number) {
  return `${s.italic ? 'italic ' : ''}${s.bold ? '700' : '400'} ${px}px${lineHeight ? `/${lineHeight}` : ''} ${FONT_CSS[s.family]}`;
}

export function normalizeFamily(f: unknown): FontFamily {
  return f === 'times' || f === 'courier' ? f : 'helvetica';
}

// ------------------------------------------------------------------ AFM (PDF standard fonts)

const embedders = new Map<string, StandardFontEmbedder>();
const afmCache = new Map<string, Map<string, number | null>>();

function embedder(s: FontSpec) {
  const key = fontKey(s);
  let e = embedders.get(key);
  if (!e) embedders.set(key, (e = StandardFontEmbedder.for(STD[normalizeFamily(s.family)][(s.bold ? 1 : 0) + (s.italic ? 2 : 0)])));
  return e;
}

/** Advance of one character in the PDF standard font (em fraction), or null when WinAnsi cannot encode it. */
export function afmAdvance(s: FontSpec, ch: string): number | null {
  const key = fontKey(s);
  let m = afmCache.get(key);
  if (!m) afmCache.set(key, (m = new Map()));
  const hit = m.get(ch);
  if (hit !== undefined) return hit;
  let v: number | null;
  try {
    v = embedder(s).widthOfTextAtSize(ch, 1);
  } catch {
    v = null;
  }
  m.set(ch, v);
  return v;
}

/** True when the standard PDF font can encode every character of `text`. */
export function canEncode(s: FontSpec, text: string) {
  for (const ch of text) if (afmAdvance(s, ch) === null) return false;
  return true;
}

// ------------------------------------------------------------------ canvas (what the DOM shows)

let ctx2d: CanvasRenderingContext2D | null | undefined;
let ctxFont = '';
const domCache = new Map<string, Map<string, number | null>>();

function canvas2d(): CanvasRenderingContext2D | null {
  if (ctx2d !== undefined) return ctx2d;
  ctx2d = null;
  try {
    if (typeof document === 'undefined' || /jsdom/i.test(navigator.userAgent)) return ctx2d;
    const x = document.createElement('canvas').getContext('2d');
    if (x) {
      if ('fontKerning' in x) (x as any).fontKerning = 'none';
      ctx2d = x;
    }
  } catch {
    ctx2d = null;
  }
  return ctx2d;
}

/** Advance of one character as the browser draws it with FONT_CSS (em fraction), or null without a canvas. */
export function domAdvance(s: FontSpec, ch: string): number | null {
  const key = fontKey(s);
  let m = domCache.get(key);
  if (!m) domCache.set(key, (m = new Map()));
  const hit = m.get(ch);
  if (hit !== undefined) return hit;
  const x = canvas2d();
  let v: number | null = null;
  if (x) {
    const font = cssFont(s, 100);
    if (ctxFont !== font) {
      x.font = font;
      ctxFont = font;
    }
    v = x.measureText(ch).width / 100;
  }
  m.set(ch, v);
  return v;
}

/** Layout advance of a character (em fraction): the browser's when available, else the AFM one. */
export function advance(s: FontSpec, ch: string): number {
  return domAdvance(s, ch) ?? afmAdvance(s, ch) ?? FALLBACK_ADVANCE;
}

/** Width of `text` in points at `size`. */
export function measureText(text: string, s: FontSpec, size: number): number {
  let w = 0;
  for (const ch of text) w += advance(s, ch);
  return w * size;
}

/** A width function bound to a font and size. */
export function measurer(s: FontSpec, size: number) {
  return (text: string) => measureText(text, s, size);
}

/** Drop caches (fonts loaded late, tests). */
export function resetMeasureCaches() {
  domCache.clear();
  ctx2d = undefined;
  ctxFont = '';
}
