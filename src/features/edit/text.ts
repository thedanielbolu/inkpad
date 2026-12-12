/**
 * Shared model, layout, DOM rendering and PDF export of text objects ('textbox' and 'textedit').
 * The DOM is built from the same lines that are written to the PDF, line by line, so what the
 * editor shows is exactly what is saved.
 */
import { baselineRatio, type ExportCtx, type FontFamily } from '../../core/export';
import type { Handle, PropSpec } from '../../core/registry';
import type { Obj } from '../../core/types';
import { h } from '../../core/ui';
import { alignX, layoutBlock, minBoxWidth, UNDERLINE, underlineThickness, type Align, type BlockLayout, type BlockMetrics } from './layout';
import { cssFont, measurer, normalizeFamily, type FontSpec } from './measure';

export type TextObj = Obj & {
  text: string;
  family: FontFamily;
  size: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color: string;
  align: Align;
  lineHeight: number;
  padding: number;
  backgroundOn?: boolean;
  background?: string;
  borderOn?: boolean;
  border?: string;
  borderWidth?: number;
  widthMode: 'auto' | 'fixed';
};

export const TEXT_TYPES = new Set(['textbox', 'textedit']);
export const isTextObj = (o: Obj | null | undefined): o is TextObj => !!o && TEXT_TYPES.has(o.type);

export const fontOf = (o: Pick<TextObj, 'family' | 'bold' | 'italic'>): FontSpec => ({ family: normalizeFamily(o.family), bold: !!o.bold, italic: !!o.italic });
export const borderW = (o: Pick<TextObj, 'borderOn' | 'borderWidth'>) => (o.borderOn ? Math.max(0, o.borderWidth ?? 1) : 0);
export const sizeOf = (o: Pick<TextObj, 'size'>) => Math.min(400, Math.max(1, Number(o.size) || 12));
export const lineHeightOf = (o: Pick<TextObj, 'lineHeight'>) => Math.min(4, Math.max(0.8, Number(o.lineHeight) || 1.2));

export function metricsOf(o: TextObj): BlockMetrics {
  return {
    text: o.text || '',
    size: sizeOf(o),
    lineHeight: lineHeightOf(o),
    padding: Math.max(0, Number(o.padding) || 0),
    borderWidth: borderW(o),
    widthMode: o.widthMode === 'fixed' ? 'fixed' : 'auto',
    boxWidth: o.w,
  };
}

export function layoutOf(o: TextObj): BlockLayout {
  return layoutBlock(metricsOf(o), measurer(fontOf(o), sizeOf(o)));
}

/** Keep o.w / o.h equal to the laid-out block. Returns true when something changed. */
export function syncTextSize(o: TextObj): boolean {
  const L = layoutOf(o);
  let changed = false;
  if (Math.abs(o.w - L.lw) > 0.01) {
    o.w = L.lw;
    changed = true;
  }
  if (Math.abs(o.h - L.lh) > 0.01) {
    o.h = L.lh;
    changed = true;
  }
  return changed;
}

/** Distance from the top of a line box to the baseline (points). */
export const baselineOffset = (o: TextObj) => {
  const f = fontOf(o);
  return baselineRatio(f.family, lineHeightOf(o), !!f.bold, !!f.italic) * sizeOf(o);
};

/** Fixed-width resizing from the left / right edge. */
export function textHandles(o: TextObj): Handle[] {
  return [
    { id: 'w', x: o.x, y: o.y + o.h / 2, cursor: 'ew-resize' },
    { id: 'e', x: o.x + o.w, y: o.y + o.h / 2, cursor: 'ew-resize' },
  ];
}

export function textHandleDrag(o: TextObj, id: string, x: number) {
  const min = minBoxWidth(metricsOf(o));
  const right = o.x + o.w;
  if (id === 'e') o.w = Math.max(min, x - o.x);
  else {
    const nx = Math.min(x, right - min);
    o.w = right - nx;
    o.x = nx;
  }
  o.widthMode = 'fixed';
  syncTextSize(o);
}

// ------------------------------------------------------------------ DOM

const px = (v: number) => `${v}px`;

/** Build the static (not editing) text DOM inside the object element. */
export function renderTextContent(o: TextObj, el: HTMLElement, s: number) {
  const L = layoutOf(o);
  const f = fontOf(o);
  const size = sizeOf(o), lh = lineHeightOf(o);
  const bw = borderW(o);
  const wrap = h('div', { class: 'edit-text' });
  Object.assign(wrap.style, { width: px(L.lw * s), height: px(L.lh * s) });
  if (o.backgroundOn) wrap.style.background = o.background || '#ffffff';
  if (bw) {
    const b = h('div', { class: 'edit-text-border' });
    Object.assign(b.style, { borderWidth: px(bw * s), borderColor: o.border || '#000000' });
    wrap.append(b);
  }
  const base = baselineOffset(o);
  const font = cssFont(f, size * s, lh);
  L.lines.forEach((line, i) => {
    if (!line) return;
    const x = alignX(o.align, L.lw, L.inset, L.widths[i]);
    const top = L.inset + i * L.lineH;
    const d = h('div', { class: 'edit-line' }, line);
    Object.assign(d.style, { left: px(x * s), top: px(top * s), font, color: o.color || '#000000' });
    wrap.append(d);
    if (o.underline) {
      const u = h('div', { class: 'edit-uline' });
      Object.assign(u.style, {
        left: px(x * s),
        top: px((top + base + UNDERLINE.offset * size) * s),
        width: px(L.widths[i] * s),
        height: px(underlineThickness(size) * s),
        background: o.color || '#000000',
      });
      wrap.append(u);
    }
  });
  el.append(wrap);
}

