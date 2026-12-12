/**
 * Text metrics for fill text, from the AFM files of the PDF standard fonts (the fonts pdf-lib writes).
 * Measuring with the same metrics the saved PDF uses keeps the object box identical in the editor
 * and in the file, without depending on DOM layout (and it works in tests).
 */
import { Encodings, Font, FontNames } from '@pdf-lib/standard-fonts';
import type { FontFamily } from '../../core/export';

const NAMES: Record<FontFamily, FontNames> = {
  helvetica: FontNames.Helvetica,
  times: FontNames.TimesRoman,
  courier: FontNames.Courier,
};

/** Width (1/1000 em) used for characters the standard fonts cannot encode (they are drawn as images). */
const FALLBACK: Record<FontFamily, number> = { helvetica: 556, times: 500, courier: 600 };

const fonts = new Map<FontFamily, Font>();
const widths = new Map<string, number>();

export const FAMILIES: FontFamily[] = ['helvetica', 'times', 'courier'];

export function safeFamily(f: unknown): FontFamily {
  return f === 'times' || f === 'courier' ? f : 'helvetica';
}

function charWidth(family: FontFamily, cp: number): number {
  const key = `${family}:${cp}`;
  const hit = widths.get(key);
  if (hit !== undefined) return hit;
  let font = fonts.get(family);
  if (!font) fonts.set(family, (font = Font.load(NAMES[family])));
  let w: number = FALLBACK[family];
  try {
    if (Encodings.WinAnsi.canEncodeUnicodeCodePoint(cp)) {
      const g = Encodings.WinAnsi.encodeUnicodeCodePoint(cp);
      const gw = font.getWidthOfGlyph(g.name);
      if (typeof gw === 'number') w = gw;
    }
  } catch {
    /* keep fallback */
  }
  widths.set(key, w);
  return w;
}

/** Advance width of one line of text in points (no kerning, as pdf-lib draws it). */
export function lineWidth(text: string, size: number, family: FontFamily = 'helvetica'): number {
  let w = 0;
  for (const ch of text) w += charWidth(family, ch.codePointAt(0)!);
  return (w * size) / 1000;
}

export interface TextBoxMetrics {
  /** Unrotated content size including padding. */
  w: number;
  h: number;
  lines: string[];
}

/** Size of a fill-text box: widest line + padding by line count × line height + padding. */
export function measureTextBox(text: string, size: number, family: FontFamily, lineHeight: number, padding: number): TextBoxMetrics {
  const lines = String(text ?? '').split('\n');
  let max = 0;
  for (const l of lines) max = Math.max(max, lineWidth(l, size, family));
  // An empty line still shows a caret; keep a minimum width so the box can be grabbed.
  const w = Math.max(max, size * 0.5) + padding * 2;
  const h = lines.length * size * lineHeight + padding * 2;
  return { w: round3(w), h: round3(h), lines };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
