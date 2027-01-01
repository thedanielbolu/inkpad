/**
 * Deletes the objects of a PDF that nothing needs any more. pdf-lib doesn't do that. It writes every object it holds, so
 * whatever was taken out of a document would still be in its file.
 *
 * PDFs come with mistakes. What isn't there or isn't of the right kind counts as empty here, and never throws. What can't
 * be read well enough to tell what it needs keeps everything it could need.
 */
import { unzlibSync } from 'fflate';
import {
  PDFArray,
  PDFContentStream,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNull,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  type PDFContext,
  type PDFObject,
} from 'pdf-lib';

export type Value = PDFObject | undefined;

const known = new Map<string, PDFName>();
/** The name `s`. These are looked up a lot, and PDFName.of() is slow. */
export const N = (s: string) => {
  let name = known.get(s);
  if (!name) known.set(s, (name = PDFName.of(s)));
  return name;
};

/** True if an entry of a dictionary is this name. */
export const is = (d: PDFDict, key: string, name: string) => d.lookup(N(key)) === N(name);
export const isText = (o: Value): o is PDFString | PDFHexString => o instanceof PDFString || o instanceof PDFHexString;

/** Look things up in a document. What isn't there or isn't of the right kind is undefined or empty. */
export function reader(ctx: PDFContext) {
  const look = (v: Value) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const dict = (v: Value) => {
    const o = look(v);
    return o instanceof PDFDict ? o : undefined;
  };
  const list = (v: Value) => {
    const o = look(v);
    return o instanceof PDFArray ? o.asArray() : [];
  };
  return { look, dict, list };
}
export type Reader = ReturnType<typeof reader>;

export const latin1 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};

const bytesOf = (o: PDFInvalidObject) => {
  const bytes = new Uint8Array(o.sizeInBytes());
  o.copyBytesInto(bytes, 0);
  return bytes;
};
const REF = '\\b(\\d+)\\s+(\\d+)\\s+R\\b';

/** References in an object that pdf-lib could not read. All, or only those after `key`. */
export function refsIn(o: Value, key?: string): PDFRef[] {
  if (!(o instanceof PDFInvalidObject)) return [];
  const found = latin1(bytesOf(o)).matchAll(new RegExp((key ? `/${key}\\s*` : '') + REF, 'g'));
  return [...found].map((m) => PDFRef.of(Number(m[1]), Number(m[2])));
}

/** The same object with other references. In a stream, only what comes before the data has any. */
export function replaceRefs(o: PDFInvalidObject, to: (ref: PDFRef) => PDFObject) {
  const bytes = bytesOf(o);
  const text = latin1(bytes);
  const data = text.search(/>>\s*stream\b/);
  const before = data < 0 ? text : text.slice(0, data);
  const after = before.replace(new RegExp(REF, 'g'), (_, n, g) => String(to(PDFRef.of(Number(n), Number(g)))));
  const out = new Uint8Array(after.length + bytes.length - before.length);
  out.set(Uint8Array.from(after, (c) => c.charCodeAt(0)));
  out.set(bytes.subarray(before.length), after.length);
  return PDFInvalidObject.of(out);
}

/** What is in a stream, or undefined if that can't be told. */
export function contentOf(o: Value): Uint8Array | undefined {
  if (o instanceof PDFContentStream) return o.getUnencodedContents();
  if (!(o instanceof PDFRawStream) || o.dict.has(N('F'))) return undefined;
  const params = o.dict.lookup(N('DecodeParms'));
  const all = params instanceof PDFArray ? params.asArray().map((_, i) => params.lookup(i)) : [params];
  if (all.some((p) => p instanceof PDFDict && p.has(N('Predictor')) && String(p.lookup(N('Predictor'))) !== '1')) return undefined;
  try {
    if (is(o.dict, 'Filter', 'FlateDecode')) {
      try {
        return unzlibSync(o.contents);
      } catch {
        /* damaged: the other one is more patient */
      }
    }
    return decodePDFRawStream(o).decode();
  } catch {
    return undefined;
  }
}

