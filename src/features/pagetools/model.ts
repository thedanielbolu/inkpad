/**
 * Settings models and the shared layout of page decorations. The same draw items feed the live
 * page layers, the dialog previews and the PDF export, so what is saved matches what is shown.
 */
import { StandardFontEmbedder, StandardFonts } from 'pdf-lib';
import { FONT_CSS, type FontFamily } from '../../core/export';
import type { Page, Rect } from '../../core/types';
import { pageRangeParts } from '../../core/util';
import { GRID, type Frame, type GridPos, clampCrop, diagonalAngle, makeFrame, placeOnGrid, rotatedExtent } from './geometry';
import { type PageSel, type TokenValues, formatBates, numberAt, selectPages, substituteTokens } from './tokens';

export const KEY_WATERMARK = 'pagetools.watermark';
export const KEY_HEADERFOOTER = 'pagetools.headerfooter';
export const KEY_BATES = 'pagetools.bates';

/** CSS line height used for decoration text (DOM and PDF). */
export const LH = 1.2;

export const FAMILIES: { value: FontFamily; label: string }[] = [
  { value: 'helvetica', label: 'Helvetica' },
  { value: 'times', label: 'Times' },
  { value: 'courier', label: 'Courier' },
];

// ---------------------------------------------------------------- draw items

export interface TextDraw {
  kind: 'text';
  text: string;
  family: FontFamily;
  bold: boolean;
  size: number;
  color: string;
  opacity: number;
  /** Centre of the unrotated text box, viewed frame. */
  cx: number;
  cy: number;
  /** Box size: width from the PDF font metrics, height = size × LH. */
  w: number;
  h: number;
  /** Counter-clockwise degrees as seen on screen. */
  angle: number;
  align: 'left' | 'center' | 'right';
}

export interface ImageDraw {
  kind: 'image';
  asset: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number;
  opacity: number;
}

export type DrawItem = TextDraw | ImageDraw;

// ---------------------------------------------------------------- text metrics

const STD: Record<FontFamily, [StandardFonts, StandardFonts]> = {
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold],
};
const embedders = new Map<string, StandardFontEmbedder>();
let measureCtx: CanvasRenderingContext2D | null | undefined;

export const fontCss = (family: FontFamily) => FONT_CSS[family] || FONT_CSS.helvetica;

/**
 * Width of one line of text in points. Uses the PDF standard font metrics so previews and the
 * saved file agree; text the standard fonts cannot encode is measured with a canvas (it is saved
 * as an image of the text).
 */
export function measureText(text: string, family: FontFamily, bold: boolean, size: number): { w: number; encodable: boolean } {
  const name = STD[family]?.[bold ? 1 : 0] ?? StandardFonts.Helvetica;
  let e = embedders.get(name);
  if (!e) embedders.set(name, (e = StandardFontEmbedder.for(name as any)));
  try {
    return { w: e.widthOfTextAtSize(text, size), encodable: true };
  } catch {
    if (measureCtx === undefined) {
      try {
        measureCtx = document.createElement('canvas').getContext('2d');
      } catch {
        measureCtx = null;
      }
    }
    if (measureCtx) {
      measureCtx.font = `${bold ? '700 ' : ''}${size}px ${fontCss(family)}`;
      return { w: measureCtx.measureText(text).width, encodable: false };
    }
    return { w: text.length * size * 0.6, encodable: false };
  }
}

// ---------------------------------------------------------------- settings

export interface WatermarkSettings {
  kind: 'text' | 'image';
  text: string;
  family: FontFamily;
  size: number;
  bold: boolean;
  color: string;
  /** Asset id of the image. */
  asset?: string;
  /** Image width as a percentage of the page width. */
  scale: number;
  /** 0..1 */
  opacity: number;
  /** -90..90, counter-clockwise. Ignored when `diagonal`. */
  rotation: number;
  /** Follow each page's diagonal (bottom left to top right). */
  diagonal: boolean;
  pos: GridPos;
  /** Offsets in points, inwards from the chosen edge. */
  dx: number;
  dy: number;
  pages: PageSel;
}

export type SlotId = 'hl' | 'hc' | 'hr' | 'fl' | 'fc' | 'fr';
export const SLOTS: SlotId[] = ['hl', 'hc', 'hr', 'fl', 'fc', 'fr'];
export const SLOT_LABEL: Record<SlotId, string> = {
  hl: 'Header left', hc: 'Header center', hr: 'Header right',
  fl: 'Footer left', fc: 'Footer center', fr: 'Footer right',
};

