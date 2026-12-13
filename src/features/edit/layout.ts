/**
 * Pure text-block geometry: line wrapping, block size and alignment. No DOM: widths come from an
 * injected `measure` function, so the editor DOM and the PDF writer use exactly the same lines.
 */
import type { Rect } from '../../core/types';

export type Align = 'left' | 'center' | 'right';

const EPS = 1e-6;
const BREAKABLE = /^[ \t]+$/;
const trimEnd = (s: string) => s.replace(/[ \t]+$/, '');

/** Normalise text typed or pasted into a text box (line endings, tabs, NBSP, zero-width chars). */
export function normalizeText(s: string) {
  return s.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/ /g, ' ').replace(/[​﻿]/g, '');
}

/**
 * Greedy line wrapping like CSS `white-space: pre-wrap; overflow-wrap: break-word`:
 * hard breaks at '\n'; soft breaks after runs of spaces (the spaces hang at the end of the line and
 * are dropped); a word wider than the line moves to its own line and is then broken between
 * characters. `maxWidth` null = no wrapping. Trailing spaces are removed from every line so
 * alignment is identical everywhere.
 */
export function wrapText(text: string, maxWidth: number | null, measure: (s: string) => number): string[] {
  const out: string[] = [];
  const paras = normalizeText(text).split('\n');
  const wrap = maxWidth !== null && Number.isFinite(maxWidth) && maxWidth > 0;
  for (const para of paras) {
    if (!wrap) {
      out.push(trimEnd(para));
      continue;
    }
    const max = maxWidth! + EPS;
    const tokens = para.match(/[ \t]+|[^ \t]+/g) || [];
    let line = '';
    for (const tok of tokens) {
      if (BREAKABLE.test(tok)) {
        line += tok;
        continue;
      }
      if (measure(trimEnd(line + tok)) <= max) {
        line += tok;
        continue;
      }
      if (line.trim()) {
        out.push(trimEnd(line));
        line = '';
      }
      if (measure(line + tok) <= max) {
        line += tok;
        continue;
      }
      // The word alone is too wide: break it between characters (at least one per line).
      for (const ch of Array.from(tok)) {
        if (line.trim() && measure(line + ch) > max) {
          out.push(trimEnd(line));
          line = '';
        }
        line += ch;
      }
    }
    out.push(trimEnd(line));
  }
  return out;
}

export interface BlockMetrics {
  text: string;
  size: number;
  lineHeight: number;
  padding: number;
  borderWidth?: number;
  widthMode: 'auto' | 'fixed';
  /** Box width (padding and border included) in fixed mode. */
  boxWidth?: number;
}

export interface BlockLayout {
  lines: string[];
  /** Width of each line (points). */
  widths: number[];
  /** Block width and height, padding and border included. */
  lw: number;
  lh: number;
  /** Distance from the block edge to the text (padding + border). */
  inset: number;
  /** Height of one line. */
  lineH: number;
}

export const blockInset = (m: Pick<BlockMetrics, 'padding' | 'borderWidth'>) => Math.max(0, m.padding || 0) + Math.max(0, m.borderWidth || 0);

/** Smallest fixed width that still leaves room for one character. */
export const minBoxWidth = (m: Pick<BlockMetrics, 'padding' | 'borderWidth' | 'size'>) => 2 * blockInset(m) + Math.max(4, m.size * 0.8);

export function layoutBlock(m: BlockMetrics, measure: (s: string) => number): BlockLayout {
  const inset = blockInset(m);
  const fixed = m.widthMode === 'fixed' && !!m.boxWidth && m.boxWidth > 0;
  const boxW = fixed ? Math.max(minBoxWidth(m), m.boxWidth!) : 0;
  const lines = wrapText(m.text, fixed ? boxW - 2 * inset : null, measure);
  const widths = lines.map((l) => measure(l));
  const lineH = m.size * m.lineHeight;
  const lw = fixed ? boxW : Math.max(m.size * 0.5, ...widths) + 2 * inset;
  const lh = Math.max(1, lines.length) * lineH + 2 * inset;
  return { lines, widths, lw, lh, inset, lineH };
}

/** Horizontal start of a line of width `w` inside a block of width `lw`. */
export function alignX(align: Align | string | undefined, lw: number, inset: number, w: number) {
  if (align === 'center') return (lw - w) / 2;
  if (align === 'right') return lw - inset - w;
  return inset;
}

/** Underline geometry below the baseline (fractions of the font size). */
export const UNDERLINE = { offset: 0.1, thickness: 0.06 };
export const underlineThickness = (size: number) => Math.max(0.5, size * UNDERLINE.thickness);

/** Union of rects (null entries ignored). */
export function union(...rs: (Rect | null | undefined)[]): Rect {
  const list = rs.filter(Boolean) as Rect[];
  if (!list.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x1 = Math.min(...list.map((r) => r.x)), y1 = Math.min(...list.map((r) => r.y));
  const x2 = Math.max(...list.map((r) => r.x + r.w)), y2 = Math.max(...list.map((r) => r.y + r.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