const END_OF_NAME = new Set([...'\0\t\n\f\r ()<>[]{}/%'].map((c) => c.charCodeAt(0)));
const unescapeName = (s: string) => s.replace(/#([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/** Every name that some content mentions. That is more than it draws with, but never less. Null if it can't be read. */
function namesIn(streams: Value[]): Set<string> | null {
  const names = new Set<string>();
  for (const s of streams) {
    const b = contentOf(s);
    if (!b) return null;
    for (let i = b.indexOf(47); i >= 0; i = b.indexOf(47, i + 1)) {
      let end = i + 1;
      while (end < b.length && !END_OF_NAME.has(b[end])) end++;
      names.add(unescapeName(latin1(b.subarray(i + 1, end))));
    }
  }
  return names;
}

/** The lists of resources that content picks from by name. Color spaces can also be used without being mentioned. */
const PICKED = ['ExtGState', 'Font', 'Pattern', 'Properties', 'Shading', 'XObject'].map(N);

/**
 * Delete every object that nothing needs, and those in `gone` no matter what refers to them. `renumber` then clears the
 * references that lead nowhere.
 *
 * What the pages could draw with but don't goes as well. It can be from a page that is not in the file any more, because
 * many apps write one list of fonts and images for all pages. The same goes for layers with nothing on them.
 */
export function collectGarbage(pdf: PDFDocument, gone: Set<PDFObject> = new Set()) {
  const { context: ctx, catalog: cat } = pdf;
  const { look, dict, list } = reader(ctx);
  const kept = new Set<PDFObject>();
  const todo: PDFObject[] = [];
  const add = (v: Value) => {
    if (!v || kept.has(v) || gone.has(v)) return;
    if (!(v instanceof PDFRef || v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream || v instanceof PDFInvalidObject)) return;
    kept.add(v);
    todo.push(v);
  };

  /** A list of resources: its entries by name, and which of them are in use. */
  interface Entries { d: PDFDict; byName: Map<string, PDFName>; used: Set<PDFName> }
  const entries = new Map<PDFDict, Entries>();
  /** Resources with their lists, and the names that were looked up in them. */
  const looked = new Map<PDFDict, { lists: Entries[]; names: Set<string> }>();
  /** References to resources and their lists. */
  const listed = new Set<PDFObject>();
  /**
   * Names that forms, patterns, glyphs and fields mention without having them among their own resources. Viewers look for
   * them in those of whatever shows them. Null if one can't be read.
   */
  let loose: Set<string> | null = new Set();

  const isDrawing = (o: Value) => o instanceof PDFStream && (o.dict.has(N('Resources')) || o.dict.has(N('BBox')) || is(o.dict, 'Subtype', 'Form'));
  const isGlyphs = (o: Value): o is PDFDict => o instanceof PDFDict && is(o, 'Subtype', 'Type3');

  const read = (d: PDFDict): Entries => {
    let e = entries.get(d);
    if (!e) entries.set(d, (e = { d, byName: new Map(d.keys().map((k) => [unescapeName(k.decodeText()), k])), used: new Set() }));
    return e;
  };

  /** Keep the resources that these names stand for, or all of them for null. */
  const draws = (res: Value, names: Iterable<string> | null) => {
    const r = dict(res);
    if (!r) return add(res);
    if (res instanceof PDFRef) listed.add(res);
    let seen = looked.get(r);
    if (!seen) {
      looked.set(r, (seen = { lists: [], names: new Set() }));
      for (const [key, v] of r.entries()) {
        const d = PICKED.includes(key) ? dict(v) : undefined;
        if (!d) add(v);
        else {
          seen.lists.push(read(d));
          if (v instanceof PDFRef) listed.add(v);
        }
      }
    }
    for (const name of names ?? seen.lists.flatMap((l) => [...l.byName.keys()])) {
      if (seen.names.has(name)) continue;
      seen.names.add(name);
      for (const { d, byName, used } of seen.lists) {
        const key = byName.get(name);
        if (!key) continue;
        used.add(key);
        add(d.get(key));
      }
    }
  };

  /** Look at the resources of something that draws. Returns the entry that is dealt with, so it needs no other look. */
  const resourcesOf = (o: PDFObject, d: PDFDict): string | undefined => {
    const res = d.get(N('Resources'));
    if (isDrawing(o) || isGlyphs(o)) {
      const names = namesIn(isGlyphs(o) ? (dict(o.get(N('CharProcs')))?.values() ?? []).map(look) : [o]);
      if (res) draws(res, names);
      const own = looked.get(dict(res)!)?.lists ?? [];
      if (names) for (const name of names) own.some((l) => l.byName.has(name)) || loose?.add(name);
      else if (!res) loose = null;
      return 'Resources';
    }
    if (is(d, 'Type', 'Page') || is(d, 'Type', 'Template')) {
      const at = d.get(N('Contents'));
      const content = look(at) instanceof PDFArray ? list(at) : at ? [at] : [];
      const names = namesIn(content.map(look).filter(Boolean));
      // Its own, and those of the page tree above it.
      const seen = new Set<PDFDict>();
      for (let node: PDFDict | undefined = d; node && !seen.has(node); node = dict(node.get(N('Parent')))) {
        draws(node.get(N('Resources')), names);
        seen.add(node);
      }
      return 'Resources';
    }
    if (is(d, 'Type', 'Pages')) return 'Resources'; // for its pages, which were asked themselves
    if (d === dict(cat.get(N('AcroForm')))) {
      const res = d.get(N('DR'));
      draws(res, dict(dict(res)?.get(N('Font')))?.keys().map((k) => unescapeName(k.decodeText())) ?? []);
      return 'DR';
    }
    return d === cat ? 'OCProperties' : undefined;
  };

  const run = () => {
    while (todo.length) {
      const o = todo.pop()!;
      if (o instanceof PDFRef) add(look(o));
      else if (o instanceof PDFArray) o.asArray().forEach(add);
      else if (o instanceof PDFInvalidObject) {
        refsIn(o).forEach(add);
        // If it draws and has no list of its own, nobody knows what it picks from that of the page.
        const text = latin1(bytesOf(o));
        if (/\/(BBox|CharProcs)\b/.test(text) && !/\/Resources\b/.test(text)) loose = null;
      } else {
        const d = o instanceof PDFStream ? o.dict : (o as PDFDict);
        const done = resourcesOf(o, d);
        for (const [key, v] of d.entries()) if (!done || key !== N(done)) add(v);
      }
    }
  };
  for (const v of Object.values(ctx.trailerInfo)) add(v);
  run();
  // Each resource that comes into use this way can mention further names.
  for (let before = ''; before !== (before = `${looked.size} ${loose?.size}`); run()) for (const res of [...looked.keys()]) draws(res, loose);
  const layers = dict(cat.get(N('OCProperties')));
  if (layers) keepLayers(layers, reader(ctx), (v) => kept.has(v));
  add(cat.get(N('OCProperties')));
  run();
  for (const { d, used } of entries.values()) if (!kept.has(d)) for (const key of d.keys()) if (!used.has(key)) d.delete(key);
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!kept.has(ref) && !listed.has(ref)) ctx.delete(ref);
}