/** Style an editing (contenteditable) element so its text sits exactly where the static text is drawn. */
export function styleEditor(o: TextObj, box: HTMLElement, s: number) {
  const L = layoutOf(o);
  const f = fontOf(o);
  const size = sizeOf(o), lh = lineHeightOf(o);
  const bw = borderW(o);
  const fixed = o.widthMode === 'fixed';
  Object.assign(box.style, {
    width: fixed ? px(L.lw * s) : 'max-content',
    minWidth: px(L.lw * s),
    minHeight: px(L.lh * s),
    padding: px(Math.max(0, Number(o.padding) || 0) * s),
    borderStyle: bw ? 'solid' : 'none',
    borderWidth: px(bw * s),
    borderColor: o.border || '#000000',
    font: cssFont(f, size * s, lh),
    color: o.color || '#000000',
    textAlign: o.align || 'left',
    whiteSpace: fixed ? 'pre-wrap' : 'pre',
    background: o.backgroundOn ? o.background || '#ffffff' : 'transparent',
    textDecorationLine: o.underline ? 'underline' : 'none',
    textDecorationThickness: px(underlineThickness(size) * s),
    textUnderlineOffset: px(UNDERLINE.offset * size * s),
  });
}

// ------------------------------------------------------------------ PDF

/** Draw a text object's block (background, border, lines, underlines) at its position. */
export async function exportTextContent(o: TextObj, ctx: ExportCtx) {
  const L = layoutOf(o);
  const f = fontOf(o);
  const size = sizeOf(o), lh = lineHeightOf(o);
  const op = o.opacity ?? 1;
  const bw = borderW(o);
  const color = o.color || '#000000';
  if (o.backgroundOn) ctx.drawRect(o.x, o.y, L.lw, L.lh, { fill: o.background || '#ffffff', opacity: op });
  if (bw) ctx.drawRect(o.x + bw / 2, o.y + bw / 2, L.lw - bw, L.lh - bw, { stroke: o.border || '#000000', strokeWidth: bw, opacity: op });
  const base = baselineOffset(o);
  for (let i = 0; i < L.lines.length; i++) {
    const line = L.lines[i];
    if (!line) continue;
    const x = o.x + alignX(o.align, L.lw, L.inset, L.widths[i]);
    const top = o.y + L.inset + i * L.lineH;
    await ctx.drawText(line, { x, y: top, size, family: f.family, bold: f.bold, italic: f.italic, color, opacity: op, lineHeight: lh, padding: 0 });
    if (o.underline) ctx.drawRect(x, top + base + UNDERLINE.offset * size, L.widths[i], underlineThickness(size), { fill: color, opacity: op });
  }
}

// ------------------------------------------------------------------ properties

const ALIGN_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];

export const TEXT_PROPS: PropSpec[] = [
  { key: 'text', label: 'Text', kind: 'textarea' },
  { key: 'family', label: 'Font', kind: 'font' },
  { key: 'size', label: 'Size', kind: 'number', min: 4, max: 400, step: 1 },
  { key: 'color', label: 'Colour', kind: 'color' },
  { key: 'bold', label: 'Bold', kind: 'toggle' },
  { key: 'italic', label: 'Italic', kind: 'toggle' },
  { key: 'underline', label: 'Underline', kind: 'toggle' },
  { key: 'align', label: 'Alignment', kind: 'select', options: ALIGN_OPTIONS },
  { key: 'lineHeight', label: 'Line spacing', kind: 'number', min: 0.8, max: 4, step: 0.05 },
  {
    key: 'widthMode',
    label: 'Width',
    kind: 'select',
    options: [
      { value: 'auto', label: 'Fit to text' },
      { value: 'fixed', label: 'Fixed (wrap)' },
    ],
  },
  { key: 'padding', label: 'Padding', kind: 'number', min: 0, max: 72, step: 1 },
  { key: 'backgroundOn', label: 'Background', kind: 'toggle' },
  { key: 'background', label: 'Background colour', kind: 'color', when: (o) => !!o.backgroundOn },
  { key: 'borderOn', label: 'Border', kind: 'toggle' },
  { key: 'border', label: 'Border colour', kind: 'color', when: (o) => !!o.borderOn },
  { key: 'borderWidth', label: 'Border width', kind: 'number', min: 0.25, max: 12, step: 0.25, when: (o) => !!o.borderOn },
];

/** Tool settings of the text box tool (used for new boxes). */
export const TEXT_TOOL_PROPS: PropSpec[] = [
  { key: 'family', label: 'Font', kind: 'font', default: 'helvetica' },
  { key: 'size', label: 'Size', kind: 'number', min: 4, max: 400, step: 1, default: 12 },
  { key: 'color', label: 'Colour', kind: 'color', default: '#111111' },
  { key: 'bold', label: 'Bold', kind: 'toggle', default: false },
  { key: 'italic', label: 'Italic', kind: 'toggle', default: false },
  { key: 'align', label: 'Alignment', kind: 'select', options: ALIGN_OPTIONS, default: 'left' },
];

export const describeText = (label: string) => (o: TextObj) => {
  const t = (o.text || '').replace(/\s+/g, ' ').trim();
  return t ? `${label}: “${t.length > 40 ? t.slice(0, 40) + '…' : t}”` : label;
};
