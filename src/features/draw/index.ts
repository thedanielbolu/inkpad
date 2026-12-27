/**
 * Drawing tools: Pen (p) freehand ink, Rectangle (r), Ellipse (o), Line (l), Arrow (a), Eraser (e).
 * All tools are sticky. Shift: square/circle, or 45° steps for lines. Consecutive pen strokes made
 * within 1.5 s join one ink object. Objects render as SVG built from the same geometry the PDF writer
 * uses (model.ts), so the saved file looks exactly like the editor.
 */
import { ArrowUpRight, Circle, Eraser, Minus, PenLine, Square } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature, ObjectType, PropSpec, Tool, ToolEvent } from '../../core/registry';
import type { Obj } from '../../core/types';
import { openThread } from '../comments/thread';
import { cmdsToSvg, constrainAngle, constrainSquare, simplify, type P } from './geom';
import {
  colorOf,
  dashArray,
  DRAW_COLORS,
  drawBox,
  eraseStrokes,
  FILL_COLORS,
  fillOf,
  hitInk,
  hitLine,
  hitShape,
  INK,
  inkBox,
  inkOutlines,
  inkStrokes,
  LINE,
  lineBox,
  linePoints,
  linePolylines,
  mapCmds,
  MERGE_MS,
  SHAPE,
  shapeCmds,
  widthOf,
} from './model';
import { exportDrawing } from './pdf';
import './style.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, String(v));
  return el;
}

const f2 = (v: number) => Math.round(v * 100) / 100;

/** Append the SVG of a drawing object to `parent`, with coordinates shifted by (-dx, -dy). */
export function drawSvg(o: Obj, parent: SVGElement, dx: number, dy: number) {
  const color = colorOf(o.color);
  const w = widthOf(o);
  const off = (x: number, y: number): [number, number] => [x - dx, y - dy];
  const dash = dashArray(o.dash, w);
  if (o.type === INK) {
    for (const outline of inkOutlines(inkStrokes(o), w)) {
      const d = outline.map((p, i) => `${i ? 'L' : 'M'}${f2(p[0] - dx)} ${f2(p[1] - dy)}`).join('') + 'Z';
      parent.append(svg('path', { d, fill: color, stroke: 'none' }));
    }
  } else if (o.type === LINE) {
    linePolylines(o).forEach((pl, i) => {
      parent.append(svg('polyline', {
        points: pl.map((p) => off(p[0], p[1]).map(f2).join(',')).join(' '),
        fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linecap': 'butt', 'stroke-linejoin': 'round',
        'stroke-dasharray': i === 0 && dash ? dash.join(' ') : undefined,
      }));
    });
  } else {
    parent.append(svg('path', {
      d: cmdsToSvg(mapCmds(shapeCmds(o), off)), fill: fillOf(o.fill) || 'none', stroke: color, 'stroke-width': w,
      'stroke-linejoin': 'miter', 'stroke-dasharray': dash ? dash.join(' ') : undefined,
    }));
  }
}

function svgRoot(w: number, h: number, cls: string) {
  return svg('svg', { viewBox: `0 0 ${Math.max(0.01, w)} ${Math.max(0.01, h)}`, width: '100%', height: '100%', preserveAspectRatio: 'none', class: cls, 'aria-hidden': 'true' });
}

/** Full-page SVG overlay for live previews (page coordinates). */
function overlay(e: ToolEvent) {
  const root = svgRoot(e.page.w, e.page.h, 'draw-preview');
  e.pv.objLayer.append(root);
  return root;
}

// ------------------------------------------------------------------ props

const colorProp = (def = '#e5484d'): PropSpec => ({ key: 'color', label: 'Color', kind: 'color', options: DRAW_COLORS.map((c) => ({ value: c, label: c })), default: def });
const fillProp: PropSpec = { key: 'fill', label: 'Fill', kind: 'color', options: FILL_COLORS.map((c) => ({ value: c, label: c === 'none' ? 'No fill' : c })), default: 'none' };
const widthProp = (def = 2): PropSpec => ({ key: 'width', label: 'Thickness', kind: 'range', min: 0.5, max: 24, step: 0.5, default: def });
const opacityProp: PropSpec = { key: 'opacity', label: 'Opacity', kind: 'range', min: 0.1, max: 1, step: 0.05, default: 1 };
const dashProp: PropSpec = { key: 'dash', label: 'Line style', kind: 'select', options: [{ value: 'solid', label: 'Solid' }, { value: 'dash', label: 'Dashed' }, { value: 'dot', label: 'Dotted' }], default: 'solid' };
const arrowProps: PropSpec[] = [
  { key: 'startArrow', label: 'Arrow at start', kind: 'toggle' },
  { key: 'endArrow', label: 'Arrow at end', kind: 'toggle' },
];