export interface TextStyle {
  family: FontFamily;
  size: number;
  color: string;
  bold: boolean;
}

export interface HeaderFooterSettings extends TextStyle {
  slots: Record<SlotId, string>;
  /** Points. */
  margins: { top: number; bottom: number; left: number; right: number };
  /** Number shown on the first selected page. */
  start: number;
  pages: PageSel;
}

export interface BatesSettings extends TextStyle {
  prefix: string;
  suffix: string;
  start: number;
  digits: number;
  slot: SlotId;
  /** Distance from the page edges in points. */
  margin: number;
  pages: PageSel;
}

const num = (v: unknown, d: number, min = -Infinity, max = Infinity) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : d;
  return Math.min(max, Math.max(min, n));
};
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const fam = (v: unknown): FontFamily => (v === 'times' || v === 'courier' ? v : 'helvetica');
const color = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : d);
const sel = (v: any): PageSel => ({ which: ['all', 'odd', 'even', 'range'].includes(v?.which) ? v.which : 'all', range: str(v?.range) });

export function normWatermark(v: any): WatermarkSettings {
  return {
    kind: v?.kind === 'image' ? 'image' : 'text',
    text: str(v?.text, 'CONFIDENTIAL').replace(/[\r\n]+/g, ' '),
    family: fam(v?.family),
    size: num(v?.size, 72, 4, 400),
    bold: v?.bold === undefined ? true : !!v.bold,
    color: color(v?.color, '#e5484d'),
    asset: typeof v?.asset === 'string' ? v.asset : undefined,
    scale: num(v?.scale, 50, 1, 200),
    opacity: num(v?.opacity, 0.3, 0.02, 1),
    rotation: num(v?.rotation, 45, -90, 90),
    diagonal: v?.diagonal === undefined ? true : !!v.diagonal,
    pos: GRID.includes(v?.pos) ? v.pos : 'mc',
    dx: num(v?.dx, 0, -2000, 2000),
    dy: num(v?.dy, 0, -2000, 2000),
    pages: sel(v?.pages),
  };
}

export function normHeaderFooter(v: any): HeaderFooterSettings {
  const slots = {} as Record<SlotId, string>;
  for (const s of SLOTS) slots[s] = str(v?.slots?.[s]).replace(/[\r\n]+/g, ' ');
  const m = v?.margins || {};
  return {
    slots,
    family: fam(v?.family),
    size: num(v?.size, 10, 4, 72),
    color: color(v?.color, '#111111'),
    bold: !!v?.bold,
    margins: { top: num(m.top, 36, 0, 2000), bottom: num(m.bottom, 36, 0, 2000), left: num(m.left, 36, 0, 2000), right: num(m.right, 36, 0, 2000) },
    start: Math.round(num(v?.start, 1, 0, 1e9)),
    pages: sel(v?.pages),
  };
}

export function normBates(v: any): BatesSettings {
  return {
    prefix: str(v?.prefix, ''),
    suffix: str(v?.suffix, ''),
    start: Math.round(num(v?.start, 1, 0, 1e12)),
    digits: Math.round(num(v?.digits, 6, 1, 15)),
    slot: SLOTS.includes(v?.slot) ? v.slot : 'fr',
    family: fam(v?.family),
    size: num(v?.size, 10, 4, 72),
    color: color(v?.color, '#111111'),
    bold: !!v?.bold,
    margin: num(v?.margin, 36, 0, 2000),
    pages: sel(v?.pages),
  };
}

export const hasHeaderText = (s: HeaderFooterSettings) => SLOTS.some((k) => s.slots[k].trim());

// ---------------------------------------------------------------- layout

/** Viewed frame of a page: its crop (or the whole page) with the user's rotation. */
export function pageFrame(page: Pick<Page, 'w' | 'h' | 'rotate' | 'data'>): Frame {
  const c = page.data?.crop as Rect | undefined;
  const box = (c && clampCrop(c, page.w, page.h)) || { x: 0, y: 0, w: page.w, h: page.h };
  return makeFrame(box, page.rotate || 0);
}

