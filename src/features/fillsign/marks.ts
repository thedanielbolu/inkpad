/**
 * Marks: checkmark, cross, circle, line and dot — one 'mark' object type with a `kind`.
 * Marks are page content (flattened on save), placed centred on the click point.
 */
import { Check, Circle, Minus, X } from 'lucide-static';
import type { App } from '../../core/app';
import type { Handle, ObjectType, PropSpec, Tool, ToolEvent } from '../../core/registry';
import type { Obj, Page } from '../../core/types';
import { safeColor } from './format';
import {
  boxSize,
  centeredBox,
  clampBox,
  contentRectToDisplay,
  contentSize,
  contentToDisplay,
  dragAspectBox,
  dragBox,
  markContentSize,
  markLineWidth,
  markShape,
  normRot,
  resizeCorner,
  resizeEdge,
  uprightRot,
  type Box,
  type MarkKind,
  type Rot,
} from './geometry';
import { withRoundJoins } from './pdfdraw';
import { Ghost, INKS, TOOL, TYPE_MARK, centredRotation, isOwn, visibleCenter } from './shared';

export interface MarkObj extends Obj {
  type: 'mark';
  kind: MarkKind;
  color: string;
  lineWidth: number;
  rot?: Rot;
}

/** A mark before it is added to a page (no id yet). */
export type NewMark = Box & { type: 'mark'; kind: MarkKind; color: string; lineWidth: number; rot?: Rot };

const DOT_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4.5" fill="currentColor"/></svg>';

const KIND_INFO: Record<MarkKind, { label: string; tool: string; icon: string; shortcut?: string; order: number; size: number; hint: string }> = {
  check: { label: 'Checkmark', tool: TOOL.check, icon: Check, shortcut: 'x', order: 22, size: 14, hint: 'Click to place a checkmark. Drag to size it.' },
  cross: { label: 'Cross', tool: TOOL.cross, icon: X, order: 23, size: 14, hint: 'Click to place a cross. Drag to size it.' },
  circle: { label: 'Circle', tool: TOOL.circle, icon: Circle, order: 24, size: 14, hint: 'Click to circle an option, or drag to draw the circle.' },
  line: { label: 'Line', tool: TOOL.line, icon: Minus, order: 25, size: 14, hint: 'Click to place a line, or drag to draw its length.' },
  dot: { label: 'Dot', tool: TOOL.dot, icon: DOT_ICON, order: 26, size: 14, hint: 'Click to place a dot.' },
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag: string, attrs: Record<string, string | number>) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

/** SVG drawing of a mark in its unrotated content box (viewBox in points). */
export function markSvg(kind: MarkKind, cw: number, ch: number, lw: number, color: string, scale: number): SVGSVGElement {
  const shape = markShape(kind, cw, ch, lw);
  const svg = svgEl('svg', { viewBox: `0 0 ${cw} ${ch}`, width: cw * scale, height: ch * scale, 'aria-hidden': 'true' }) as SVGSVGElement;
  svg.style.overflow = 'visible';
  svg.style.display = 'block';
  const c = safeColor(color);
  if (shape.ellipse) {
    const e = shape.ellipse;
    svg.append(svgEl('ellipse', {
      cx: e.x + e.w / 2, cy: e.y + e.h / 2, rx: e.w / 2, ry: e.h / 2,
      fill: shape.fill ? c : 'none', stroke: shape.fill ? 'none' : c, 'stroke-width': shape.lineWidth,
    }));
  }
  for (const pl of shape.polylines) {
    svg.append(svgEl('polyline', {
      points: pl.map((p) => `${p[0]},${p[1]}`).join(' '),
      fill: 'none', stroke: c, 'stroke-width': shape.lineWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }));
  }
  return svg;
}

function renderMarkInto(el: HTMLElement, o: { kind: MarkKind; w: number; h: number; lineWidth: number; color: string; rot?: Rot }, scale: number) {
  const rot = normRot(o.rot);
  const c = contentSize(o, rot);
  const wrap = document.createElement('div');
  wrap.className = 'fillsign-center';
  wrap.style.transform = centredRotation(rot);
  wrap.append(markSvg(o.kind, c.w, c.h, o.lineWidth, o.color, scale));
  el.append(wrap);
}

