/** Draw decoration items into the output PDF (export `decoratePage`). */
import { degrees } from 'pdf-lib';
import { type ExportCtx, baselineRatio } from '../../core/export';
import type { Rect } from '../../core/types';
import { type Frame, clampCrop, rotateVec, viewedToDisplay } from './geometry';
import { type DrawItem, LH, fontCss, measureText } from './model';

/**
 * Placement of a viewed-frame box in PDF space: `at(lx, ly)` maps a point given relative to the
 * box centre (unrotated box axes, y down) and `angle` is the PDF rotation (degrees, CCW) of the
 * box's x axis. Works for any source /Rotate and user rotation because it composes the frame
 * mapping with the page's own display -> PDF transform.
 */
export function placement(toPdf: ExportCtx['toPdf'], f: Frame, it: Pick<DrawItem, 'cx' | 'cy' | 'angle'>) {
  const map = (u: number, v: number) => {
    const d = viewedToDisplay(f, u, v);
    return toPdf(d.x, d.y);
  };
  const at = (lx: number, ly: number) => {
    const r = rotateVec(lx, ly, it.angle);
    return map(it.cx + r.x, it.cy + r.y);
  };
  const dir = rotateVec(1, 0, it.angle);
  const p0 = map(it.cx, it.cy), p1 = map(it.cx + dir.x, it.cy + dir.y);
  const angle = (Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI;
  return { at, angle: Math.round(angle * 1e6) / 1e6 };
}

/** One line of text rendered to a PNG (for characters the standard fonts cannot encode). */
function textPng(text: string, it: DrawItem & { kind: 'text' }) {
  const k = 4;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(it.w * k));
  c.height = Math.max(1, Math.ceil(it.h * k));
  const x = c.getContext('2d')!;
  x.font = `${it.bold ? '700 ' : ''}${it.size * k}px ${fontCss(it.family)}`;
  x.fillStyle = it.color;
  x.textBaseline = 'alphabetic';
  x.fillText(text, 0, baselineRatio(it.family, LH, it.bold) * it.size * k);
  return c.toDataURL('image/png');
}

export async function drawItems(ctx: ExportCtx, f: Frame, items: DrawItem[]) {
  const page = ctx.pdfPage;
  for (const it of items) {
    const { at, angle } = placement(ctx.toPdf, f, it);
    if (it.kind === 'text') {
      if (measureText(it.text, it.family, it.bold, it.size).encodable) {
        const font = await ctx.font(it.family, it.bold);
        const b = at(-it.w / 2, -it.h / 2 + baselineRatio(it.family, LH, it.bold) * it.size);
        page.drawText(it.text, { x: b.x, y: b.y, size: it.size, font, color: ctx.color(it.color), opacity: it.opacity, rotate: degrees(angle) });
      } else {
        const img = await ctx.image(textPng(it.text, it));
        const b = at(-it.w / 2, it.h / 2);
        page.drawImage(img, { x: b.x, y: b.y, width: it.w, height: it.h, opacity: it.opacity, rotate: degrees(angle) });
      }
    } else {
      const img = await ctx.image(it.asset);
      const b = at(-it.w / 2, it.h / 2);
      page.drawImage(img, { x: b.x, y: b.y, width: it.w, height: it.h, opacity: it.opacity, rotate: degrees(angle) });
    }
  }
}

/** Set the page's CropBox and TrimBox to a display-coordinate crop. Returns the PDF box. */
export function applyCrop(ctx: Pick<ExportCtx, 'rectToPdf' | 'pdfPage' | 'w' | 'h'>, crop: Rect | undefined | null) {
  if (!crop) return null;
  const r = clampCrop(crop, ctx.w, ctx.h);
  if (!r) return null;
  const [x0, y0, x1, y1] = ctx.rectToPdf(r.x, r.y, r.w, r.h);
  ctx.pdfPage.setCropBox(x0, y0, x1 - x0, y1 - y0);
  ctx.pdfPage.setTrimBox(x0, y0, x1 - x0, y1 - y0);
  return [x0, y0, x1, y1] as const;
}
