/**
 * Text markup PDF output: /Highlight /Underline /StrikeOut /Squiggly annotations with /QuadPoints
 * (TL, TR, BL, BR per line, as Acrobat writes them) and an /AP appearance drawn from the same
 * geometry as the editor. Highlights use the Multiply blend mode. Flattened: the same appearance is
 * painted into the page.
 */
import type { Obj } from '../../core/types';
import { emitObject, groupContent, localMapper, num, opacityOf, pdfText, polyOps, rgOp, type AnnotCtx } from '../comments/annot';
import { lineWidthFor, markupPolylines, unionOf } from './geom';
import { DEFAULT_COLOR, kindOf, PDF_SUBTYPE, sanitizeColor } from './model';

/** QuadPoints for line boxes in display coordinates: TL, TR, BL, BR each. */
export function quadPoints(ctx: Pick<AnnotCtx, 'pointsToPdf'>, rects: { x: number; y: number; w: number; h: number }[]): number[] {
  return rects.flatMap((r) => ctx.pointsToPdf([[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]));
}

export function exportMarkup(o: Obj, ctx: AnnotCtx) {
  const kind = kindOf(o);
  const rects = (Array.isArray(o.rects) ? o.rects : []).filter((r: any) => r && r.w > 0 && r.h > 0);
  if (!rects.length) return;
  const color = sanitizeColor(o.color, DEFAULT_COLOR[kind]);
  const u = unionOf(rects);
  const pad = 1;
  const box = { x: u.x - pad, y: u.y - pad, w: u.w + 2 * pad, h: u.h + 2 * pad };
  const map = localMapper(box);
  const ops: string[] = [];
  if (kind === 'highlight') {
    ops.push(rgOp(color));
    for (const r of rects) {
      const [lx, ly] = map(r.x, r.y + r.h);
      ops.push(`${num(lx)} ${num(ly)} ${num(r.w)} ${num(r.h)} re`);
    }
    ops.push('f');
  } else {
    ops.push(rgOp(color, true), '0 J 0 j');
    for (const r of rects) {
      ops.push(`${num(lineWidthFor(r))} w`);
      for (const pl of markupPolylines(kind, r)) ops.push(polyOps(pl, map), 'S');
    }
  }
  const g = groupContent(ctx, ops.join('\n'), box, {}, opacityOf(o), kind === 'highlight' ? 'Multiply' : undefined);
  emitObject(ctx, o, {
    box,
    content: g.content,
    resources: g.resources,
    color,
    contents: o.comment ? String(o.comment) : '',
    dict: {
      Subtype: PDF_SUBTYPE[kind],
      QuadPoints: quadPoints(ctx, rects),
      Subj: pdfText(o.area ? 'Area Highlight' : PDF_SUBTYPE[kind]),
    },
  });
}