export const markType: ObjectType<MarkObj> = {
  type: TYPE_MARK,
  label: 'Mark',
  render(o, el, ctx) {
    renderMarkInto(el, o, ctx.scale);
  },
  async export(o, ctx) {
    const rot = normRot(o.rot);
    const c = contentSize(o, rot);
    const shape = markShape(o.kind, c.w, c.h, o.lineWidth);
    const color = safeColor(o.color);
    const opacity = o.opacity ?? 1;
    if (shape.ellipse) {
      const r = contentRectToDisplay(o, rot, shape.ellipse);
      if (shape.fill) ctx.drawEllipse(r.x, r.y, r.w, r.h, { fill: color, opacity });
      else ctx.drawEllipse(r.x, r.y, r.w, r.h, { stroke: color, strokeWidth: shape.lineWidth, opacity });
    }
    if (shape.polylines.length) {
      withRoundJoins(ctx, () => {
        for (const pl of shape.polylines) {
          const pts = pl.map(([u, v]) => {
            const p = contentToDisplay(o, rot, u, v);
            return [p.x, p.y];
          });
          ctx.drawPolyline(pts, { stroke: color, strokeWidth: shape.lineWidth, lineCap: 'round', opacity });
        }
      });
    }
  },
  props: [
    { key: 'color', label: 'Colour', kind: 'color', options: INKS },
    { key: 'lineWidth', label: 'Line width', kind: 'range', min: 0.5, max: 8, step: 0.25, when: (o: MarkObj) => o.kind !== 'dot' },
  ],
  resizable: true,
  handles(o) {
    const rot = normRot(o.rot);
    if (o.kind === 'line') {
      const cy = o.y + o.h / 2, cx = o.x + o.w / 2;
      return rot % 180
        ? [{ id: 'n', x: cx, y: o.y, cursor: 'ns-resize' }, { id: 's', x: cx, y: o.y + o.h, cursor: 'ns-resize' }]
        : [{ id: 'w', x: o.x, y: cy, cursor: 'ew-resize' }, { id: 'e', x: o.x + o.w, y: cy, cursor: 'ew-resize' }];
    }
    const hs: Handle[] = [
      { id: 'nw', x: o.x, y: o.y, cursor: 'nwse-resize' },
      { id: 'ne', x: o.x + o.w, y: o.y, cursor: 'nesw-resize' },
      { id: 'se', x: o.x + o.w, y: o.y + o.h, cursor: 'nwse-resize' },
      { id: 'sw', x: o.x, y: o.y + o.h, cursor: 'nesw-resize' },
    ];
    return hs;
  },
  onHandleDrag(o, handle, x, y, ev) {
    let b: Box;
    if (handle.length === 1) b = resizeEdge(o, handle as 'n' | 's' | 'e' | 'w', x, y, 4);
    else {
      // Circles stretch freely (Shift keeps proportions); the other marks keep their shape.
      const keep = o.kind === 'circle' ? ev.shiftKey : !ev.altKey;
      b = resizeCorner(o, handle, x, y, keep, 3);
    }
    Object.assign(o, b);
  },
  describe(o) {
    return KIND_INFO[o.kind]?.label || 'Mark';
  },
};

/** Build a new mark object centred on (x,y), or covering a dragged box. */
export function newMark(app: App, page: Page, kind: MarkKind, at: { x: number; y: number }, dragged?: Box): NewMark {
  const info = KIND_INFO[kind];
  const size = Number(app.toolProp(info.tool, 'size', info.size)) || info.size;
  const color = safeColor(app.toolProp(info.tool, 'color', '#000000'));
  const rot = uprightRot(page.rotate);
  const c = markContentSize(kind, size);
  let box: Box;
  if (dragged) {
    box = dragged;
  } else {
    const b = boxSize(c.w, c.h, rot);
    box = clampBox(centeredBox(at.x, at.y, b.w, b.h), page.w, page.h);
  }
  const o: NewMark = { type: 'mark', kind, color, lineWidth: markLineWidth(kind, size), ...box };
  if (rot) o.rot = rot;
  return o;
}