function styleFrom(app: App, toolId: string, keys: string[]) {
  const out: Record<string, any> = {};
  for (const k of keys) out[k] = app.toolProp(toolId, k);
  if (typeof out.opacity === 'number' && out.opacity >= 1) delete out.opacity;
  return out;
}

// ------------------------------------------------------------------ pen

let lastInk: { id: string; pageId: string; t: number } | null = null;

const penTool: Tool = {
  id: 'draw-pen',
  mode: 'comment',
  label: 'Pen',
  icon: PenLine,
  order: 40,
  shortcut: 'p',
  sticky: true,
  freehand: true,
  cursor: 'crosshair',
  hint: 'Draw freehand. Strokes made in quick succession become one drawing.',
  props: [colorProp(), widthProp(2), opacityProp],
  pointerDown(e) {
    const { app } = e;
    const store = app.store;
    const style = styleFrom(app, 'draw-pen', ['color', 'width', 'opacity']);
    const width = widthOf(style);
    const pressure = (ev: PointerEvent) => (ev.pointerType === 'pen' && ev.pressure > 0 ? Math.round(ev.pressure * 100) / 100 : 0.5);
    const pts: P[] = [[e.x, e.y, pressure(e.ev)]];
    const root = overlay(e);
    const path = svg('path', { fill: 'none', stroke: colorOf(style.color), 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: style.opacity ?? 1 });
    root.append(path);
    const redraw = () => path.setAttribute('d', pts.map((p, i) => `${i ? 'L' : 'M'}${f2(p[0])} ${f2(p[1])}`).join('') + (pts.length === 1 ? 'l0.01 0' : ''));
    redraw();
    const merge = lastInk && lastInk.pageId === e.page.id && Date.now() - lastInk.t < MERGE_MS ? store.obj(lastInk.id) : undefined;
    e.drag((_x, _y, move) => {
      const before = pts.length;
      for (const { x, y, ev } of app.viewer.trail(e.pv, move)) {
        const last = pts[pts.length - 1];
        if (Math.hypot(x - last[0], y - last[1]) * app.viewer.scale >= 1) pts.push([x, y, pressure(ev)]);
      }
      if (pts.length > before) redraw();
    }, () => {
      root.remove();
      // An iPad reports half pixels, many times a frame. More slack for those keeps the steps between them out of the line.
      const slack = e.ev.pointerType === 'mouse' ? 0.3 : 0.5;
      const stroke = simplify(pts, slack / Math.max(0.25, app.viewer.scale)).map((p) => [f2(p[0]), f2(p[1]), p[2] ?? 0.5]);
      const same = merge && merge.type === INK && colorOf(merge.color) === colorOf(style.color) && widthOf(merge) === width && (merge.opacity ?? 1) === (style.opacity ?? 1);
      if (same) {
        const strokes = [...inkStrokes(merge), stroke];
        store.updateObj(merge.id, { strokes, ...inkBox(strokes, width) }, 'Ink');
        lastInk = { id: merge.id, pageId: e.page.id, t: Date.now() };
      } else {
        const o = store.addObj(e.page.id, { type: INK, strokes: [stroke], ...style, width, author: app.author(), modified: Date.now(), ...inkBox([stroke], width) }, { select: false, label: 'Ink' });
        lastInk = { id: o.id, pageId: e.page.id, t: Date.now() };
      }
    });
    return true;
  },
};

// ------------------------------------------------------------------ shapes & lines

type ShapeToolKind = 'rect' | 'ellipse' | 'line' | 'arrow';

