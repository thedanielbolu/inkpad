/**
 * Comments feature: pure geometry shared by the DOM renderer and the PDF writer, so that what the
 * editor shows is exactly what gets saved.
 *
 *  - Note icons are a list of path parts in a 20×20 box (y down), drawn as SVG in the editor and
 *    converted to PDF path operators for the annotation appearance.
 *  - Stamps use one layout (border, text size, baseline, horizontal scale) computed from standard
 *    font metrics (pdf-lib), used by both the SVG (`textLength`) and the PDF (`Tz`).
 */
import { StandardFontEmbedder } from 'pdf-lib';
import { FontNames } from '@pdf-lib/standard-fonts';
import type { Rect } from '../../core/types';
import type { NoteIcon } from './model';

// ------------------------------------------------------------------ paths

/** Ellipse inscribed in a rect, absolute M/C/Z commands only. */
export function ellipseD(x: number, y: number, w: number, h: number): string {
  const k = 0.5522847498;
  const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry, ox = rx * k, oy = ry * k;
  return `M ${cx - rx} ${cy} C ${cx - rx} ${cy - oy} ${cx - ox} ${cy - ry} ${cx} ${cy - ry} C ${cx + ox} ${cy - ry} ${cx + rx} ${cy - oy} ${cx + rx} ${cy} C ${cx + rx} ${cy + oy} ${cx + ox} ${cy + ry} ${cx} ${cy + ry} C ${cx - ox} ${cy + ry} ${cx - rx} ${cy + oy} ${cx - rx} ${cy} Z`;
}

/** Rounded rectangle, absolute M/L/C/Z commands only (y down or up, it is symmetric). */
export function roundRectD(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const k = rr * (1 - 0.5522847498);
  const R = x + w, B = y + h;
  if (rr === 0) return `M ${x} ${y} L ${R} ${y} L ${R} ${B} L ${x} ${B} Z`;
  return [
    `M ${x + rr} ${y}`,
    `L ${R - rr} ${y}`,
    `C ${R - k} ${y} ${R} ${y + k} ${R} ${y + rr}`,
    `L ${R} ${B - rr}`,
    `C ${R} ${B - k} ${R - k} ${B} ${R - rr} ${B}`,
    `L ${x + rr} ${B}`,
    `C ${x + k} ${B} ${x} ${B - k} ${x} ${B - rr}`,
    `L ${x} ${y + rr}`,
    `C ${x} ${y + k} ${x + k} ${y} ${x + rr} ${y}`,
    'Z',
  ].join(' ');
}

type PathCmd = { op: 'M' | 'L' | 'C' | 'Z'; pts: [number, number][] };

/** Parse a path made of absolute M, L, C and Z commands. */
export function parsePath(d: string): PathCmd[] {
  const tokens = d.match(/[MLCZmlcz]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) || [];
  const out: PathCmd[] = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i++].toUpperCase();
    if (t === 'Z') {
      out.push({ op: 'Z', pts: [] });
      continue;
    }
    if (t !== 'M' && t !== 'L' && t !== 'C') throw new Error(`Unsupported path command ${t}`);
    const n = t === 'C' ? 3 : 1;
    // Implicit repeats ("L 1 2 3 4") are allowed; pairs after an M are line-tos.
    let first = true;
    do {
      const pts: [number, number][] = [];
      for (let k = 0; k < n; k++) pts.push([parseFloat(tokens[i++]), parseFloat(tokens[i++])]);
      if (pts.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) throw new Error('Bad path data');
      out.push({ op: t === 'M' && !first ? 'L' : (t as PathCmd['op']), pts });
      first = false;
    } while (i < tokens.length && /^-?[\d.]/.test(tokens[i]));
  }
  return out;
}

const num = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};

/** Map every point of a path through `fn`. */
export function mapPath(d: string, fn: (x: number, y: number) => [number, number]): string {
  return parsePath(d)
    .map((c) => (c.op === 'Z' ? 'Z' : `${c.op} ${c.pts.map((p) => fn(p[0], p[1]).map(num).join(' ')).join(' ')}`))
    .join(' ');
}

/** PDF path construction operators for a path given in a y-down box of height `boxH` (flipped to y-up). */
export function pathToPdfOps(d: string, boxH: number): string {
  const f = (p: [number, number]) => `${num(p[0])} ${num(boxH - p[1])}`;
  return parsePath(d)
    .map((c) => (c.op === 'M' ? `${f(c.pts[0])} m` : c.op === 'L' ? `${f(c.pts[0])} l` : c.op === 'C' ? `${c.pts.map(f).join(' ')} c` : 'h'))
    .join('\n');
}

// ------------------------------------------------------------------ note icons

export type IconPaint = 'bg' | 'edge' | 'ink' | 'paper' | 'none';
export interface IconPart {
  d: string;
  fill?: IconPaint;
  stroke?: IconPaint;
  /** Stroke width in icon units (20×20 box). */
  width?: number;
}

