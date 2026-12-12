/**
 * Shared PDF output helpers for every comment-like object (notes, stamps, text markup, drawings).
 *
 * One appearance Form XObject is built per object in a y-up box (BBox [0 0 w h], origin at the
 * box's bottom-left as displayed). Its /Matrix carries the source page rotation, so it looks upright
 * exactly as in the editor on /Rotate 90/180/270 pages. Not flattening: it becomes the annotation's
 * /AP /N. Flattening: the very same XObject is painted into the page content, so a flattened comment
 * is identical to the annotation.
 */
import { PDFDict, PDFHexString, PDFName, PDFRef, PDFString, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import type { ExportCtx } from '../../core/export';
import type { Obj, Rect } from '../../core/types';
import { boxMatrix } from './geometry';
import { hexToRgb255 } from './model';

export const F_HIDDEN = 2;
export const F_PRINT = 4;

/** Fields of ExportCtx the comment writers use (tests build a light context). */
export type AnnotCtx = Pick<ExportCtx, 'out' | 'pdfPage' | 'flatten' | 'toPdf' | 'rectToPdf' | 'pointsToPdf' | 'addAnnotation' | 'font' | 'image' | 'w' | 'h'>;

/** Compact number for content streams. */
export const num = (v: number) => {
  if (!Number.isFinite(v)) return '0';
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};

export function rgb01(hex: string | undefined): [number, number, number] {
  return hexToRgb255(hex).map((v) => Math.round((v / 255) * 1000) / 1000) as [number, number, number];
}
export const rgOp = (hex: string, stroke = false) => `${rgb01(hex).map(num).join(' ')} ${stroke ? 'RG' : 'rg'}`;
export const pdfText = (s: string | undefined | null) => PDFHexString.fromText(String(s ?? ''));
export const pdfDate = (ts: number | undefined) => PDFString.fromDate(new Date(ts && Number.isFinite(ts) ? ts : Date.now()));
export const safeId = (id: string) => String(id).replace(/[^\w.:-]/g, '_');

export function opacityOf(o: Obj): number {
  return typeof o.opacity === 'number' && Number.isFinite(o.opacity) && o.opacity < 1 ? Math.max(0, o.opacity) : 1;
}

/** Maps display coordinates to the appearance box's local y-up space. */
export function localMapper(box: Rect) {
  return (x: number, y: number): [number, number] => [x - box.x, box.y + box.h - y];
}

/** Path construction operators for display-coordinate polylines, mapped into a box. */
export function polyOps(pts: number[][], map: (x: number, y: number) => [number, number], closed = false): string {
  if (!pts.length) return '';
  const out: string[] = [];
  pts.forEach((p, i) => {
    const [x, y] = map(p[0], p[1]);
    out.push(`${num(x)} ${num(y)} ${i ? 'l' : 'm'}`);
  });
  if (closed) out.push('h');
  return out.join('\n');
}

/** Register a Form XObject for an appearance. */
export function formXObject(ctx: AnnotCtx, content: string, box: Rect, resources: Record<string, any> = {}, group = false): { ref: PDFRef; m: number[] } {
  const m = boxMatrix(ctx.toPdf, box.x, box.y, box.w, box.h);
  const dict: Record<string, any> = {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, num(Math.max(0.01, box.w)), num(Math.max(0.01, box.h))].map(Number),
    Matrix: [m[0], m[1], m[2], m[3], 0, 0],
    Resources: resources,
  };
  if (group) dict.Group = { Type: 'Group', S: 'Transparency' };
  return { ref: ctx.out.context.register(ctx.out.context.flateStream(content, dict)), m };
}

/** Paint an appearance XObject into the page content (flattening). */
export function drawFlat(ctx: AnnotCtx, ap: PDFRef, m: number[]) {
  const key = ctx.pdfPage.node.newXObject('Cmt', ap);
  ctx.pdfPage.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, m[4], m[5]), drawObject(key), popGraphicsState());
}

/**
 * Wrap full-opacity drawing so the whole object is composited once at `opacity` (overlapping strokes
 * do not darken), like the editor's CSS group opacity. `blend` sets a blend mode (e.g. Multiply).
 */
