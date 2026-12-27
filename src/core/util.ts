/** Small shared helpers. Pure functions, no DOM unless noted. */

let counter = 0;
/** Unique id with an optional prefix. */
export function uid(prefix = ''): string {
  counter = (counter + 1) % 1e6;
  return prefix + Date.now().toString(36) + counter.toString(36) + Math.random().toString(36).slice(2, 7);
}

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** True on an iPad or iPhone. An iPad says it is a Mac, but no Mac has a touch screen. */
export const isIOS = () => /iP(ad|hone|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function debounce<A extends any[]>(fn: (...a: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  const f = (...a: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  f.cancel = () => clearTimeout(t);
  return f;
}

export function throttleRaf<A extends any[]>(fn: (...a: A) => void) {
  let queued = false;
  let last: A;
  return (...a: A) => {
    last = a;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn(...last);
    });
  };
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escape text before putting it in HTML. */
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** '#rrggbb' or '#rgb' -> [r,g,b] in 0..1. Falls back to black. */
export function hexToRgb01(hex: string | undefined): [number, number, number] {
  let h = (hex || '#000000').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0, 0];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Normalised rect from two corner points. */
export function rectFromPoints(x1: number, y1: number, x2: number, y2: number) {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export function rectsIntersect(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function rectContains(r: { x: number; y: number; w: number; h: number }, x: number, y: number) {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

/** Union bounding box of rects. */
export function unionRects(rs: { x: number; y: number; w: number; h: number }[]) {
  if (!rs.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rs) {
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** File name without its extension. */
export const stripExt = (name: string) => name.replace(/\.[^./\\]+$/, '');

/** Keep "2 - 4" together before treating other whitespace as a page separator. */
export function pageRangeParts(text: string): string[] {
  return text.replace(/\s*-\s*/g, '-').split(/[,;\s]+/).filter(Boolean);
}

/**
 * Parse a page range string such as "1-3, 5, 8-" into sorted unique 0-based indexes.
 * Empty / "all" means every page. Returns null when the text is invalid.
 */
export function parsePageRanges(text: string, total: number): number[] | null {
  const t = text.trim().toLowerCase();
  if (!t || t === 'all') return Array.from({ length: total }, (_, i) => i);
  const out = new Set<number>();
  for (const part of pageRangeParts(t)) {
    const m = part.match(/^(\d*)-(\d*)$/);
    if (m) {
      if (!m[1] && !m[2]) return null;
      const a = m[1] ? parseInt(m[1], 10) : 1;
      const b = m[2] ? parseInt(m[2], 10) : total;
      if (a < 1 || b < a || a > total) return null;
      for (let i = a; i <= Math.min(b, total); i++) out.add(i - 1);
    } else if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10);
      if (n < 1 || n > total) return null;
      out.add(n - 1);
    } else return null;
  }
  return [...out].sort((a, b) => a - b);
}

/** Read a Blob/File into a Uint8Array. */
export async function blobToBytes(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

/** data: URL -> bytes. */
export function dataUrlToBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** bytes -> data: URL. */
export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${mime};base64,${btoa(bin)}`;
}

/** True when the bytes start like a PDF (allowing leading junk in the first 1 KB). */
export function looksLikePdf(bytes: Uint8Array) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

/** Sniff an image MIME type from magic bytes. */
export function sniffImage(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif';
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

/** Today's date in the user's locale, e.g. "Dec 9, 2026". */
export function todayString(style: 'short' | 'medium' | 'long' | 'iso' = 'medium') {
  const d = new Date();
  if (style === 'iso') {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  return d.toLocaleDateString(undefined, { dateStyle: style });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Yield to the event loop so the UI can paint during long loops. */
export const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
