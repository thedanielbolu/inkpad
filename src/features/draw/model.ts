/**
 * Drawing objects: data model and the geometry shared by the editor (SVG) and the PDF writer.
 * Pure (no DOM), unit-tested.
 *
 *  - 'ink'   freehand: strokes [x, y, pressure][][] (absolute page coords), color, width.
 *            Drawn as filled outlines of a smooth variable-width stroke (same polygons in SVG and PDF).
 *  - 'shape' kind 'rect' | 'ellipse': the box itself; the stroke is drawn inside it. fill 'none' or a colour.
 *  - 'line'  points [[x1, y1], [x2, y2]], optional open arrowheads at either end.
 */
import type { Obj, Rect } from '../../core/types';
import {
  MAX_PRESSURE_FACTOR,
  distToPolyline,
  distToSegment,
  ellipseCmds,
  extentOf,
  flatten,
  rectCmds,
  sampleStroke,
  segSegDist,
  strokeOutline,
  unionExtent,
  type Cmd,
  type Extent,
  type P,
} from './geom';

export const INK = 'ink';
export const SHAPE = 'shape';
export const LINE = 'line';

export type Dash = 'solid' | 'dash' | 'dot';
export type ShapeKind = 'rect' | 'ellipse';

export const DRAW_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#0090ff', '#2a4dff', '#8e4ec6', '#111111'];
export const FILL_COLORS = ['none', '#ffffff', '#ffe14d', '#ffd1d1', '#d3f9d8', '#d0ebff', '#e5dbff', '#111111'];

/** Consecutive pen strokes closer than this (ms) join the same ink object. */
export const MERGE_MS = 1500;

export const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
export const widthOf = (o: Record<string, any>) => Math.max(0.25, Math.min(48, num(o.width, 2)));

export function colorOf(v: unknown, d = '#e5484d'): string {
  if (typeof v !== 'string') return d;
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return d;
}
/** Fill colour or null for none. */
export function fillOf(v: unknown): string | null {
  return typeof v === 'string' && v !== 'none' && v !== '' ? colorOf(v, '#ffffff') : null;
}

/** Dash pattern in points for a stroke width (null = solid). */
export function dashArray(dash: unknown, width: number): number[] | null {
  if (dash === 'dash') return [Math.max(3, width * 3), Math.max(2, width * 2)];
  if (dash === 'dot') return [Math.max(1, width), Math.max(1.5, width * 1.5)];
  return null;
}

const ext = (e: Extent | null, pad: number): Rect => (e ? { x: e.x1 - pad, y: e.y1 - pad, w: e.x2 - e.x1 + 2 * pad, h: e.y2 - e.y1 + 2 * pad } : { x: 0, y: 0, w: 0, h: 0 });

// ------------------------------------------------------------------ ink

export function inkStrokes(o: Obj): P[][] {
  return Array.isArray(o.strokes) ? o.strokes.filter((s: unknown) => Array.isArray(s) && s.length) : [];
}

/** Bounding box of an ink object's geometry including the widest stroke. */
export function inkBox(strokes: P[][], width: number): Rect {
  let e: Extent | null = null;
  for (const s of strokes) e = unionExtent(e, extentOf(s));
  return ext(e, (width * MAX_PRESSURE_FACTOR) / 2 + 1);
}

/** Filled outline polygons of every stroke (display coords). */
export function inkOutlines(strokes: P[][], width: number): P[][] {
  return strokes.map((s) => strokeOutline(sampleStroke(s, width))).filter((p) => p.length > 2);
}

export function hitInk(o: Obj, x: number, y: number, tol = 3): boolean {
  const w = widthOf(o);
  return inkStrokes(o).some((s) => distToPolyline(s, x, y) <= (w * MAX_PRESSURE_FACTOR) / 2 + tol);
}

// ------------------------------------------------------------------ shapes

/** Outline path of a rect/ellipse shape, inset by half the stroke so the stroke stays inside the box. */
export function shapeCmds(o: Obj): Cmd[] {
  const sw = widthOf(o);
  const i = Math.min(sw / 2, Math.max(0, o.w / 2 - 0.01), Math.max(0, o.h / 2 - 0.01));
  const x = o.x + i, y = o.y + i, w = Math.max(0.01, o.w - 2 * i), h = Math.max(0.01, o.h - 2 * i);
  return o.kind === 'ellipse' ? ellipseCmds(x, y, w, h) : rectCmds(x, y, w, h);
}