function shapeTool(kind: ShapeToolKind, label: string, icon: string, shortcut: string, order: number): Tool {
  const id = `draw-${kind}`;
  const isLine = kind === 'line' || kind === 'arrow';
  const keys = isLine ? ['color', 'width', 'opacity', 'dash'] : ['color', 'fill', 'width', 'opacity', 'dash'];
  return {
    id,
    mode: 'comment',
    label,
    icon,
    order,
    shortcut,
    sticky: true,
    cursor: 'crosshair',
    hint: isLine ? 'Drag to draw. Hold Shift for 45° angles.' : `Drag to draw. Hold Shift for a ${kind === 'rect' ? 'square' : 'circle'}.`,
    props: isLine ? [colorProp(), widthProp(2), opacityProp, dashProp] : [colorProp(), fillProp, widthProp(2), opacityProp, dashProp],
    pointerDown(e) {
      const { app, page } = e;
      const style = styleFrom(app, id, keys);
      const width = widthOf(style);
      const x0 = e.x, y0 = e.y;
      const root = overlay(e);
      const clampX = (v: number) => Math.max(0, Math.min(page.w, v));
      const clampY = (v: number) => Math.max(0, Math.min(page.h, v));
      const build = (x: number, y: number, ev: PointerEvent): Obj | null => {
        let [cx, cy] = [clampX(x), clampY(y)];
        if (ev.shiftKey) [cx, cy] = isLine ? constrainAngle(x0, y0, cx, cy) : constrainSquare(x0, y0, cx, cy);
        if (Math.hypot(cx - x0, cy - y0) * app.viewer.scale < 4) return null;
        if (isLine) {
          const points = [[f2(x0), f2(y0)], [f2(cx), f2(cy)]];
          return { id: 'preview', type: LINE, points, ...style, width, endArrow: kind === 'arrow', ...lineBox(points, width, kind === 'arrow') } as Obj;
        }
        return { id: 'preview', type: SHAPE, kind, ...style, width, x: Math.min(x0, cx), y: Math.min(y0, cy), w: Math.abs(cx - x0), h: Math.abs(cy - y0) } as Obj;
      };
      e.drag((x, y, ev) => {
        const o = build(x, y, ev);
        root.replaceChildren();
        if (!o) return;
        const g = svg('g', { opacity: o.opacity ?? 1 });
        drawSvg(o, g, 0, 0);
        root.append(g);
      }, (x, y, ev) => {
        root.remove();
        const o = build(x, y, ev);
        if (!o) return;
        const { id: _drop, ...rest } = o;
        void _drop;
        app.store.addObj(page.id, { ...rest, type: rest.type, author: app.author(), modified: Date.now() }, { label: label });
      });
      return true;
    },
  };
}

// ------------------------------------------------------------------ eraser

const eraserTool: Tool = {
  id: 'draw-eraser',
  mode: 'comment',
  label: 'Eraser',
  icon: Eraser,
  order: 46,
  shortcut: 'e',
  sticky: true,
  freehand: true,
  cursor: 'cell',
  hint: 'Drag across pen strokes to erase them.',
  props: [{ key: 'size', label: 'Eraser size', kind: 'range', min: 2, max: 40, step: 1, default: 8 }],
  pointerDown(e) {
    const { app } = e;
    const store = app.store;
    const pageId = e.page.id;
    const radius = Number(app.toolProp('draw-eraser', 'size')) / 2 || 4;
    const before = store.checkpoint();
    let changed = false;
    let px = e.x, py = e.y;
    const erase = (points: { x: number; y: number }[]) => {
      const page = store.page(pageId);
      if (!page) return;
      let hit = false;
      for (const { x, y } of points) {
        page.objs = page.objs.filter((o) => {
          if (o.type !== INK || o.locked) return true;
          const w = widthOf(o);
          const rest = eraseStrokes(inkStrokes(o), w, px, py, x, y, radius);
          if (!rest) return true;
          hit = true;
          if (!rest.length) return false;
          o.strokes = rest;
          Object.assign(o, inkBox(rest, w), { modified: Date.now() });
          return true;
        });
        px = x;
        py = y;
      }
      if (hit) {
        changed = true;
        store.touch({ pages: [pageId], live: true });
      }
    };
    erase([e]);
    e.drag((_x, _y, move) => erase(app.viewer.trail(e.pv, move)), () => {
      if (changed) store.commit(before, 'Erase', { pages: [pageId] });
    });
    return true;
  },
};

