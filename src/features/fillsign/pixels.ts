/**
 * Pure pixel operations on RGBA buffers (ImageData.data layout). No DOM, so they are unit-testable.
 */

export type Pixels = Uint8ClampedArray | Uint8Array;

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Bounding box of the pixels whose alpha is at least `alphaMin`. Null when the image is empty.
 */
export function trimBounds(data: Pixels, w: number, h: number, alphaMin = 8): PixelRect | null {
  if (w <= 0 || h <= 0 || data.length < w * h * 4) return null;
  const rowHas = (y: number) => {
    let i = y * w * 4 + 3;
    for (let x = 0; x < w; x++, i += 4) if (data[i] >= alphaMin) return true;
    return false;
  };
  let top = 0;
  while (top < h && !rowHas(top)) top++;
  if (top === h) return null;
  let bottom = h - 1;
  while (bottom > top && !rowHas(bottom)) bottom--;
  const colHas = (x: number) => {
    for (let y = top; y <= bottom; y++) if (data[(y * w + x) * 4 + 3] >= alphaMin) return true;
    return false;
  };
  let left = 0;
  while (left < w && !colHas(left)) left++;
  let right = w - 1;
  while (right > left && !colHas(right)) right--;
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** Grow a rect by `pad` pixels, staying inside a w × h image. */
export function padRect(r: PixelRect, pad: number, w: number, h: number): PixelRect {
  const x = Math.max(0, r.x - pad);
  const y = Math.max(0, r.y - pad);
  return { x, y, w: Math.min(w, r.x + r.w + pad) - x, h: Math.min(h, r.y + r.h + pad) - y };
}

/**
 * Make a near-white background transparent ("colour to alpha" against white), in place.
 *
 * `threshold` (1..255): every pixel at least this light becomes fully transparent; darker pixels keep
 * an alpha proportional to how dark they are, with their colour un-blended from white so anti-aliased
 * ink edges stay clean. Very faint leftovers (noise, paper texture) are dropped.
 */
export function removeWhiteBackground(data: Pixels, threshold: number): void {
  const t = Math.min(255, Math.max(1, threshold));
  const k = 255 / t;
  for (let i = 0; i < data.length; i += 4) {
    const a0 = data[i + 3];
    if (!a0) continue;
    const r = Math.min(255, data[i] * k);
    const g = Math.min(255, data[i + 1] * k);
    const b = Math.min(255, data[i + 2] * k);
    const dark = Math.max(255 - r, 255 - g, 255 - b);
    if (dark <= 0) {
      data[i + 3] = 0;
      continue;
    }
    const ac = dark / 255;
    const alpha = Math.round(Math.min(1, ac * 1.25) * a0);
    if (alpha < 20) {
      data[i + 3] = 0;
      continue;
    }
    data[i] = clampByte(255 - (255 - r) / ac);
    data[i + 1] = clampByte(255 - (255 - g) / ac);
    data[i + 2] = clampByte(255 - (255 - b) / ac);
    data[i + 3] = alpha;
  }
}

/** Replace every pixel's colour, keeping its alpha (ink recolouring). In place. */
export function recolorPixels(data: Pixels, rgb: [number, number, number]): void {
  const [r, g, b] = rgb;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

/** Scale (w,h) down so the longer side is at most `max` (never up). */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number; scale: number } {
  const scale = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}

const clampByte = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));
