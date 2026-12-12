/**
 * Canvas helpers (DOM): build trimmed transparent PNGs for signatures, decode images, recolour ink.
 */
import { hexToRgb255 } from './format';
import { drawInk, inkBounds, type InkStroke } from './ink';
import { fitWithin, padRect, recolorPixels, removeWhiteBackground, trimBounds, type PixelRect } from './pixels';

/** Longest side of a generated signature PNG (pixels). High enough for print, small enough to store. */
export const MAX_SIG_PX = 1400;

export interface PngResult {
  url: string;
  w: number;
  h: number;
}

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const x = c.getContext('2d', { willReadFrequently: true } as any) as CanvasRenderingContext2D | null;
  if (!x) throw new Error('Canvas is not available');
  return x;
}

/** Crop a canvas to its visible pixels (plus a small margin) and encode it as PNG. Null when empty. */
export function trimCanvasToPng(c: HTMLCanvasElement, alphaMin = 8, margin = 2): PngResult | null {
  const x = ctx2d(c);
  const img = x.getImageData(0, 0, c.width, c.height);
  const b = trimBounds(img.data, c.width, c.height, alphaMin);
  return b ? cropCanvasToPng(c, b, margin) : null;
}

/** Decode an image URL (data:, blob:). */
export async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    // decode() rejects for some valid images in some engines; fall back to onload.
    if (!img.complete || !img.naturalWidth) {
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error('This image could not be read.'));
      });
    }
  }
  if (!img.naturalWidth || !img.naturalHeight) throw new Error('This image could not be read.');
  return img;
}

/** Draw an image into a canvas, scaled down so its longer side is at most `maxSide`. */
export function imageToCanvas(img: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width: number; height: number }, maxSide: number): HTMLCanvasElement {
  const w0 = (img as any).naturalWidth || img.width;
  const h0 = (img as any).naturalHeight || img.height;
  const f = fitWithin(w0, h0, maxSide);
  const c = makeCanvas(f.w, f.h);
  const x = ctx2d(c);
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, f.w, f.h);
  return c;
}

/**
 * Copy of `src` with its near-white background made transparent (when `removeBackground`),
 * plus the bounds of what is left. `bounds` is null when nothing visible remains.
 */
export function cleanImageCanvas(src: HTMLCanvasElement, opts: { removeBackground: boolean; threshold: number }) {
  const c = makeCanvas(src.width, src.height);
  const x = ctx2d(c);
  x.drawImage(src, 0, 0);
  const data = x.getImageData(0, 0, c.width, c.height);
  if (opts.removeBackground) {
    removeWhiteBackground(data.data, opts.threshold);
    x.putImageData(data, 0, 0);
  }
  const bounds = trimBounds(data.data, c.width, c.height, opts.removeBackground ? 24 : 8);
  return { canvas: c, bounds };
}

/** Crop a canvas to a rect (grown by `margin`) and encode it as PNG. */
export function cropCanvasToPng(c: HTMLCanvasElement, r: PixelRect, margin = 2): PngResult {
  const p = padRect(r, margin, c.width, c.height);
  const out = makeCanvas(p.w, p.h);
  ctx2d(out).drawImage(c, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h);
  const res = { url: out.toDataURL('image/png'), w: out.width, h: out.height };
  out.width = out.height = 0;
  return res;
}

/** Render pad strokes (CSS px) to a high-resolution trimmed PNG. */
export function inkToPng(strokes: InkStroke[], color: string): PngResult | null {
  const b = inkBounds(strokes);
  if (!b) return null;
  const k = Math.max(1, Math.min(4, MAX_SIG_PX / Math.max(b.w, b.h, 1)));
  const m = 2; // css px margin for anti-aliasing
  const c = makeCanvas((b.w + m * 2) * k, (b.h + m * 2) * k);
  const x = ctx2d(c);
  x.setTransform(k, 0, 0, k, (m - b.x) * k, (m - b.y) * k);
  drawInk(x, strokes, color);
  const res = trimCanvasToPng(c, 4, Math.ceil(k));
  c.width = c.height = 0;
  return res;
}

