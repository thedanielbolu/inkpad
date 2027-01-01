/**
 * Comments feature: PDF output for sticky notes and stamps.
 *
 * Each object gets one appearance Form XObject built in a y-up box of the object's size (BBox
 * [0 0 w h]) whose /Matrix carries the source page rotation, so it looks upright exactly as in the
 * editor. Not flattening: the XObject becomes the annotation's /AP /N. Flattening: the same XObject
 * is painted into the page content, so a flattened comment is pixel-identical to the annotation.
 *
 * Notes:   /Text annotation (+ /Popup), replies as /Text with /IRT + /RT /R, resolved status as a
 *          hidden /State (Completed) /StateModel (Review) reply, as Acrobat writes them.
 * Stamps:  /Stamp annotation with /Name, /Contents and the appearance stream.
 */
import { PDFDict, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib';
import type { Obj } from '../../core/types';
import { drawFlat, emitThread, F_PRINT, formXObject, num as n, opacityOf, pdfDate as date, pdfText as text, rgb01, rgOp, safeId as pdfSafeId, type AnnotCtx } from './annot';
import { iconParts, pathToPdfOps, popupBox, roundRectD, stampLayout, winAnsiEncodable, type StampLayout } from './geometry';
import { notePalette } from './model';

export type CommentsExportCtx = AnnotCtx;
export { emitThread };

function opacityResources(op: number): { res: Record<string, any>; gs?: string } {
  if (op >= 1) return { res: {} };
  return { res: { ExtGState: { GS0: { Type: 'ExtGState', CA: op, ca: op } } }, gs: 'GS0' };
}

// ------------------------------------------------------------------ sticky notes

/** Content stream drawing a note icon into a w×h box (y up). */
export function noteAppearanceContent(o: Pick<Obj, 'w' | 'h'> & { icon?: string; color?: string }, gs?: string): string {
  const pal = notePalette(o.color || '#ffd43b');
  const out: string[] = ['q'];
  if (gs) out.push(`/${gs} gs`);
  out.push(`${n(o.w / 20)} 0 0 ${n(o.h / 20)} 0 0 cm`, '1 J 1 j');
  for (const part of iconParts(o.icon)) {
    const fill = part.fill && part.fill !== 'none' ? pal[part.fill] : null;
    const stroke = part.stroke && part.stroke !== 'none' ? pal[part.stroke] : null;
    if (!fill && !stroke) continue;
    if (fill) out.push(rgOp(fill));
    if (stroke) out.push(rgOp(stroke, true), `${n(part.width ?? 1)} w`);
    out.push(pathToPdfOps(part.d, 20), fill && stroke ? 'B' : fill ? 'f' : 'S');
  }
  out.push('Q');
  return out.join('\n');
}

export async function exportNote(o: Obj, ctx: CommentsExportCtx): Promise<void> {
  const { res, gs } = opacityResources(opacityOf(o));
  const { ref: ap, m } = formXObject(ctx, noteAppearanceContent(o, gs), o, res);
  if (ctx.flatten) {
    drawFlat(ctx, ap, m);
    return;
  }
  const rect = ctx.rectToPdf(o.x, o.y, o.w, o.h);
  const ref = ctx.addAnnotation({
    Subtype: 'Text',
    Rect: rect,
    Contents: text(o.text),
    T: text(o.author),
    Subj: text('Sticky Note'),
    Name: iconName(o.icon),
    C: rgb01(o.color),
    Open: false,
    F: F_PRINT,
    CA: opacityOf(o),
    M: date(o.modified ?? o.created),
    CreationDate: date(o.created),
    NM: PDFString.of(pdfSafeId(o.id)),
    AP: { N: ap },
  });
  const pb = popupBox(o, ctx.w, ctx.h);
  const popup = ctx.addAnnotation({
    Subtype: 'Popup',
    Rect: ctx.rectToPdf(pb.x, pb.y, pb.w, pb.h),
    Parent: ref,
    Open: false,
    F: F_PRINT,
  });
  (ctx.out.context.lookup(ref) as PDFDict).set(PDFName.of('Popup'), popup);
  emitThread(o, ctx, ref, rect);
}

function iconName(icon: unknown): string {
  return typeof icon === 'string' && ['Comment', 'Note', 'Key', 'Help', 'Insert', 'Paragraph', 'NewParagraph'].includes(icon) ? icon : 'Comment';
}


// ------------------------------------------------------------------ stamps

export interface StampLineDraw {
  /** Encoded text as a PDF hex string token ("<...>"), or null to draw `image` instead. */
  hex: string | null;
  /** XObject resource name of a pre-rendered line image (fallback for non-WinAnsi text). */
  image?: string;
}

/** Content stream of a text stamp (box w×h, y up). */
export function stampAppearanceContent(o: { w: number; h: number; color?: string }, layout: StampLayout, lines: StampLineDraw[], o2: { font?: string; tintGs?: string; gs?: string } = {}): string {
  const color = o.color || '#d1242f';
  const h = o.h;
  const b = layout.border;
  const border = pathToPdfOps(roundRectD(b.x, b.y, b.w, b.h, layout.radius), h);
  const out: string[] = [];
  if (o2.tintGs) out.push('q', `/${o2.tintGs} gs`, rgOp(color), border, 'f', 'Q');
  out.push('q');
  if (o2.gs) out.push(`/${o2.gs} gs`);
  out.push(rgOp(color, true), `${n(layout.strokeWidth)} w`, '1 j', border, 'S');
  layout.lines.forEach((ln, i) => {
    const d = lines[i];
    if (!d) return;
    const baseY = h - ln.baseline;
    if (d.hex) {
      out.push('BT', `/${o2.font || 'F1'} ${n(ln.size)} Tf`, `${n(ln.scaleX * 100)} Tz`, rgOp(color), `${n(ln.x)} ${n(baseY)} Td`, `${d.hex} Tj`, 'ET');
    } else if (d.image) {
      const ih = ln.size * 1.3;
      out.push('q', `${n(ln.width)} 0 0 ${n(ih)} ${n(ln.x)} ${n(baseY - ln.size * 0.3)} cm`, `/${d.image} Do`, 'Q');
    }
  });
  out.push('Q');
  return out.join('\n');
}

/** Render a line of text to a PNG data URL (browser only), used when a standard font cannot encode it. */
function lineToPng(s: string, size: number, color: string): string | null {
  try {
    if (typeof document === 'undefined') return null;
    const k = 4;
    const c = document.createElement('canvas');
    const x = c.getContext('2d');
    if (!x) return null;
    const font = `700 ${size * k}px Helvetica, Arial, "Liberation Sans", sans-serif`;
    x.font = font;
    const w = Math.ceil(x.measureText(s).width) + 2;
    c.width = Math.max(1, w);
    c.height = Math.max(1, Math.ceil(size * 1.3 * k));
    x.font = font;
    x.fillStyle = color;
    x.textBaseline = 'alphabetic';
    x.fillText(s, 1, size * k);
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** Text shown by a stamp, used for /Contents when it has no comment. */
export function stampText(o: Obj): string {
  return [o.label, o.sub].filter(Boolean).join(' — ');
}

export async function exportStamp(o: Obj, ctx: CommentsExportCtx): Promise<void> {
  const op = opacityOf(o);
  let content: string;
  const res: Record<string, any> = {};
  if (o.kind === 'image') {
    if (!o.asset) throw new Error('Stamp image is missing');
    const img = await ctx.image(o.asset);
    res.XObject = { Im0: img.ref };
    const { res: r2, gs } = opacityResources(op);
    Object.assign(res, r2);
    content = ['q', gs ? `/${gs} gs` : '', `${n(o.w)} 0 0 ${n(o.h)} 0 0 cm`, '/Im0 Do', 'Q'].filter(Boolean).join('\n');
  } else {
    const layout = stampLayout(String(o.label ?? ''), o.sub || undefined, o.w, o.h);
    const font = await ctx.font('helvetica', true);
    const draws: StampLineDraw[] = [];
    const xobjs: Record<string, PDFRef> = {};
    for (let i = 0; i < layout.lines.length; i++) {
      const ln = layout.lines[i];
      if (winAnsiEncodable(ln.text)) {
        draws.push({ hex: font.encodeText(ln.text).toString() });
        continue;
      }
      const png = lineToPng(ln.text, ln.size, o.color || '#d1242f');
      if (png) {
        const img = await ctx.image(png);
        const name = `L${i}`;
        xobjs[name] = img.ref;
        draws.push({ hex: null, image: name });
      } else {
        // No canvas (tests / workers): keep what the standard font can write.
        const safe = [...ln.text].map((ch) => (winAnsiEncodable(ch) ? ch : '?')).join('');
        draws.push({ hex: font.encodeText(safe).toString() });
      }
    }
    res.Font = { F1: font.ref };
    if (Object.keys(xobjs).length) res.XObject = xobjs;
    res.ExtGState = { GSt: { Type: 'ExtGState', ca: Math.round(0.08 * op * 1000) / 1000 } };
    if (op < 1) res.ExtGState.GS0 = { Type: 'ExtGState', CA: op, ca: op };
    content = stampAppearanceContent(o as any, layout, draws, { font: 'F1', tintGs: 'GSt', gs: op < 1 ? 'GS0' : undefined });
  }
  const { ref: ap, m } = formXObject(ctx, content, o, res);
  if (ctx.flatten) {
    drawFlat(ctx, ap, m);
    return;
  }
  const rect = ctx.rectToPdf(o.x, o.y, o.w, o.h);
  const ref = ctx.addAnnotation({
    Subtype: 'Stamp',
    Rect: rect,
    Name: String(o.stampName || 'Draft').replace(/[^\w]/g, '') || 'Draft',
    Contents: text(o.comment && String(o.comment).trim() ? o.comment : stampText(o)),
    T: text(o.author),
    Subj: text('Stamp'),
    C: o.kind === 'image' ? undefined : rgb01(o.color),
    CA: op,
    F: F_PRINT,
    M: date(o.modified ?? o.created),
    CreationDate: date(o.created),
    NM: PDFString.of(pdfSafeId(o.id)),
    AP: { N: ap },
  });
  emitThread(o, ctx, ref, rect);
}

// ------------------------------------------------------------------ other objects (best effort)

/** Decode a PDF text string object (PDFString / PDFHexString) or return ''. */
export function decodePdfText(v: unknown): string {
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return '';
}

/**
 * Attach comments/replies of objects owned by other features to the annotations those features
 * wrote, when they used the object id as /NM. Returns the ids of the matched objects.
 */
export function attachThreadsByName(objs: Obj[], ctx: CommentsExportCtx, skip: (ref: PDFRef, subtype: string) => boolean = () => false): Set<string> {
  const matched = new Set<string>();
  if (ctx.flatten || !objs.length) return matched;
  const annots = ctx.pdfPage.node.Annots();
  if (!annots) return matched;
  const byName = new Map<string, { ref: PDFRef; dict: PDFDict }>();
  for (let i = 0; i < annots.size(); i++) {
    const raw = annots.get(i);
    if (!(raw instanceof PDFRef)) continue;
    const dict = ctx.out.context.lookup(raw);
    if (!(dict instanceof PDFDict)) continue;
    const nm = decodePdfText(dict.get(PDFName.of('NM')));
    const subtype = dict.get(PDFName.of('Subtype'));
    if (nm && !skip(raw, subtype instanceof PDFName ? subtype.decodeText() : '')) byName.set(nm, { ref: raw, dict });
  }
  for (const o of objs) {
    const hit = byName.get(pdfSafeId(o.id)) || byName.get(o.id);
    if (!hit) continue;
    matched.add(o.id);
    const { ref, dict } = hit;
    if (o.comment && !decodePdfText(dict.get(PDFName.of('Contents')))) dict.set(PDFName.of('Contents'), text(o.comment));
    if (o.author && !dict.has(PDFName.of('T'))) dict.set(PDFName.of('T'), text(o.author));
    const r = dict.lookup(PDFName.of('Rect'));
    const rect = r && 'asArray' in (r as any) ? (r as any).asArray().map((x: any) => (typeof x?.asNumber === 'function' ? x.asNumber() : 0)) : ctx.rectToPdf(o.x, o.y, o.w, o.h);
    emitThread(o, ctx, ref, rect);
  }
  return matched;
}

