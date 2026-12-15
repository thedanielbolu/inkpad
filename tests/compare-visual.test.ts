import { describe, expect, it } from 'vitest';
import { diffPixels, paintMask, regionsFromMask, type Pixels } from '../src/features/compare/visual';

/** White image with optional black boxes. */
function img(width: number, height: number, boxes: [number, number, number, number, number?][] = []): Pixels {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [x0, y0, w, h, v = 0] of boxes) {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
  return { data, width, height };
}

describe('compare: visual difference', () => {
  it('finds no difference in equal images and ignores faint anti-aliasing', () => {
    expect(diffPixels(img(40, 30, [[5, 5, 10, 10]]), img(40, 30, [[5, 5, 10, 10]])).count).toBe(0);
    expect(diffPixels(img(40, 30, [[5, 5, 10, 10, 230]]), img(40, 30)).count).toBe(0);
  });

  it('marks differing pixels and groups them into areas', () => {
    const d = diffPixels(img(100, 100, [[10, 10, 8, 8]]), img(100, 100, [[70, 60, 10, 4]]));
    expect(d.count).toBe(64 + 40);
    const regions = regionsFromMask(d, { cell: 4, reach: 1, minPixels: 1 });
    expect(regions).toEqual([
      { x: 8, y: 8, w: 12, h: 12 },
      { x: 68, y: 60, w: 12, h: 4 },
    ]);
    const out = new Uint8ClampedArray(100 * 100 * 4);
    paintMask(d, out);
    const at = (x: number, y: number) => Array.from(out.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4));
    expect(at(12, 12)).toEqual([255, 0, 255, 255]);
    expect(at(50, 50)).toEqual([0, 0, 0, 0]);
  });

  it('handles different page sizes: extra blank area is equal, extra ink differs', () => {
    const small = img(20, 20);
    const bigBlank = img(30, 40);
    const d1 = diffPixels(small, bigBlank);
    expect([d1.width, d1.height, d1.count]).toEqual([30, 40, 0]);
    const bigInk = img(30, 40, [[22, 30, 4, 4]]);
    expect(diffPixels(small, bigInk).count).toBe(16);
    expect(diffPixels(null, bigInk).count).toBe(16);
  });

  it('coarsens the grid when there are too many areas', () => {
    const boxes: [number, number, number, number][] = [];
    for (let i = 0; i < 10; i++) boxes.push([i * 20, 0, 2, 2]);
    const d = diffPixels(img(200, 10, boxes), img(200, 10));
    expect(regionsFromMask(d, { cell: 4, reach: 0, minPixels: 1, maxRegions: 50 })).toHaveLength(10);
    expect(regionsFromMask(d, { cell: 4, reach: 0, minPixels: 1, maxRegions: 3 }).length).toBeLessThanOrEqual(3);
  });
});
