/**
 * Text markup model: the four kinds, their labels, PDF subtypes, palettes and defaults.
 * Pure (no DOM), shared by the tools, the renderer, the PDF writer and the tests.
 */
import type { Obj, Rect } from '../../core/types';

export type MarkupKind = 'highlight' | 'underline' | 'strikeout' | 'squiggly';

export const MARKUP_KINDS: readonly MarkupKind[] = ['highlight', 'underline', 'strikeout', 'squiggly'];

/** A text markup comment. Geometry lives in `rects` (page display coordinates, one per text line). */
export interface MarkupObj extends Obj {
  type: 'markup';
  kind: MarkupKind;
  rects: Rect[];
  /** The marked text (normalised whitespace). */
  text?: string;
  color: string;
  /** True for a rectangle dragged over a non-text area (highlight only). */
  area?: boolean;
}

export const OBJ_TYPE = 'markup';

export const KIND_LABEL: Record<MarkupKind, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'Strike-out',
  squiggly: 'Squiggly',
};

/** Verb used in hints ("Drag across text to … it"). */
export const KIND_VERB: Record<MarkupKind, string> = {
  highlight: 'highlight',
  underline: 'underline',
  strikeout: 'strike out',
  squiggly: 'squiggly-underline',
};

export const PDF_SUBTYPE: Record<MarkupKind, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'StrikeOut',
  squiggly: 'Squiggly',
};

export const KIND_FROM_SUBTYPE: Record<string, MarkupKind> = {
  Highlight: 'highlight',
  Underline: 'underline',
  StrikeOut: 'strikeout',
  Squiggly: 'squiggly',
};

export const TOOL_ID: Record<MarkupKind, string> = {
  highlight: 'markup-highlight',
  underline: 'markup-underline',
  strikeout: 'markup-strikeout',
  squiggly: 'markup-squiggly',
};

export function kindOfTool(toolId: string | undefined | null): MarkupKind | null {
  for (const k of MARKUP_KINDS) if (TOOL_ID[k] === toolId) return k;
  return null;
}

/** Highlighter colours (same family as the app's highlight swatches). */
export const HIGHLIGHT_COLORS = ['#ffe14d', '#7ee787', '#79c0ff', '#ff9bce', '#ffb86b', '#c9a7ff'];
/** Pen colours for underline / strike-out / squiggly. */
export const LINE_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#0090ff', '#2a4dff', '#8e4ec6', '#111111'];

export const DEFAULT_COLOR: Record<MarkupKind, string> = {
  highlight: '#ffe14d',
  underline: '#0090ff',
  strikeout: '#e5484d',
  squiggly: '#30a46c',
};

export function paletteFor(kind: MarkupKind) {
  return kind === 'highlight' ? HIGHLIGHT_COLORS : LINE_COLORS;
}

export function isMarkupKind(v: unknown): v is MarkupKind {
  return typeof v === 'string' && (MARKUP_KINDS as readonly string[]).includes(v);
}

/** Kind of a stored object, tolerating bad data. */
export function kindOf(o: { kind?: unknown } | Record<string, any>): MarkupKind {
  return isMarkupKind(o.kind) ? o.kind : 'highlight';
}

/** '#rgb' / '#rrggbb' (any case) -> '#rrggbb'; anything else -> fallback. Safe to put in markup. */
export function sanitizeColor(c: unknown, fallback: string): string {
  if (typeof c !== 'string') return fallback;
  const s = c.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return fallback;
}

/** Opacity in 0.05..1 (undefined / invalid -> 1). */
export function clampOpacity(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 1;
  return Math.min(1, Math.max(0.05, n));
}

export function normalizeText(s: string | undefined | null): string {
  return String(s ?? '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** Short description for lists, e.g. 'Highlight: “quarterly revenue”'. */
export function describeMarkup(o: { kind?: unknown; text?: string; area?: boolean } | Record<string, any>, max = 60): string {
  const kind = kindOf(o);
  const text = normalizeText(o.text);
  const label = o.area && kind === 'highlight' ? 'Area highlight' : KIND_LABEL[kind];
  return text ? `${label}: “${truncate(text, max)}”` : label;
}