function markTool(app: App, kind: MarkKind, ghost: Ghost): Tool {
  const info = KIND_INFO[kind];
  const props: PropSpec[] = [
    { key: 'color', label: 'Colour', kind: 'color', options: INKS, default: '#000000' },
    { key: 'size', label: 'Size (pt)', kind: 'number', min: 4, max: 96, step: 1, default: info.size },
  ];
  const label = kind === 'check' ? 'Checkmark' : info.label;
  const place = (page: Page, x: number, y: number, dragged?: Box) => {
    const o = newMark(app, page, kind, { x, y }, dragged);
    app.store.addObj(page.id, o, { label: `Add ${label.toLowerCase()}` });
  };
  return {
    id: info.tool,
    mode: 'fill',
    label,
    icon: info.icon,
    shortcut: info.shortcut,
    order: info.order,
    cursor: 'crosshair',
    hint: info.hint,
    props,
    sticky: true,
    deactivate() {
      ghost.hide();
    },
    pointerHover(e) {
      if (e.hit && isOwn(e.hit)) {
        ghost.hide();
        return;
      }
      const o = newMark(app, e.page, kind, { x: e.x, y: e.y });
      const c = contentSize(o, normRot(o.rot));
      ghost.show(e.pv, { x: e.x - c.w / 2, y: e.y - c.h / 2, w: c.w, h: c.h }, `mark:${kind}:${o.color}:${c.w}:${c.h}`, (el, s) => {
        el.append(markSvg(kind, c.w, c.h, o.lineWidth, o.color, s));
      }, o.rot ? `rotate(${o.rot}deg)` : '');
    },
    pointerDown(e: ToolEvent) {
      if (e.hit && isOwn(e.hit)) return false; // select / move existing fill & sign content
      ghost.hide();
      const { page, pv } = e;
      const x0 = e.x, y0 = e.y;
      const base = newMark(app, page, kind, { x: x0, y: y0 });
      const aspect = base.w / Math.max(0.01, base.h);
      let dragged: Box | undefined;
      e.drag((x, y) => {
        const far = Math.hypot(x - x0, y - y0) * pv.scale > 4;
        if (!far && !dragged) return;
        const rot = normRot(base.rot);
        if (kind === 'line') {
          // A line follows the drag along its own axis.
          const horizontal = rot % 180 === 0;
          const len = Math.max(4, horizontal ? Math.abs(x - x0) : Math.abs(y - y0));
          dragged = horizontal
            ? { x: Math.min(x0, x), y: y0 - base.h / 2, w: len, h: base.h }
            : { x: x0 - base.w / 2, y: Math.min(y0, y), w: base.w, h: len };
        } else if (kind === 'circle') {
          dragged = dragBox(x0, y0, x, y);
        } else {
          dragged = dragAspectBox(x0, y0, x, y, aspect);
        }
        const c = contentSize(dragged, rot);
        ghost.show(pv, { x: dragged.x + dragged.w / 2 - c.w / 2, y: dragged.y + dragged.h / 2 - c.h / 2, w: c.w, h: c.h }, `drag:${kind}:${c.w.toFixed(2)}:${c.h.toFixed(2)}`, (el, s) => {
          el.append(markSvg(kind, c.w, c.h, base.lineWidth, base.color, s));
        }, rot ? `rotate(${rot}deg)` : '');
      }, () => {
        ghost.hide();
        if (dragged && (dragged.w < 3 || dragged.h < 2)) dragged = undefined;
        place(page, x0, y0, dragged);
      });
      return true;
    },
    keyDown(ev) {
      if (ev.key !== 'Enter' || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
      const c = visibleCenter(app);
      if (!c) return false;
      place(c.page, c.x, c.y);
      return true;
    },
  };
}

export function installMarks(app: App, ghost: Ghost) {
  app.registerObjectType(markType);
  for (const kind of ['check', 'cross', 'circle', 'line', 'dot'] as MarkKind[]) app.registerTool(markTool(app, kind, ghost));
}
