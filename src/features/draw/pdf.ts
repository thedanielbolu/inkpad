/**
 * Drawing PDF output: /Ink, /Square, /Circle and /Line (with /LE OpenArrow) annotations, each with an
 * /AP appearance built from the same geometry the editor draws. The whole object is composited once
 * at its opacity (a transparency group), like the editor's CSS group opacity. Flattened: the same
 * appearance is painted into the page content.
 */
import type { Obj } from '../../core/types';
import { emitObject, groupContent, localMapper, num, opacityOf, pdfText, polyOps, rgb01, rgOp, type AnnotCtx } from '../comments/annot';
import type { Cmd } from './geom';
import { colorOf, dashArray, drawBox, fillOf, inkOutlines, inkStrokes, INK, LINE, linePoints, linePolylines, shapeCmds, widthOf } from './model';

/** PDF path operators for path commands in display coordinates. */
export function cmdsToPdfOps(cmds: Cmd[], map: (x: number, y: number) => [number, number]): string {
  const out: string[] = [];
  for (const c of cmds) {
    if (c[0] === 'Z') {
      out.push('h');
      continue;
    }
    const pts: string[] = [];
    for (let i = 1; i < c.length; i += 2) pts.push(map(c[i] as number, c[i + 1] as number).map(num).join(' '));
    out.push(`${pts.join(' ')} ${c[0] === 'M' ? 'm' : c[0] === 'L' ? 'l' : 'c'}`);
  }
  return out.join('\n');
}

const dashOp = (d: number[] | null) => (d ? `[${d.map(num).join(' ')}] 0 d` : '[] 0 d');

function borderStyle(o: Obj) {
  const w = widthOf(o);
  const d = dashArray(o.dash, w);
  return d ? { Type: 'Border', W: w, S: 'D', D: d } : { Type: 'Border', W: w, S: 'S' };
}

export function exportDrawing(o: Obj, ctx: AnnotCtx) {
  const box = drawBox(o);
  if (!(box.w > 0) || !(box.h > 0)) return;
  const map = localMapper(box);
  const color = colorOf(o.color);
  const w = widthOf(o);
  const ops: string[] = [];
  const dict: Record<string, any> = { BS: borderStyle(o) };
  if (o.type === INK) {
    const strokes = inkStrokes(o);
    if (!strokes.length) return;
    ops.push(rgOp(color));
    for (const outline of inkOutlines(strokes, w)) ops.push(polyOps(outline, map, true), 'f');
    dict.Subtype = 'Ink';
    dict.InkList = strokes.map((s) => ctx.pointsToPdf(s));
    dict.Subj = pdfText('Pencil');
    dict.BS = { Type: 'Border', W: w, S: 'S' };
  } else if (o.type === LINE) {
    const [a, b] = linePoints(o);
    ops.push(rgOp(color, true), `${num(w)} w`, '0 J 1 j', dashOp(dashArray(o.dash, w)));
    const lines = linePolylines(o);
    ops.push(polyOps(lines[0], map), 'S');
    if (lines.length > 1) {
      // Arrowheads are always solid.
      ops.push('[] 0 d');
      for (const pl of lines.slice(1)) ops.push(polyOps(pl, map), 'S');
    }
    dict.Subtype = 'Line';
    dict.L = ctx.pointsToPdf([a, b]);
    dict.LE = [o.startArrow ? 'OpenArrow' : 'None', o.endArrow ? 'OpenArrow' : 'None'];
    dict.Subj = pdfText(o.startArrow || o.endArrow ? 'Arrow' : 'Line');
  } else {
    const fill = fillOf(o.fill);
    const path = cmdsToPdfOps(shapeCmds(o), map);
    if (fill) ops.push(rgOp(fill));
    ops.push(rgOp(color, true), `${num(w)} w`, '0 J 0 j', dashOp(dashArray(o.dash, w)), path, fill ? 'B' : 'S');
    dict.Subtype = o.kind === 'ellipse' ? 'Circle' : 'Square';
    dict.Subj = pdfText(o.kind === 'ellipse' ? 'Oval' : 'Rectangle');
    if (fill) dict.IC = rgb01(fill);
  }
  const g = groupContent(ctx, ops.join('\n'), box, {}, opacityOf(o));
  emitObject(ctx, o, { box, content: g.content, resources: g.resources, color, dict });
}
