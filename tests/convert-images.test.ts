import { describe, expect, it } from 'vitest';
import { MAX_AREA, MAX_SIDE, crc32, imageFileName, imagePlacement, jpegOrientation, jpegSize, safeScale, setImageDpi, stripJpegApp1 } from '../src/features/convert/imagepage';
import { printCss } from '../src/features/convert/printcss';

/** Minimal JPEG: SOI, optional EXIF APP1 with an orientation tag, SOF0, EOI. */
function jpeg(w: number, h: number, orientation?: number, littleEndian = false): Uint8Array {
  const parts: number[] = [0xff, 0xd8];
  if (orientation) {
    const u16 = (v: number) => (littleEndian ? [v & 255, v >> 8] : [v >> 8, v & 255]);
    const u32 = (v: number) => (littleEndian ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
    const tiff = [...(littleEndian ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
    const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const len = payload.length + 2;
    parts.push(0xff, 0xe1, len >> 8, len & 255, ...payload);
  }
  parts.push(0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  parts.push(0xff, 0xd9);
  return new Uint8Array(parts);
}

describe('convert: image page sizing', () => {
  it('fits the page to a small image at 96 dpi', () => {
    expect(imagePlacement(640, 480, 'fit', 0)).toEqual({ pageW: 480, pageH: 360, x: 0, y: 0, w: 480, h: 360 });
  });

  it('shrinks large photos to a Letter sheet in their own orientation', () => {
    const p = imagePlacement(4032, 3024, 'fit', 0);
    expect(p.pageW).toBeCloseTo(792, 1);
    expect(p.pageH).toBeCloseTo(594, 1);
    const tall = imagePlacement(3024, 4032, 'fit', 0);
    expect(tall.pageW).toBeLessThanOrEqual(612);
    expect(tall.pageH).toBeLessThanOrEqual(792);
    expect(tall.w / tall.h).toBeCloseTo(3024 / 4032, 3);
  });

  it('adds margins around the image in fit mode', () => {
    const p = imagePlacement(400, 200, 'fit', 36);
    expect(p).toEqual({ pageW: 372, pageH: 222, x: 36, y: 36, w: 300, h: 150 });
  });

  it('centres on Letter, turning the sheet landscape for wide images', () => {
    const p = imagePlacement(4000, 2000, 'letter', 36);
    expect([p.pageW, p.pageH]).toEqual([792, 612]);
    expect(p.w).toBeCloseTo(720, 1);
    expect(p.h).toBeCloseTo(360, 1);
    expect(p.x).toBeCloseTo(36, 1);
    expect(p.y).toBeCloseTo((612 - 360) / 2, 1);
  });

  it('never enlarges small images on A4 and keeps them centred', () => {
    const p = imagePlacement(200, 300, 'a4', 18);
    expect([p.pageW, p.pageH]).toEqual([595.28, 841.89]);
    expect([p.w, p.h]).toEqual([150, 225]);
    expect(p.x).toBeCloseTo((595.28 - 150) / 2, 1);
  });
});

describe('convert: image metadata', () => {
  it('reads EXIF orientation in both byte orders and the SOF size', () => {
    expect(jpegOrientation(jpeg(10, 20))).toBe(1);
    expect(jpegOrientation(jpeg(10, 20, 6))).toBe(6);
    expect(jpegOrientation(jpeg(10, 20, 8, true))).toBe(8);
    expect(jpegSize(jpeg(300, 200, 6))).toEqual({ w: 300, h: 200, components: 3 });
  });

  it('strips APP1 so decoders cannot rotate, keeping the rest intact', () => {
    const src = jpeg(30, 40, 3);
    const out = stripJpegApp1(src);
    expect(out.length).toBeLessThan(src.length);
    expect(jpegOrientation(out)).toBe(1);
    expect(jpegSize(out)).toEqual({ w: 30, h: 40, components: 3 });
    const plain = jpeg(5, 5);
    expect(stripJpegApp1(plain)).toBe(plain);
  });

  it('writes a valid PNG pHYs chunk and patches JFIF density', () => {
    const ihdr = new Uint8Array([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
    const crc = crc32(ihdr, 4, 21);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr, crc >>> 24, (crc >> 16) & 255, (crc >> 8) & 255, crc & 255, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    const out = setImageDpi(png, 300);
    expect(out.length).toBe(png.length + 21);
    const dv = new DataView(out.buffer, out.byteOffset);
    expect(String.fromCharCode(...out.subarray(37, 41))).toBe('pHYs');
    expect(dv.getUint32(41)).toBe(11811);
    expect(dv.getUint32(50)).toBe(crc32(out, 37, 50));
    // Running it again replaces rather than duplicates the chunk.
    expect(setImageDpi(out, 150).length).toBe(out.length);

    const jfif = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    const j = setImageDpi(jfif, 150);
    expect([j[13], (j[14] << 8) | j[15], (j[16] << 8) | j[17]]).toEqual([1, 150, 150]);
  });

  it('crc32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('keeps render sizes inside canvas limits', () => {
    expect(safeScale(612, 792, 600 / 72)).toBeCloseTo(600 / 72, 5);
    const s = safeScale(2000, 3000, 600 / 72);
    expect(3000 * s).toBeLessThanOrEqual(MAX_SIDE);
    expect(2000 * 3000 * s * s).toBeLessThanOrEqual(MAX_AREA + 1);
  });

  it('names exported pages so they sort in order', () => {
    expect(imageFileName('Report', 3, 120, 'png')).toBe('Report-page-003.png');
    expect(imageFileName('Report', 1, 1, 'jpg')).toBe('Report-page-1.jpg');
  });
});

describe('convert: print layout', () => {
  it('creates one zero-margin @page per page size with landscape sheets for wide pages', () => {
    const { css, classOf } = printCss([
      { w: 612, h: 792 },
      { w: 792, h: 612 },
      { w: 612, h: 792 },
    ]);
    expect(css).toContain('@page s0 { size: 612pt 792pt; margin: 0; }');
    expect(css).toContain('@page s1 { size: 792pt 612pt; margin: 0; }');
    expect(css).not.toContain('@page s2');
    expect(classOf(612, 792)).toBe('s0');
    expect(classOf(792, 612)).toBe('s1');
    expect(css).toMatch(/\.s1 \{ page: s1; width: 791\.5pt; height: 611\.25pt; \}/);
  });
});