export function groupContent(ctx: AnnotCtx, inner: string, box: Rect, innerRes: Record<string, any>, opacity: number, blend?: string): { content: string; resources: Record<string, any> } {
  if (opacity >= 1 && !blend) return { content: inner, resources: innerRes };
  const gs: Record<string, any> = { Type: 'ExtGState', CA: opacity, ca: opacity };
  if (blend) gs.BM = blend;
  // The inner group is drawn in the same local space: identity matrix, same BBox.
  const dict: Record<string, any> = {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, Math.max(0.01, box.w), Math.max(0.01, box.h)],
    Resources: innerRes,
    Group: { Type: 'Group', S: 'Transparency' },
  };
  const ref = ctx.out.context.register(ctx.out.context.flateStream(inner, dict));
  return { content: 'q\n/GS0 gs\n/G0 Do\nQ', resources: { ExtGState: { GS0: gs }, XObject: { G0: ref } } };
}

/** Common markup-annotation entries: /T /Contents /NM /M /CreationDate /F /C /CA. */
export function commonEntries(o: Obj, color: string | undefined, contents?: string): Record<string, any> {
  const op = opacityOf(o);
  const c = color && /^#[0-9a-f]{3,8}$/i.test(color) ? rgb01(color) : undefined;
  return {
    T: pdfText(o.author || ''),
    Contents: pdfText(contents ?? o.comment ?? ''),
    NM: PDFString.of(safeId(o.id)),
    M: pdfDate(o.modified ?? o.created),
    CreationDate: pdfDate(o.created),
    F: F_PRINT,
    C: c,
    CA: op,
  };
}

/**
 * Emit an object: either paint its appearance into the page (flatten) or add an annotation with
 * that appearance plus the common entries and its reply thread. Returns the annotation ref.
 */
export function emitObject(
  ctx: AnnotCtx,
  o: Obj,
  a: { box: Rect; content: string; resources?: Record<string, any>; color?: string; contents?: string; dict: Record<string, any> },
): PDFRef | null {
  const { ref, m } = formXObject(ctx, a.content, a.box, a.resources || {});
  if (ctx.flatten) {
    drawFlat(ctx, ref, m);
    return null;
  }
  const rect = ctx.rectToPdf(a.box.x, a.box.y, a.box.w, a.box.h);
  const annot = ctx.addAnnotation({ ...commonEntries(o, a.color, a.contents), Rect: rect, ...a.dict, AP: { N: ref } });
  emitThread(o, ctx, annot, rect);
  return annot;
}

/**
 * Replies (/IRT + /RT /R) and the resolved status (hidden /State Completed /StateModel Review
 * reply) as separate /Text annotations attached to `parent`, as Acrobat writes them.
 */
export function emitThread(o: Obj, ctx: AnnotCtx, parent: PDFRef, rect: number[]) {
  const color = typeof o.color === 'string' && /^#[0-9a-f]{3,6}$/i.test(o.color) ? rgb01(o.color) : undefined;
  for (const r of Array.isArray(o.replies) ? o.replies : []) {
    if (!r || typeof r.text !== 'string') continue;
    ctx.addAnnotation({
      Subtype: 'Text',
      Rect: rect,
      Contents: pdfText(r.text),
      T: pdfText(r.author),
      Subj: pdfText('Reply'),
      IRT: parent,
      RT: 'R',
      Name: 'Comment',
      C: color,
      Open: false,
      F: F_PRINT,
      M: pdfDate(r.created),
      CreationDate: pdfDate(r.created),
      NM: PDFString.of(safeId(`${o.id}-${r.id}`)),
    });
  }
  if (o.status === 'resolved') {
    const by = o.statusBy || o.author || '';
    ctx.addAnnotation({
      Subtype: 'Text',
      Rect: rect,
      Contents: pdfText(`Completed set by ${by}`.trim()),
      T: pdfText(by),
      IRT: parent,
      RT: 'R',
      State: PDFString.of('Completed'),
      StateModel: PDFString.of('Review'),
      Name: 'Comment',
      Open: false,
      F: F_HIDDEN | F_PRINT,
      M: pdfDate(o.statusAt),
      CreationDate: pdfDate(o.statusAt),
      NM: PDFString.of(safeId(`${o.id}-state`)),
    });
  }
}

/** Set an entry on an annotation dictionary after creation. */
export function setEntry(ctx: AnnotCtx, ref: PDFRef, key: string, value: any) {
  (ctx.out.context.lookup(ref) as PDFDict).set(PDFName.of(key), ctx.out.context.obj(value));
}
