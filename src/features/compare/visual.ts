/**
 * Visual compare: pixel difference of two renderings at the same scale, and grouping of the differing
 * pixels into a few rectangular areas. Pure functions over RGBA buffers (no DOM), so they are testable.
 */
import type { Rect } from '../../core/types';

export interface Pixels {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface PixelDiff {
  /** 1 where the pixel differs. Size width × height (the union of both images, top-left aligned). */
  mask: Uint8Array;
  width: number;
  height: number;
  /** Number of differing pixels. */
  count: number;
}

/** Default per-channel difference (0–255) below which pixels count as equal (absorbs anti-aliasing). */
export const DEFAULT_THRESHOLD = 48;

/**
 * Compare two images aligned at their top-left corners. Where only one image has pixels (different page
 * sizes), a pixel differs when it is not near-white.
 */
export function diffPixels(a: Pixels | null, b: Pixels | null, threshold = DEFAULT_THRESHOLD): PixelDiff {
  const width = Math.max(a?.width ?? 0, b?.width ?? 0);
  const height = Math.max(a?.height ?? 0, b?.height ?? 0);
  const mask = new Uint8Array(width * height);
  let count = 0;
  const ink = (d: Pixels['data'], i: number) => 255 - Math.min(d[i], d[i + 1], d[i + 2]) > threshold;
  for (let y = 0; y < height; y++) {
    const inA = !!a && y < a.height;
    const inB = !!b && y < b.height;
    for (let x = 0; x < width; x++) {
      const hasA = inA && x < a!.width;
      const hasB = inB && x < b!.width;
      let diff: boolean;
      if (hasA && hasB) {
        const ia = (y * a!.width + x) * 4;
        const ib = (y * b!.width + x) * 4;
        const da = a!.data;
        const db = b!.data;
        diff = Math.abs(da[ia] - db[ib]) > threshold || Math.abs(da[ia + 1] - db[ib + 1]) > threshold || Math.abs(da[ia + 2] - db[ib + 2]) > threshold;
      } else if (hasA) diff = ink(a!.data, (y * a!.width + x) * 4);
      else if (hasB) diff = ink(b!.data, (y * b!.width + x) * 4);
      else diff = false;
      if (diff) {
        mask[y * width + x] = 1;
        count++;
      }
    }
  }
  return { mask, width, height, count };
}

/** Paint the mask into an RGBA buffer of the same size (differences opaque, the rest transparent). */
export function paintMask(diff: PixelDiff, out: Uint8ClampedArray, rgb: [number, number, number] = [255, 0, 255]) {
  const { mask } = diff;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const o = i * 4;
    out[o] = rgb[0];
    out[o + 1] = rgb[1];
    out[o + 2] = rgb[2];
    out[o + 3] = 255;
  }
}

/**
 * Group differing pixels into rectangles (pixel units): the mask is bucketed into cells, cells with at
 * least `minPixels` differences are joined with neighbours up to `reach` cells apart, and each group's
 * bounding box becomes one area. The cell size doubles until there are at most `maxRegions` areas.
 */
export function regionsFromMask(diff: PixelDiff, o: { cell?: number; minPixels?: number; reach?: number; maxRegions?: number } = {}): Rect[] {
  let cell = o.cell ?? 8;
  const minPixels = o.minPixels ?? 3;
  const reach = o.reach ?? 2;
  const maxRegions = o.maxRegions ?? 40;
  const { mask, width, height } = diff;
  if (!width || !height) return [];
  for (;;) {
    const gw = Math.ceil(width / cell);
    const gh = Math.ceil(height / cell);
    const counts = new Uint32Array(gw * gh);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const gy = ((y / cell) | 0) * gw;
      for (let x = 0; x < width; x++) if (mask[row + x]) counts[gy + ((x / cell) | 0)]++;
    }
    const seen = new Uint8Array(gw * gh);
    const rects: Rect[] = [];
    const stack: number[] = [];
    for (let start = 0; start < counts.length; start++) {
      if (seen[start] || counts[start] < minPixels) continue;
      let x0 = gw, y0 = gh, x1 = -1, y1 = -1;
      seen[start] = 1;
      stack.push(start);
      while (stack.length) {
        const c = stack.pop()!;
        const cx = c % gw;
        const cy = (c / gw) | 0;
        if (cx < x0) x0 = cx;
        if (cy < y0) y0 = cy;
        if (cx > x1) x1 = cx;
        if (cy > y1) y1 = cy;
        for (let dy = -reach; dy <= reach; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= gh) continue;
          for (let dx = -reach; dx <= reach; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= gw) continue;
            const n = ny * gw + nx;
            if (!seen[n] && counts[n] >= minPixels) {
              seen[n] = 1;
              stack.push(n);
            }
          }
        }
      }
      const x = x0 * cell;
      const y = y0 * cell;
      rects.push({ x, y, w: Math.min(width, (x1 + 1) * cell) - x, h: Math.min(height, (y1 + 1) * cell) - y });
    }
    if (rects.length <= maxRegions || cell >= Math.max(width, height)) {
      return rects.sort((p, q) => p.y - q.y || p.x - q.x);
    }
    cell *= 2;
  }
}