/** Render typed text in a script font to a trimmed PNG. Load the font first (document.fonts.load). */
export function textToSignaturePng(text: string, fontFamily: string, weight: number, color: string): PngResult | null {
  const t = text.trim();
  if (!t) return null;
  const probe = makeCanvas(8, 8);
  const px0 = 160;
  const font = (px: number) => `${weight} ${px}px ${fontFamily}`;
  let x = ctx2d(probe);
  x.font = font(px0);
  let m = x.measureText(t);
  let px = px0;
  const width0 = Math.max(m.width, (m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || 0));
  if (width0 > MAX_SIG_PX * 0.92) px = Math.max(48, Math.floor((px0 * MAX_SIG_PX * 0.92) / width0));
  x.font = font(px);
  m = x.measureText(t);
  const left = Math.max(0, m.actualBoundingBoxLeft || 0);
  const right = Math.max(m.width, m.actualBoundingBoxRight || m.width);
  const asc = Math.max(px * 0.9, m.actualBoundingBoxAscent || 0);
  const desc = Math.max(px * 0.35, m.actualBoundingBoxDescent || 0);
  const pad = Math.ceil(px * 0.25); // script swashes often overhang their metrics
  const c = makeCanvas(left + right + pad * 2, asc + desc + pad * 2);
  x = ctx2d(c);
  x.font = font(px);
  x.fillStyle = color;
  x.textBaseline = 'alphabetic';
  x.fillText(t, pad + left, pad + asc);
  const res = trimCanvasToPng(c, 6, 3);
  c.width = c.height = 0;
  return res;
}

const recolorCache = new Map<string, Promise<string>>();

/** A copy of a PNG/JPEG data URL with every visible pixel painted `hex` (alpha kept). Cached. */
export function recolorDataUrl(url: string, hex: string, cacheKey?: string): Promise<string> {
  const key = `${cacheKey || url.slice(0, 64) + url.length + url.slice(-32)}|${hex}`;
  let p = recolorCache.get(key);
  if (!p) {
    p = (async () => {
      const img = await loadImage(url);
      const c = makeCanvas(img.naturalWidth, img.naturalHeight);
      const x = ctx2d(c);
      x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height);
      recolorPixels(d.data, hexToRgb255(hex));
      x.putImageData(d, 0, 0);
      const out = c.toDataURL('image/png');
      c.width = c.height = 0;
      return out;
    })();
    p.catch(() => recolorCache.delete(key));
    recolorCache.set(key, p);
    if (recolorCache.size > 40) recolorCache.delete(recolorCache.keys().next().value as string);
  }
  return p;
}

/** Shared canvas for quick text measurement (null in environments without canvas). */
let measureCtx: CanvasRenderingContext2D | null | undefined;
export function measureTextWidth(text: string, cssFont: string): number | null {
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return null;
  measureCtx.font = cssFont;
  return measureCtx.measureText(text).width;
}

/**
 * One line of text rendered to a PNG (for characters the PDF standard fonts cannot encode).
 * `w/h` are in points; the image is one CSS line box tall so it lines up with the DOM rendering.
 */
export function textLineToPng(text: string, size: number, cssFamily: string, color: string, lineHeight: number, baseline: number): PngResult | null {
  const k = 4;
  const probe = makeCanvas(8, 8);
  const font = `${size * k}px ${cssFamily}`;
  let x = ctx2d(probe);
  x.font = font;
  const width = x.measureText(text).width;
  if (!(width > 0)) return null;
  const c = makeCanvas(Math.ceil(width) + 2 * k, Math.ceil(size * lineHeight * k));
  x = ctx2d(c);
  x.font = font;
  x.fillStyle = color;
  x.textBaseline = 'alphabetic';
  x.fillText(text, 0, baseline * size * k);
  const res = { url: c.toDataURL('image/png'), w: c.width / k, h: c.height / k };
  c.width = c.height = 0;
  return res;
}