// ------------------------------------------------------------------ object types

function renderDrawing(o: Obj, el: HTMLElement) {
  el.classList.add('draw-obj');
  const root = svgRoot(o.w, o.h, 'draw-svg');
  drawSvg(o, root, o.x, o.y);
  el.append(root);
  el.setAttribute('role', 'img');
  const label = describeDrawing(o);
  el.setAttribute('aria-label', label);
  el.title = [label, o.comment ? String(o.comment) : '', o.author ? `— ${o.author}` : ''].filter(Boolean).join('\n');
}

function describeDrawing(o: Obj): string {
  if (o.type === INK) return 'Drawing';
  if (o.type === LINE) return o.startArrow || o.endArrow ? 'Arrow' : 'Line';
  return o.kind === 'ellipse' ? 'Ellipse' : 'Rectangle';
}

const common = {
  isComment: true,
  describe: (o: Obj) => describeDrawing(o) + (o.comment ? `: “${String(o.comment).slice(0, 60)}”` : ''),
  render: (o: Obj, el: HTMLElement) => renderDrawing(o, el),
  export: (o: Obj, ctx: any) => exportDrawing(o, ctx),
  onDoubleClick: (o: Obj) => openThread(o.id, 'text'),
};

const inkType: ObjectType = { ...common, type: INK, label: 'Drawing', props: [colorProp(), widthProp(2)], hitTest: (o, x, y) => hitInk(o, x, y) };
const shapeType: ObjectType = { ...common, type: SHAPE, label: 'Shape', props: [colorProp(), fillProp, widthProp(2), dashProp], hitTest: (o, x, y) => hitShape(o, x, y) };
const lineType: ObjectType = {
  ...common,
  type: LINE,
  label: 'Line',
  props: [colorProp(), widthProp(2), dashProp, ...arrowProps],
  hitTest: (o, x, y) => hitLine(o, x, y),
  handles(o) {
    const [a, b] = linePoints(o);
    return [{ id: 'a', x: a[0], y: a[1], cursor: 'crosshair' }, { id: 'b', x: b[0], y: b[1], cursor: 'crosshair' }];
  },
  onHandleDrag(o, handleId, x, y, ev) {
    const [a, b] = linePoints(o);
    const other = handleId === 'a' ? b : a;
    const p = ev.shiftKey ? constrainAngle(other[0], other[1], x, y) : [x, y];
    const q = [f2(p[0]), f2(p[1])];
    o.points = handleId === 'a' ? [q, [other[0], other[1]]] : [[other[0], other[1]], q];
    Object.assign(o, lineBox(o.points, widthOf(o), !!(o.startArrow || o.endArrow)));
  },
};

/** Keep x/y/w/h equal to the geometry box after width/arrow changes or resizes (no history entry). */
function normalizeBoxes(app: App, pageIds: string[]) {
  for (const id of pageIds) {
    const page = app.store.page(id);
    if (!page) continue;
    for (const o of page.objs) {
      if (o.type !== INK && o.type !== LINE) continue;
      const b = drawBox(o);
      if (Math.abs(b.x - o.x) + Math.abs(b.y - o.y) + Math.abs(b.w - o.w) + Math.abs(b.h - o.h) > 0.5) {
        Object.assign(o, b);
        app.viewer?.refreshObject(o.id);
      }
    }
  }
}

const feature: Feature = {
  id: 'draw',
  install(app) {
    app.registerObjectType(inkType);
    app.registerObjectType(shapeType);
    app.registerObjectType(lineType);
    app.registerTool(penTool);
    app.registerTool(shapeTool('rect', 'Rectangle', Square, 'r', 41));
    app.registerTool(shapeTool('ellipse', 'Ellipse', Circle, 'o', 42));
    app.registerTool(shapeTool('line', 'Line', Minus, 'l', 43));
    app.registerTool(shapeTool('arrow', 'Arrow', ArrowUpRight, 'a', 44));
    app.registerTool(eraserTool);
    app.store.on('change', (c) => {
      if (c.live || !c.pages) return;
      normalizeBoxes(app, c.pages === 'all' ? app.store.pages.map((p) => p.id) : c.pages);
    });
    app.store.on('doc', () => (lastInk = null));
  },
};

export default feature;
