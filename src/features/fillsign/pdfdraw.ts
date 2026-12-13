/**
 * PDF drawing helpers for content that is rotated inside its page (see geometry.ts `rot`).
 * They build on ExportCtx (display coordinates in, PDF user space out) and only add the extra rotation.
 */
import { LineJoinStyle, degrees, popGraphicsState, pushGraphicsState, setLineJoin, type PDFFont, type PDFImage } from 'pdf-lib';
import type { ExportCtx, FontFamily } from '../../core/export';
import { anchorToDisplay, contentSize, contentToDisplay, type Box, type Pt, type Rot } from './geometry';

/** pdf-lib rotation (counter-clockwise degrees) for content rotated clockwise by `rot` on screen. */
export function pdfAngle(ctx: Pick<ExportCtx, 'rotate'>, rot: Rot): number {
  return (((ctx.rotate.angle - rot) % 360) + 360) % 360;
}

/** Draw an image filling `box`, its content rotated clockwise by `rot` about the box centre. */
export function drawImageInBox(ctx: ExportCtx, img: PDFImage, box: Box, rot: Rot, opacity = 1) {
  if (!rot) {
    ctx.drawImage(img, box.x, box.y, box.w, box.h, { opacity });
    return;
  }
  const c = contentSize(box, rot);
  // pdf-lib anchors images at their bottom-left corner and rotates about it.
  const bl = contentToDisplay(box, rot, 0, c.h);
  const p = ctx.toPdf(bl.x, bl.y);
  ctx.pdfPage.drawImage(img, { x: p.x, y: p.y, width: c.w, height: c.h, rotate: degrees(pdfAngle(ctx, rot)), opacity });
}

/** Run drawing calls with round line joins (pdf-lib's path API has no join option). */
export function withRoundJoins(ctx: ExportCtx, fn: () => void) {
  ctx.pdfPage.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
  try {
    fn();
  } finally {
    ctx.pdfPage.pushOperators(popGraphicsState());
  }
}

export interface RotatedTextOptions {
  /** Content origin (top-left of the unrotated text box) on the page. */
  anchor: Pt;
  rot: Rot;
  size: number;
  family: FontFamily;
  color: string;
  opacity?: number;
  lineHeight: number;
  padding: number;
  /** Baseline offset from the top of a line box as a fraction of the font size (core `baselineRatio`). */
  ratio: number;
  /** Renders a line the standard fonts cannot encode to a PNG (height = one line box). */
  rasterLine?: (line: string) => { url: string; w: number; h: number } | null;
}

/**
 * Multi-line text rotated by `rot` around its anchor, using the same box model as ExportCtx.drawText
 * (padding, CSS line height, baseline ratio) so it lands exactly where the editor showed it.
 */
export async function drawRotatedText(ctx: ExportCtx, text: string, o: RotatedTextOptions) {
  const font: PDFFont = await ctx.font(o.family);
  const angle = degrees(pdfAngle(ctx, o.rot));
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const top = o.padding + i * o.size * o.lineHeight;
    let encodable = true;
    try {
      font.encodeText(line);
    } catch {
      encodable = false;
    }
    if (encodable) {
      const b = anchorToDisplay(o.anchor, o.rot, o.padding, top + o.ratio * o.size);
      const p = ctx.toPdf(b.x, b.y);
      ctx.pdfPage.drawText(line, { x: p.x, y: p.y, size: o.size, font, color: ctx.color(o.color), opacity: o.opacity ?? 1, rotate: angle });
    } else {
      const png = o.rasterLine?.(line);
      if (!png) continue;
      const img = await ctx.image(png.url);
      const bl = anchorToDisplay(o.anchor, o.rot, o.padding, top + png.h);
      const p = ctx.toPdf(bl.x, bl.y);
      ctx.pdfPage.drawImage(img, { x: p.x, y: p.y, width: png.w, height: png.h, opacity: o.opacity ?? 1, rotate: angle });
    }
  }
}
