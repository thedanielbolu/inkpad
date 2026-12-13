/**
 * Lossless PDF optimisation on a pdf-lib document (no DOM, unit-tested):
 *  - drop objects nothing refers to (left behind by edits, removed pages...)
 *  - merge byte-identical streams (fonts, images, forms embedded more than once)
 *  - Flate-compress uncompressed streams and recompress Flate streams at the highest level
 * plus a content-stream scanner that measures how large each image is drawn, used to decide how
 * far images can be downsampled.
 */
import { unzlibSync, zlibSync } from 'fflate';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFObject } from 'pdf-lib';

export type Yield = () => Promise<void> | void;
export type Cancelled = () => boolean;

const refKey = (r: PDFRef) => `${r.objectNumber} ${r.generationNumber}`;

function forEachChild(obj: PDFObject | undefined, fn: (child: PDFObject) => void) {
  if (!obj) return;
  if (obj instanceof PDFDict) for (const v of obj.values()) fn(v);
  else if (obj instanceof PDFArray) for (let i = 0; i < obj.size(); i++) fn(obj.get(i));
  else if (obj instanceof PDFStream) for (const v of obj.dict.values()) fn(v);
}

/** Delete indirect objects that cannot be reached from the trailer. Returns how many were removed. */
export function removeUnreachable(doc: PDFDocument): number {
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  const t = ctx.trailerInfo;
  for (const o of [t.Root, t.Info, t.Encrypt]) if (o) stack.push(o);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const k = refKey(o);
      if (seen.has(k)) continue;
      seen.add(k);
      const target = ctx.lookup(o);
      if (target) stack.push(target);
    } else forEachChild(o, (c) => stack.push(c));
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(refKey(ref))) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}

function hashBytes(b: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return h >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Replace references to duplicates (`map`: duplicate key → canonical ref) everywhere. */
function rewriteRefs(doc: PDFDocument, map: Map<string, PDFRef>) {
  const fix = (o: PDFObject | undefined): void => {
    if (!o) return;
    if (o instanceof PDFDict) {
      for (const [k, v] of o.entries()) {
        if (v instanceof PDFRef) {
          const to = map.get(refKey(v));
          if (to) o.set(k, to);
        } else fix(v);
      }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (v instanceof PDFRef) {
          const to = map.get(refKey(v));
          if (to) o.set(i, to);
        } else fix(v);
      }
    } else if (o instanceof PDFStream) fix(o.dict);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) fix(obj);
}

/** Merge byte-identical streams (same dictionary and data). Returns how many were merged. */
export function dedupeStreams(doc: PDFDocument): number {
  const ctx = doc.context;
  const buckets = new Map<string, { ref: PDFRef; stream: PDFRawStream }[]>();
  const map = new Map<string, PDFRef>();
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const type = obj.dict.get(PDFName.of('Type'));
    if (type === PDFName.of('Metadata')) continue;
    const contents = obj.getContents();
    const key = `${hashBytes(contents)}:${contents.length}:${obj.dict.toString()}`;
    const list = buckets.get(key) || [];
    const twin = list.find((x) => sameBytes(x.stream.getContents(), contents));
    if (twin) map.set(refKey(ref), twin.ref);
    else {
      list.push({ ref, stream: obj });
      buckets.set(key, list);
    }
  }
  if (!map.size) return 0;
  rewriteRefs(doc, map);
  for (const k of map.keys()) {
    const [n, g] = k.split(' ').map(Number);
    ctx.delete(PDFRef.of(n, g));
  }
  return map.size;
}

function filterNames(dict: PDFDict): string[] | null {
  const f = dict.lookup(PDFName.of('Filter'));
  if (!f) return [];
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < f.size(); i++) {
      const n = f.lookup(i);
      if (!(n instanceof PDFName)) return null;
      out.push(n.decodeText());
    }
    return out;
  }
  return null;
}

/**
 * Flate-compress uncompressed streams and recompress plain Flate streams at level 9.
 * Only replaces a stream when the result is smaller. Returns bytes saved.
 */
export async function recompressStreams(doc: PDFDocument, o: { yieldEvery?: number; onYield?: Yield; cancelled?: Cancelled } = {}): Promise<number> {
  const ctx = doc.context;
  let saved = 0;
  let n = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (o.cancelled?.()) break;
    if (++n % (o.yieldEvery || 40) === 0) await o.onYield?.();
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.get(PDFName.of('Type')) === PDFName.of('Metadata')) continue;
    const filters = filterNames(dict);
    if (!filters || dict.has(PDFName.of('DecodeParms')) || dict.has(PDFName.of('F'))) continue;
    const before = obj.getContents();
    if (before.length < 64) continue;
    let raw: Uint8Array;
    if (filters.length === 0) raw = before;
    else if (filters.length === 1 && filters[0] === 'FlateDecode') {
      try {
        raw = unzlibSync(before);
      } catch {
        continue;
      }
    } else continue;
    const packed = zlibSync(raw, { level: 9, mem: 9 });
    if (packed.length + 16 >= before.length) continue;
    const d = dict.clone(ctx);
    d.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    ctx.assign(ref, PDFRawStream.of(d, packed));
    saved += before.length - packed.length;
  }
  return saved;
}