export function hitShape(o: Obj, x: number, y: number, tol = 3): boolean {
  if (x < o.x - tol || x > o.x + o.w + tol || y < o.y - tol || y > o.y + o.h + tol) return false;
  const pts = flatten(shapeCmds(o), 16)[0]?.pts || [];
  if (fillOf(o.fill)) {
    if (o.kind !== 'ellipse') return true;
    const rx = o.w / 2, ry = o.h / 2;
    const dx = (x - o.x - rx) / Math.max(rx, 0.01), dy = (y - o.y - ry) / Math.max(ry, 0.01);
    if (dx * dx + dy * dy <= 1) return true;
  }
  return distToPolyline(pts, x, y, true) <= widthOf(o) / 2 + tol;
}

// ------------------------------------------------------------------ lines & arrows

export function linePoints(o: Obj): [P, P] {
  const p = Array.isArray(o.points) && o.points.length >= 2 ? o.points : [[o.x, o.y], [o.x + o.w, o.y + o.h]];
  return [p[0], p[p.length - 1]];
}

/** Arrowhead size (length of each barb) for a stroke width. */
export const arrowSize = (w: number) => Math.max(6, w * 4);

/** Open arrowhead polyline [barb, tip, barb] at `tip`, pointing away from `from`. */
export function arrowHead(tip: P, from: P, width: number): P[] {
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const L = arrowSize(width), spread = Math.PI / 6;
  return [
    [tip[0] - L * Math.cos(a - spread), tip[1] - L * Math.sin(a - spread)],
    [tip[0], tip[1]],
    [tip[0] - L * Math.cos(a + spread), tip[1] - L * Math.sin(a + spread)],
  ];
}

/** Every polyline a line object draws: the shaft and its arrowheads. */
export function linePolylines(o: Obj): P[][] {
  const [a, b] = linePoints(o);
  const w = widthOf(o);
  const out: P[][] = [[a, b]];
  if (o.startArrow) out.push(arrowHead(a, b, w));
  if (o.endArrow) out.push(arrowHead(b, a, w));
  return out;
}

export function lineBox(points: P[], width: number, arrows: boolean): Rect {
  return ext(extentOf(points), width / 2 + (arrows ? arrowSize(width) : 0) + 1);
}

export function hitLine(o: Obj, x: number, y: number, tol = 3): boolean {
  const w = widthOf(o);
  return linePolylines(o).some((pl) => pl.slice(1).some((p, i) => distToSegment(x, y, pl[i][0], pl[i][1], p[0], p[1]) <= w / 2 + tol));
}

/** Geometry box used for the saved annotation (/Rect and appearance BBox). */
export function drawBox(o: Obj): Rect {
  if (o.type === INK) return inkBox(inkStrokes(o), widthOf(o));
  if (o.type === LINE) return lineBox(linePoints(o), widthOf(o), !!(o.startArrow || o.endArrow));
  return { x: o.x, y: o.y, w: o.w, h: o.h };
}

/** Translate path commands (for drawing inside an element box). */
export function mapCmds(cmds: Cmd[], f: (x: number, y: number) => [number, number]): Cmd[] {
  return cmds.map((c) => {
    if (c[0] === 'Z') return c;
    const out: number[] = [];
    for (let i = 1; i < c.length; i += 2) out.push(...f(c[i] as number, c[i + 1] as number));
    return [c[0], ...out] as Cmd;
  });
}

/** Remove strokes touched by an eraser segment. Returns the remaining strokes, or null if unchanged. */
export function eraseStrokes(strokes: P[][], width: number, ax: number, ay: number, bx: number, by: number, radius: number): P[][] | null {
  const keep: P[][] = [];
  let changed = false;
  const reach = radius + (width * MAX_PRESSURE_FACTOR) / 2;
  for (const s of strokes) {
    let hit = false;
    for (let i = 0; i < s.length && !hit; i++) {
      const p = s[i], q = s[Math.min(i + 1, s.length - 1)];
      if (segSegDist(ax, ay, bx, by, p[0], p[1], q[0], q[1]) <= reach) hit = true;
    }
    if (hit) changed = true;
    else keep.push(s);
  }
  return changed ? keep : null;
}