export function layoutWatermark(s: WatermarkSettings, f: Frame, assetSize?: (id: string) => { w: number; h: number } | undefined): DrawItem[] {
  const angle = s.diagonal ? diagonalAngle(f.W, f.H) : s.rotation;
  if (s.kind === 'image') {
    const nat = s.asset ? assetSize?.(s.asset) : undefined;
    if (!s.asset || !nat || !nat.w || !nat.h) return [];
    const w = (f.W * s.scale) / 100;
    const h = (w * nat.h) / nat.w;
    const ext = rotatedExtent(w, h, angle);
    const { cx, cy } = placeOnGrid(s.pos, f.W, f.H, ext.w, ext.h, s.dx, s.dy);
    return [{ kind: 'image', asset: s.asset, cx, cy, w, h, angle, opacity: s.opacity }];
  }
  const text = s.text.trim();
  if (!text) return [];
  const w = measureText(text, s.family, s.bold, s.size).w;
  const h = s.size * LH;
  const ext = rotatedExtent(w, h, angle);
  const { cx, cy } = placeOnGrid(s.pos, f.W, f.H, ext.w, ext.h, s.dx, s.dy);
  return [{ kind: 'text', text, family: s.family, bold: s.bold, size: s.size, color: s.color, opacity: s.opacity, cx, cy, w, h, angle, align: 'center' }];
}

/** Text placed in header/footer slots of a frame. */
export function layoutSlots(texts: Partial<Record<SlotId, string>>, st: TextStyle, m: { top: number; bottom: number; left: number; right: number }, f: Frame): TextDraw[] {
  const out: TextDraw[] = [];
  for (const id of SLOTS) {
    const text = (texts[id] || '').trim();
    if (!text) continue;
    const w = measureText(text, st.family, st.bold, st.size).w;
    const h = st.size * LH;
    const col = id[1];
    const cx = col === 'l' ? m.left + w / 2 : col === 'r' ? f.W - m.right - w / 2 : f.W / 2;
    const cy = id[0] === 'h' ? m.top + h / 2 : f.H - m.bottom - h / 2;
    out.push({ kind: 'text', text, family: st.family, bold: st.bold, size: st.size, color: st.color, opacity: 1, cx, cy, w, h, angle: 0, align: col === 'l' ? 'left' : col === 'r' ? 'right' : 'center' });
  }
  return out;
}

// ---------------------------------------------------------------- per page

export interface DocInfo {
  date: string;
  file: string;
  title: string;
  author: string;
}

export interface DecorInput {
  page: Pick<Page, 'w' | 'h' | 'rotate' | 'data'>;
  /** 0-based position in the output and the output page count. */
  index: number;
  total: number;
  extras: Record<string, any>;
  info: DocInfo;
  assetSize?: (id: string) => { w: number; h: number } | undefined;
}

const selCache = new Map<string, number[] | null>();
function selected(s: PageSel, total: number) {
  const key = `${s.which}|${s.range}|${total}`;
  let r = selCache.get(key);
  if (r === undefined) {
    if (selCache.size > 64) selCache.clear();
    r = selectPages(s, total);
    // The dialog validates against the original page count. After deletion or extraction,
    // a now-missing page must not cancel the whole decoration on the surviving positions.
    if (!r && s.which === 'range') {
      const parts = pageRangeParts(s.range);
      const indices = parts.flatMap(range => selectPages({ which: 'range', range }, total) || []);
      r = [...new Set(indices)].sort((a, b) => a - b);
    }
    selCache.set(key, r);
  }
  return r;
}

export function watermarkItems(d: DecorInput, f = pageFrame(d.page)): DrawItem[] {
  const raw = d.extras[KEY_WATERMARK];
  if (!raw) return [];
  const s = normWatermark(raw);
  const pages = selected(s.pages, d.total);
  if (!pages || !numberAt(pages, d.index, 0)) return [];
  return layoutWatermark(s, f, d.assetSize);
}

export function headerFooterItems(d: DecorInput, f = pageFrame(d.page)): DrawItem[] {
  const raw = d.extras[KEY_HEADERFOOTER];
  if (!raw) return [];
  const s = normHeaderFooter(raw);
  const at = numberAt(selected(s.pages, d.total) || [], d.index, s.start);
  if (!at) return [];
  const values: TokenValues = { page: at.n, pages: at.last, ...d.info };
  const texts: Partial<Record<SlotId, string>> = {};
  for (const id of SLOTS) texts[id] = substituteTokens(s.slots[id], values);
  return layoutSlots(texts, s, s.margins, f);
}

export function batesItems(d: DecorInput, f = pageFrame(d.page)): DrawItem[] {
  const raw = d.extras[KEY_BATES];
  if (!raw) return [];
  const s = normBates(raw);
  const at = numberAt(selected(s.pages, d.total) || [], d.index, s.start);
  if (!at) return [];
  const m = s.margin;
  return layoutSlots({ [s.slot]: formatBates(at.n, s) }, s, { top: m, bottom: m, left: m, right: m }, f);
}