// ------------------------------------------------------------------ content stream scanning

type M = [number, number, number, number, number, number];
const IDENT: M = [1, 0, 0, 1, 0, 0];
export const mul = (m: M, n: M): M => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

const isWs = (c: number) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelim = (c: number) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;

/**
 * Minimal content-stream tokenizer: calls `onOp(operator, operands)` for each operator.
 * Operands are numbers, names ("/Name") or null (strings, arrays, dicts, booleans).
 * Inline images (BI … ID … EI) are skipped.
 */
export function tokenize(b: Uint8Array, onOp: (op: string, operands: (number | string | null)[]) => void) {
  const n = b.length;
  let i = 0;
  let ops: (number | string | null)[] = [];
  while (i < n) {
    const c = b[i];
    if (isWs(c)) {
      i++;
      continue;
    }
    if (c === 37) {
      while (i < n && b[i] !== 10 && b[i] !== 13) i++;
      continue;
    }
    if (c === 40) {
      let depth = 0;
      for (; i < n; i++) {
        const ch = b[i];
        if (ch === 92) i++;
        else if (ch === 40) depth++;
        else if (ch === 41 && --depth === 0) break;
      }
      i++;
      ops.push(null);
      continue;
    }
    if (c === 60) {
      if (b[i + 1] === 60) {
        i += 2;
        continue;
      }
      while (i < n && b[i] !== 62) i++;
      i++;
      ops.push(null);
      continue;
    }
    if (c === 62 || c === 91 || c === 93 || c === 123 || c === 125) {
      i += c === 62 && b[i + 1] === 62 ? 2 : 1;
      continue;
    }
    if (c === 47) {
      let j = i + 1;
      while (j < n && !isWs(b[j]) && !isDelim(b[j])) j++;
      const raw = String.fromCharCode(...b.subarray(i + 1, j));
      ops.push('/' + raw.replace(/#([0-9a-fA-F]{2})/g, (_, hx) => String.fromCharCode(parseInt(hx, 16))));
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !isWs(b[j]) && !isDelim(b[j])) j++;
    if (j === i) {
      i++;
      continue;
    }
    const tok = String.fromCharCode(...b.subarray(i, j));
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      ops.push(parseFloat(tok));
      continue;
    }
    if (tok === 'true' || tok === 'false' || tok === 'null') {
      ops.push(null);
      continue;
    }
    if (tok === 'BI') {
      // Skip to ID, then to EI surrounded by whitespace.
      let k = i;
      while (k < n && !(b[k] === 73 && b[k + 1] === 68 && isWs(b[k - 1]) && (k + 2 >= n || isWs(b[k + 2])))) k++;
      k += 3;
      while (k < n && !(b[k] === 69 && b[k + 1] === 73 && isWs(b[k - 1]) && (k + 2 >= n || isWs(b[k + 2]) || isDelim(b[k + 2])))) k++;
      i = k + 2;
      ops = [];
      continue;
    }
    onOp(tok, ops);
    ops = [];
  }
}

export interface ImageUse {
  /** Largest drawn size in points. */
  w: number;
  h: number;
}

function streamBytes(s: PDFObject | undefined): Uint8Array | null {
  if (!(s instanceof PDFRawStream)) return null;
  try {
    return decodePDFRawStream(s).decode();
  } catch {
    return null;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
    out[o++] = 10;
  }
  return out;
}

/**
 * How large every image XObject is drawn (max over all uses), keyed by "objNum gen".
 * Images whose use cannot be measured (resources of unreadable content, patterns, annotation
 * appearances, soft masks...) are listed in `unsafe` and must not be resampled.
 */
export function measureImages(doc: PDFDocument): { uses: Map<string, ImageUse>; unsafe: Set<string> } {
  const ctx = doc.context;
  const uses = new Map<string, ImageUse>();
  const unsafe = new Set<string>();
  const scanned = new Set<PDFDict>();

  const xobjects = (res: PDFDict | undefined) => (res ? res.lookupMaybe(PDFName.of('XObject'), PDFDict) : undefined);
  const markAllUnsafe = (res: PDFDict | undefined) => {
    const xo = xobjects(res);
    if (!xo) return;
    for (const v of xo.values()) if (v instanceof PDFRef) unsafe.add(refKey(v));
  };

  const run = (bytes: Uint8Array, res: PDFDict | undefined, start: M, depth: number, chain: Set<string>) => {
    if (res) scanned.add(res);
    const xo = xobjects(res);
    let ctm = start;
    const stack: M[] = [];
    tokenize(bytes, (op, args) => {
      if (op === 'q') stack.push(ctm);
      else if (op === 'Q') ctm = stack.pop() || ctm;
      else if (op === 'cm') {
        const m = args.slice(-6);
        if (m.length === 6 && m.every((x) => typeof x === 'number')) ctm = mul(m as M, ctm);
      } else if (op === 'Do') {
        const name = args[args.length - 1];
        if (typeof name !== 'string' || !xo) return;
        const ref = xo.get(PDFName.of(name.slice(1)));
        const obj = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
        if (!(obj instanceof PDFStream)) return;
        const sub = obj.dict.lookupMaybe(PDFName.of('Subtype'), PDFName);
        if (sub === PDFName.of('Image')) {
          if (!(ref instanceof PDFRef)) return;
          const k = refKey(ref);
          const w = Math.hypot(ctm[0], ctm[1]);
          const h = Math.hypot(ctm[2], ctm[3]);
          const u = uses.get(k);
          uses.set(k, { w: Math.max(w, u?.w || 0), h: Math.max(h, u?.h || 0) });
          const smask = obj.dict.get(PDFName.of('SMask'));
          if (smask instanceof PDFRef) unsafe.add(refKey(smask));
        } else if (sub === PDFName.of('Form')) {
          const k = ref instanceof PDFRef ? refKey(ref) : '';
          const fres = obj.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) || res;
          if (depth > 12 || (k && chain.has(k))) return markAllUnsafe(fres);
          const data = streamBytes(obj);
          if (!data) return markAllUnsafe(fres);
          const mArr = obj.dict.lookupMaybe(PDFName.of('Matrix'), PDFArray);
          let fm: M = IDENT;
          if (mArr && mArr.size() === 6) {
            const vals = Array.from({ length: 6 }, (_, i) => mArr.lookup(i));
            if (vals.every((v) => v instanceof PDFNumber)) fm = vals.map((v) => (v as PDFNumber).asNumber()) as M;
          }
          const next = new Set(chain);
          if (k) next.add(k);
          run(data, fres, mul(fm, ctm), depth + 1, next);
        }
      }
    });
  };

  for (const page of doc.getPages()) {
    const node = page.node;
    const res = node.Resources();
    const contents = node.Contents();
    const parts: Uint8Array[] = [];
    let ok = true;
    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const s = streamBytes(contents.lookup(i));
        if (s) parts.push(s);
        else ok = false;
      }
    } else if (contents) {
      const s = streamBytes(contents);
      if (s) parts.push(s);
      else ok = false;
    }
    if (!ok) {
      markAllUnsafe(res);
      continue;
    }
    try {
      run(concat(parts), res, IDENT, 0, new Set());
    } catch {
      markAllUnsafe(res);
    }
  }

  // Any resource dictionary we did not walk through (annotation appearances, patterns, Type 3
  // fonts, unreachable content...) may draw its images at an unknown size.
  const visit = (o: PDFObject | undefined, seen: Set<PDFObject>) => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFDict) {
      const xo = o.get(PDFName.of('XObject'));
      if (xo && !scanned.has(o)) markAllUnsafe(o);
      for (const v of o.values()) if (!(v instanceof PDFRef)) visit(v, seen);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (!(v instanceof PDFRef)) visit(v, seen);
      }
    } else if (o instanceof PDFStream) visit(o.dict, seen);
  };
  const seen = new Set<PDFObject>();
  for (const [, obj] of ctx.enumerateIndirectObjects()) visit(obj, seen);
  return { uses, unsafe };
}

/** Pixel size to downsample an image to so it is at most `dpi` where drawn; null when not worth it. */
export function targetSize(px: { w: number; h: number }, drawn: ImageUse, dpi = 150): { w: number; h: number } | null {
  const tw = (drawn.w / 72) * dpi;
  const th = (drawn.h / 72) * dpi;
  const s = Math.max(tw / px.w, th / px.h);
  if (!(s > 0) || s >= 0.8) return null;
  return { w: Math.max(1, Math.round(px.w * s)), h: Math.max(1, Math.round(px.h * s)) };
}

/** Save options for the optimised output. */
export const SAVE_OPTS = { useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false } as const;
