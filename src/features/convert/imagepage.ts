/**
 * Pure helpers for images: page sizing for image → PDF, JPEG/PNG metadata (EXIF orientation,
 * resolution), and page-size limits for rendering. No DOM, unit-tested.
 */

export type PageSizeChoice = 'fit' | 'letter' | 'a4';

export const PAGE_SIZES: Record<Exclude<PageSizeChoice, 'fit'>, [number, number]> = {
  letter: [612, 792],
  a4: [595.28, 841.89],
};

/** Margin presets in points. */
export const MARGINS: Record<string, number> = { none: 0, small: 18, normal: 36, large: 72 };

export interface ImagePlacement {
  /** Page size in points. */
  pageW: number;
  pageH: number;
  /** Image box in PDF coordinates (origin bottom-left), points. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Page and image box for an image of `pxW` x `pxH` pixels.
 *  - 'fit': the page wraps the image (plus margins). The image is shown at 96 dpi (CSS pixels) and
 *    shrunk to fit a Letter sheet in its own orientation when larger, so photos don't make
 *    poster-sized pages.
 *  - 'letter' / 'a4': fixed sheet, turned landscape for wide images; the image is centred and shrunk
 *    to fit inside the margins (never enlarged past 96 dpi, so small images stay sharp).
 */
export function imagePlacement(pxW: number, pxH: number, size: PageSizeChoice = 'fit', margin = 0): ImagePlacement {
  const iw = Math.max(1, pxW) * 0.75;
  const ih = Math.max(1, pxH) * 0.75;
  margin = Math.max(0, margin);
  if (size === 'fit') {
    const landscape = iw > ih;
    const [maxW, maxH] = landscape ? [792, 612] : [612, 792];
    const k = Math.min(1, (maxW - 2 * margin) / iw, (maxH - 2 * margin) / ih);
    const w = round2(iw * Math.max(k, 0.01));
    const h = round2(ih * Math.max(k, 0.01));
    return { pageW: round2(w + 2 * margin), pageH: round2(h + 2 * margin), x: margin, y: margin, w, h };
  }
  const [sw, sh] = PAGE_SIZES[size];
  const [pageW, pageH] = iw > ih ? [sh, sw] : [sw, sh];
  const availW = Math.max(1, pageW - 2 * margin);
  const availH = Math.max(1, pageH - 2 * margin);
  const k = Math.min(1, availW / iw, availH / ih);
  const w = round2(iw * k);
  const h = round2(ih * k);
  return { pageW, pageH, x: round2((pageW - w) / 2), y: round2((pageH - h) / 2), w, h };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// ------------------------------------------------------------------ JPEG

/** EXIF orientation (1-8) of a JPEG, 1 when absent or unreadable. */
export function jpegOrientation(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return 1;
    const marker = b[p + 1];
    if (marker === 0xda || marker === 0xd9) return 1;
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xe1 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66) {
      const t = p + 10; // TIFF header
      const le = b[t] === 0x49;
      const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
      const ifd = t + u32(t + 4);
      if (ifd + 2 > b.length) return 1;
      const n = u16(ifd);
      for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > b.length) break;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}

/** Copy of a JPEG without its APP1 (EXIF/XMP) segments, so decoders cannot apply EXIF rotation. */
export function stripJpegApp1(b: Uint8Array): Uint8Array {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let p = 2;
  let removed = false;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    if (marker === 0xda) break;
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xe1) removed = true;
    else keep.push(b.subarray(p, p + 2 + len));
    p += 2 + len;
  }
  if (!removed) return b;
  keep.push(b.subarray(p));
  const out = new Uint8Array(keep.reduce((n, k) => n + k.length, 0));
  let o = 0;
  for (const k of keep) {
    out.set(k, o);
    o += k.length;
  }
  return out;
}

/** Pixel size of a JPEG from its SOF marker, or null. */
export function jpegSize(b: Uint8Array): { w: number; h: number; components: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let p = 2;
  while (p + 9 <= b.length) {
    if (b[p] !== 0xff) {
      p++;
      continue;
    }
    const m = b[p + 1];
    if (m === 0xff) {
      p++;
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      p += 2;
      continue;
    }
    const len = (b[p + 2] << 8) | b[p + 3];
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      return { h: (b[p + 5] << 8) | b[p + 6], w: (b[p + 7] << 8) | b[p + 8], components: b[p + 9] };
    }
    if (m === 0xda || m === 0xd9) return null;
    p += 2 + len;
  }
  return null;
}

// ------------------------------------------------------------------ resolution metadata

let crcTable: Uint32Array | null = null;
export function crc32(data: Uint8Array, start = 0, end = data.length): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Record the resolution in an image file so other apps open it at the right physical size:
 * PNG gets a pHYs chunk after IHDR; JPEG gets its JFIF density patched. Other bytes unchanged.
 */
export function setImageDpi(bytes: Uint8Array, dpi: number): Uint8Array {
  dpi = Math.round(dpi);
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    // Signature (8) + IHDR chunk (4 len + 4 type + 13 data + 4 crc = 25).
    const at = 33;
    if (bytes.length < at || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return bytes;
    const ppm = Math.round(dpi / 0.0254);
    const chunk = new Uint8Array(21);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
    dv.setUint32(8, ppm);
    dv.setUint32(12, ppm);
    chunk[16] = 1; // metre
    dv.setUint32(17, crc32(chunk, 4, 17));
    // Drop an existing pHYs chunk if the encoder wrote one.
    const rest = removePngChunk(bytes.subarray(at), 'pHYs');
    const out = new Uint8Array(at + chunk.length + rest.length);
    out.set(bytes.subarray(0, at), 0);
    out.set(chunk, at);
    out.set(rest, at + chunk.length);
    return out;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes[3] === 0xe0 && bytes[6] === 0x4a && bytes[7] === 0x46 && bytes[8] === 0x49 && bytes[9] === 0x46) {
    const out = bytes.slice();
    out[13] = 1; // dots per inch
    out[14] = (dpi >> 8) & 0xff;
    out[15] = dpi & 0xff;
    out[16] = (dpi >> 8) & 0xff;
    out[17] = dpi & 0xff;
    return out;
  }
  return bytes;
}

function removePngChunk(b: Uint8Array, type: string): Uint8Array {
  const parts: Uint8Array[] = [];
  let p = 0;
  let removed = false;
  while (p + 8 <= b.length) {
    const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    const t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    const end = p + 12 + len;
    if (t === type) removed = true;
    else parts.push(b.subarray(p, end));
    p = end;
    if (t === 'IEND') break;
  }
  if (!removed) return b;
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

/** File name for one exported page, zero-padded so files sort in page order. */
export function imageFileName(base: string, page: number, total: number, ext: string): string {
  const digits = String(Math.max(total, page)).length;
  return `${base}-page-${String(page).padStart(digits, '0')}.${ext}`;
}

// ------------------------------------------------------------------ render limits

/** Largest canvas we create (pixels per side / total), safe for Chrome, Safari and Electron. */
export const MAX_SIDE = 16384;
export const MAX_AREA = 120_000_000;

/** Scale (pixels per point) that keeps a `w` x `h` pt page within canvas limits. */
export function safeScale(w: number, h: number, wanted: number): number {
  let s = wanted;
  if (w * s > MAX_SIDE) s = MAX_SIDE / w;
  if (h * s > MAX_SIDE) s = MAX_SIDE / h;
  if (w * h * s * s > MAX_AREA) s = Math.sqrt(MAX_AREA / (w * h));
  return s;
}