const bubble = 'M 4 2.5 L 16 2.5 C 17.1 2.5 18 3.4 18 4.5 L 18 12 C 18 13.1 17.1 14 16 14 L 9.5 14 L 5.5 17.8 L 5.5 14 L 4 14 C 2.9 14 2 13.1 2 12 L 2 4.5 C 2 3.4 2.9 2.5 4 2.5 Z';
const tile = roundRectD(2, 2, 16, 16, 3.2);

/** Vector parts of each sticky-note icon in a 20×20 box (y down). */
export const NOTE_ICON_PARTS: Record<NoteIcon, IconPart[]> = {
  Comment: [
    { d: bubble, fill: 'bg', stroke: 'edge', width: 1 },
    { d: 'M 5.5 6.5 L 14.5 6.5', stroke: 'ink', width: 1.4 },
    { d: 'M 5.5 9.8 L 12 9.8', stroke: 'ink', width: 1.4 },
  ],
  Note: [
    { d: 'M 4 2 L 12.8 2 L 16.5 5.7 L 16.5 18 L 4 18 Z', fill: 'bg', stroke: 'edge', width: 1 },
    { d: 'M 12.8 2 L 12.8 5.7 L 16.5 5.7', fill: 'none', stroke: 'edge', width: 1 },
    { d: 'M 6.5 8.5 L 14 8.5', stroke: 'ink', width: 1.3 },
    { d: 'M 6.5 11.5 L 14 11.5', stroke: 'ink', width: 1.3 },
    { d: 'M 6.5 14.5 L 11.5 14.5', stroke: 'ink', width: 1.3 },
  ],
  Key: [
    { d: tile, fill: 'bg', stroke: 'edge', width: 1 },
    { d: ellipseD(4.6, 4.6, 6, 6), fill: 'none', stroke: 'ink', width: 1.5 },
    { d: 'M 9.7 9.7 L 15.2 15.2', stroke: 'ink', width: 1.6 },
    { d: 'M 12.4 12.4 L 10.9 13.9', stroke: 'ink', width: 1.5 },
    { d: 'M 14.4 14.4 L 12.9 15.9', stroke: 'ink', width: 1.5 },
  ],
  Help: [
    { d: ellipseD(2, 2, 16, 16), fill: 'bg', stroke: 'edge', width: 1 },
    { d: 'M 7.6 7.6 C 7.6 6 8.7 5.1 10 5.1 C 11.4 5.1 12.4 6 12.4 7.3 C 12.4 9.2 10 9.4 10 11.5', fill: 'none', stroke: 'ink', width: 1.7 },
    { d: ellipseD(9, 13.4, 2, 2), fill: 'ink' },
  ],
  Insert: [
    { d: tile, fill: 'bg', stroke: 'edge', width: 1 },
    { d: 'M 5.5 14 L 10 6 L 14.5 14', fill: 'none', stroke: 'ink', width: 1.8 },
  ],
  Paragraph: [
    { d: tile, fill: 'bg', stroke: 'edge', width: 1 },
    { d: 'M 10 5 L 8.7 5 C 6.9 5 5.5 6.3 5.5 8 C 5.5 9.7 6.9 11 8.7 11 L 10 11 Z', fill: 'ink' },
    { d: 'M 10 5 L 10 15.5', stroke: 'ink', width: 1.4 },
    { d: 'M 12.8 5 L 12.8 15.5', stroke: 'ink', width: 1.4 },
    { d: 'M 9 5 L 14.5 5', stroke: 'ink', width: 1.4 },
  ],
};

export function iconParts(icon: string | undefined): IconPart[] {
  return NOTE_ICON_PARTS[(icon as NoteIcon) in NOTE_ICON_PARTS ? (icon as NoteIcon) : 'Comment'];
}

// ------------------------------------------------------------------ stamp layout

const HB = (() => {
  try {
    return StandardFontEmbedder.for(FontNames.HelveticaBold);
  } catch {
    return null;
  }
})();
const CAP = 0.718; // Helvetica-Bold cap height / em

/** Width of `text` in Helvetica-Bold at `size` (unencodable characters count as 0.6 em). */
export function boldTextWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) {
    try {
      w += HB ? HB.widthOfTextAtSize(ch, size) : 0.6 * size;
    } catch {
      w += 0.6 * size;
    }
  }
  return w;
}

