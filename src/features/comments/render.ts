/**
 * Comments feature: DOM rendering of sticky notes and stamps. Uses the same geometry as the PDF
 * writer (geometry.ts), so the editor shows exactly what is saved. Untrusted text only ever goes
 * through textContent / attributes, never innerHTML.
 */
import type { RenderCtx } from '../../core/registry';
import type { Obj } from '../../core/types';
import { iconParts, roundRectD, stampLayout } from './geometry';
import { notePalette, relTime } from './model';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const STAMP_FONT = 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Sticky-note icon as an SVG filling its container (20×20 design box). */
export function noteIconSvg(icon: string | undefined, color: string | undefined, cls = 'comments-note-svg'): SVGSVGElement {
  const pal = notePalette(color || '#ffd43b');
  const root = svg('svg', { viewBox: '0 0 20 20', width: '100%', height: '100%', preserveAspectRatio: 'none', class: cls, 'aria-hidden': 'true', focusable: 'false' });
  for (const p of iconParts(icon)) {
    const fill = p.fill && p.fill !== 'none' ? pal[p.fill] : 'none';
    const stroke = p.stroke && p.stroke !== 'none' ? pal[p.stroke] : 'none';
    root.append(svg('path', { d: p.d, fill, stroke, 'stroke-width': p.width ?? 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }
  return root;
}

/** A text stamp as SVG in a w×h viewBox (points). */
export function stampSvg(o: { w: number; h: number; label?: string; sub?: string; color?: string }, cls = 'comments-stamp-svg'): SVGSVGElement {
  const color = o.color || '#d1242f';
  const w = Math.max(1, o.w), h = Math.max(1, o.h);
  const L = stampLayout(String(o.label ?? ''), o.sub || undefined, w, h);
  const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: '100%', preserveAspectRatio: 'none', class: cls, 'aria-hidden': 'true', focusable: 'false' });
  const d = roundRectD(L.border.x, L.border.y, L.border.w, L.border.h, L.radius);
  root.append(svg('path', { d, fill: color, 'fill-opacity': 0.08, stroke: 'none' }));
  root.append(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': L.strokeWidth, 'stroke-linejoin': 'round' }));
  for (const ln of L.lines) {
    const t = svg('text', {
      x: ln.x,
      y: ln.baseline,
      'font-family': STAMP_FONT,
      'font-weight': 700,
      'font-size': ln.size,
      fill: color,
      textLength: ln.width,
      lengthAdjust: 'spacingAndGlyphs',
    });
    t.textContent = ln.text;
    root.append(t);
  }
  return root;
}

export function renderNote(o: Obj, el: HTMLElement, ctx: RenderCtx) {
  el.classList.add('comments-note');
  if (o.status === 'resolved') el.classList.add('comments-resolved');
  el.append(noteIconSvg(o.icon, o.color));
  const text = String(o.text ?? '').trim();
  const who = o.author || 'Unknown author';
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', `Sticky note by ${who}${text ? `: ${text.slice(0, 200)}` : ''}`);
  const replies = Array.isArray(o.replies) ? o.replies.length : 0;
  el.title = [`${who}${o.modified || o.created ? ` · ${relTime(o.modified ?? o.created)}` : ''}`, text ? text.slice(0, 400) : 'Empty note', replies ? `${replies} repl${replies === 1 ? 'y' : 'ies'}` : '', o.status === 'resolved' ? 'Resolved' : '']
    .filter(Boolean)
    .join('\n');
  if (o.status === 'resolved') el.append(Object.assign(document.createElement('span'), { className: 'comments-note-check', ariaHidden: 'true' }));
  void ctx;
}

export function renderStamp(o: Obj, el: HTMLElement, ctx: RenderCtx) {
  el.classList.add('comments-stamp');
  if (o.kind === 'image') {
    const asset = o.asset ? ctx.app.store.asset(o.asset) : undefined;
    if (asset) {
      const img = document.createElement('img');
      img.className = 'comments-stamp-img';
      img.src = asset.url;
      img.alt = o.label || 'Image stamp';
      img.draggable = false;
      el.append(img);
    } else {
      el.classList.add('comments-stamp-missing');
      el.append(Object.assign(document.createElement('span'), { textContent: 'Image unavailable' }));
    }
  } else {
    el.append(stampSvg(o as any));
  }
  el.setAttribute('role', 'img');
  const label = o.kind === 'image' ? 'Image stamp' : `Stamp ${[o.label, o.sub].filter(Boolean).join(', ')}`;
  el.setAttribute('aria-label', label);
  const c = String(o.comment ?? '').trim();
  el.title = [label, c].filter(Boolean).join('\n');
}