/**
 * Number the objects from 1 again, and clear references to objects that aren't there. qpdf, which sets the passwords here
 * and is part of many other apps, takes a high number in a small file for a mistake. After this, all that can be done
 * with the document is to save it.
 */
export function renumber(pdf: PDFDocument) {
  const { context: ctx } = pdf;
  const all = ctx.enumerateIndirectObjects();
  const renamed = new Map<PDFObject, PDFRef>(all.map(([ref], i) => [ref, PDFRef.of(i + 1)]));
  const seen = new Set<PDFObject>();
  const rename = (v: PDFObject): PDFObject => {
    if (v instanceof PDFRef) return renamed.get(v) ?? PDFNull;
    if (v instanceof PDFInvalidObject) return replaceRefs(v, rename);
    if (!seen.has(v)) {
      seen.add(v);
      if (v instanceof PDFStream) rename(v.dict);
      else if (v instanceof PDFArray) v.asArray().forEach((x, i) => v.set(i, rename(x)));
      else if (v instanceof PDFDict) {
        for (const [key, x] of v.entries()) {
          const to = rename(x);
          if (to === PDFNull) v.delete(key);
          else v.set(key, to);
        }
      }
    }
    return v;
  };
  const objects = all.map(([, o]) => rename(o));
  for (const [key, v] of Object.entries(ctx.trailerInfo)) if (v) ctx.trailerInfo[key as 'Root'] = rename(v);
  for (const [ref] of all) ctx.delete(ref);
  ctx.largestObjectNumber = 0;
  objects.forEach((o, i) => ctx.assign(PDFRef.of(i + 1), o));
}

/** Take the layers that nothing is on out of the list of layers. One with others below it in the menu stays for them. */
function keepLayers(layers: PDFDict, { look, dict, list }: Reader, inUse: (v: PDFObject) => boolean) {
  const stay = new Set<PDFObject>();
  const isLayer = (v: PDFObject) => !!dict(v) && is(dict(v)!, 'Type', 'OCG');
  const thin = (v: Value) => {
    const o = look(v);
    if (!(o instanceof PDFArray)) return 0;
    const left: PDFObject[] = [];
    let found = 0;
    o.asArray().forEach((x, i, all) => {
      if (look(x) instanceof PDFArray) {
        if (!thin(x)) return;
        // A list that comes after a layer is what is below it.
        const above = all[i - 1];
        if (above && isLayer(above) && left.at(-1) !== above) left.push(above), stay.add(above);
        found++;
      } else if (isLayer(x)) {
        if (!inUse(x) && !stay.has(x)) return;
        stay.add(x);
        found++;
      }
      left.push(x);
    });
    if (left.length < o.size()) {
      while (o.size()) o.remove(o.size() - 1);
      left.forEach((x) => o.push(x));
    }
    return found;
  };
  const configs = [layers.get(N('D')), ...list(layers.get(N('Configs')))].map(dict);
  for (const c of configs) thin(c?.get(N('Order')));
  thin(layers.get(N('OCGs')));
  for (const c of configs) {
    for (const key of ['ON', 'OFF', 'Locked', 'RBGroups']) thin(c?.get(N(key)));
    for (const event of list(c?.get(N('AS')))) thin(dict(event)?.get(N('OCGs')));
  }
}