/** True when every character can be written with a standard (WinAnsi) font. */
export function winAnsiEncodable(text: string): boolean {
  if (!HB) return /^[\x20-\x7e]*$/.test(text);
  try {
    HB.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface StampLine {
  text: string;
  size: number;
  /** Baseline, from the top of the box (y down). */
  baseline: number;
  /** Left edge of the (scaled) text, from the box's left edge. */
  x: number;
  /** Rendered width of the text after horizontal scaling. */
  width: number;
  /** Horizontal glyph scale (1 = normal). */
  scaleX: number;
}

export interface StampLayout {
  strokeWidth: number;
  /** Border rectangle (centre of the stroke), box-local, y down. */
  border: Rect;
  radius: number;
  lines: StampLine[];
}

/** Horizontal compression that gives stamps their condensed look. */
export const STAMP_CONDENSE = 0.86;

const metrics = (h: number, twoLines: boolean) => {
  const strokeWidth = Math.max(0.75, h * 0.06);
  const inset = strokeWidth / 2 + h * 0.04;
  const padX = inset + h * (twoLines ? 0.2 : 0.24);
  const mainSize = h * (twoLines ? 0.4 : 0.52);
  const subSize = h * 0.15;
  return { strokeWidth, inset, padX, mainSize, subSize };
};

/** Layout of a text stamp in a w×h box. */
export function stampLayout(label: string, sub: string | undefined, w: number, h: number): StampLayout {
  const two = !!sub;
  const m = metrics(h, two);
  const avail = Math.max(1, w - 2 * m.padX);
  const lines: StampLine[] = [];
  const mainNatural = Math.max(0.01, boldTextWidth(label, m.mainSize));
  const mainScale = Math.max(0.3, Math.min(1.25, avail / mainNatural));
  const mainBase = two ? h * 0.53 : h / 2 + (CAP * m.mainSize) / 2;
  lines.push({ text: label, size: m.mainSize, baseline: mainBase, scaleX: mainScale, width: mainNatural * mainScale, x: (w - mainNatural * mainScale) / 2 });
  if (two) {
    const subNatural = Math.max(0.01, boldTextWidth(sub!, m.subSize));
    const subScale = Math.min(1, avail / subNatural);
    lines.push({ text: sub!, size: m.subSize, baseline: h * 0.8, scaleX: subScale, width: subNatural * subScale, x: (w - subNatural * subScale) / 2 });
  }
  return {
    strokeWidth: m.strokeWidth,
    border: { x: m.inset, y: m.inset, w: Math.max(0, w - 2 * m.inset), h: Math.max(0, h - 2 * m.inset) },
    radius: h * 0.16,
    lines,
  };
}

/** Natural size of a new text stamp (points). */
export function stampDefaultSize(label: string, sub?: string): { w: number; h: number } {
  const h = sub ? 46 : 34;
  const m = metrics(h, !!sub);
  let w = boldTextWidth(label, m.mainSize) * STAMP_CONDENSE + 2 * m.padX;
  if (sub) w = Math.max(w, boldTextWidth(sub, m.subSize) + 2 * m.padX);
  return { w: Math.max(w, h * 1.6), h };
}

/** Size of an image stamp from its pixel size, fitted into maxW × maxH points. */
export function imageStampSize(iw: number, ih: number, maxW = 160, maxH = 110): { w: number; h: number } {
  if (!(iw > 0) || !(ih > 0)) return { w: maxW, h: maxH };
  // Roughly 96 dpi (0.75 pt per pixel), shrunk to fit, but never smaller than 40 pt on the long side.
  const k = Math.min(0.75, maxW / iw, maxH / ih);
  let w = iw * k, h = ih * k;
  if (Math.max(w, h) < 40) {
    const s = 40 / Math.max(w, h);
    w *= s;
    h *= s;
  }
  return { w, h };
}

// ------------------------------------------------------------------ placement & transforms

/** Keep a w×h box inside a page (or as close as possible). */
export function clampBox(x: number, y: number, w: number, h: number, pw: number, ph: number): { x: number; y: number } {
  return { x: Math.max(0, Math.min(x, pw - w)), y: Math.max(0, Math.min(y, ph - h)) };
}

/**
 * Affine matrix [a b c d e f] mapping a box's local, y-up appearance space (origin at its bottom-left
 * as displayed, units = points) to PDF user space, using the page's display→PDF transform. Works for
 * any source page rotation and crop offset. The linear part (a..d) is the appearance /Matrix;
 * (e,f) is where the box's bottom-left lands in user space.
 */
export function boxMatrix(toPdf: (x: number, y: number) => { x: number; y: number }, x: number, y: number, w: number, h: number): [number, number, number, number, number, number] {
  const p0 = toPdf(x, y + h);
  const pu = toPdf(x + 1, y + h);
  const pv = toPdf(x, y + h - 1);
  const r = (v: number) => {
    const k = Math.round(v * 1e6) / 1e6;
    return Object.is(k, -0) ? 0 : k;
  };
  void w;
  return [r(pu.x - p0.x), r(pu.y - p0.y), r(pv.x - p0.x), r(pv.y - p0.y), p0.x, p0.y];
}

/** Where to put a note's pop-up window (display coordinates), next to the note and inside the page. */
export function popupBox(o: Rect, pw: number, ph: number, w = 220, h = 140): Rect {
  let x = o.x + o.w + 6;
  if (x + w > pw) x = Math.max(0, o.x - w - 6);
  const y = Math.max(0, Math.min(o.y, ph - h));
  return { x, y, w: Math.min(w, pw), h: Math.min(h, ph) };
}
