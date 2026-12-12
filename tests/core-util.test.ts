import { describe, expect, it } from 'vitest';
import { parsePageRanges, rectFromPoints, hexToRgb01 } from '../src/core/util';

describe('util', () => {
  it('parses page ranges', () => {
    expect(parsePageRanges('1-3, 5', 10)).toEqual([0, 1, 2, 4]);
    expect(parsePageRanges('8-', 10)).toEqual([7, 8, 9]);
    expect(parsePageRanges('', 3)).toEqual([0, 1, 2]);
    expect(parsePageRanges('0', 3)).toBeNull();
    expect(parsePageRanges('abc', 3)).toBeNull();
  });
  it('normalises rects and colours', () => {
    expect(rectFromPoints(10, 10, 0, 5)).toEqual({ x: 0, y: 5, w: 10, h: 5 });
    expect(hexToRgb01('#ff0000')).toEqual([1, 0, 0]);
  });
});
