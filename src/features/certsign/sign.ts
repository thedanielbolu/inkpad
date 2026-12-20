/**
 * The signing pipeline (pure: no DOM, no app), used by the postProcess hook and by tests.
 *
 *   bytes → pdf-lib → @signpdf/placeholder-pdf-lib (signature dictionary + widget) → our appearance
 *   stream → save without object streams → @signpdf/signpdf + P12Signer (PKCS#7 detached, SHA-256).
 *
 * Coordinates: a visible signature's rectangle is in page display coordinates at scale 1 (source
 * rotation applied, user rotation not), like every object. It is mapped to PDF user space exactly the
 * way the export engine maps objects, and the appearance is rotated by the page's own rotation so it
 * reads like it did in the editor.
 */
import { Buffer } from 'buffer';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setFillingRgbColor,
  setFontAndSize,
  showText,
  moveText,
  type PDFFont,
  type PDFOperator,
  type PDFPage,
} from 'pdf-lib';
import { Encodings, Font, FontNames } from '@pdf-lib/standard-fonts';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import { SignPdf } from '@signpdf/signpdf';
import { P12Signer } from '@signpdf/signer-p12';

// @signpdf expects Node's Buffer as a global (it checks `instanceof Buffer` at call time). Use the
// global one when it exists (Node, tests) so our buffers and the library's are the same class.
const NodeBuffer: typeof Buffer = ((globalThis as any).Buffer ??= Buffer);

export const APP_NAME = 'InkPad by Nidelabs';

export class SignRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignRefusedError';
  }
}

export const ENCRYPTED_MESSAGE =
  'This PDF is saved with a password, and a password-protected PDF can’t be signed here. Remove the password first (Protect › Remove password), then sign. Signing first and protecting afterwards isn’t supported, because adding a password would break the signature.';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VisiblePlacement {
  /** 0-based page index in the output file. */
  pageIndex: number;
  /** Display coordinates at scale 1 (source rotation applied, user rotation not). */
  rect: Box;
  /** The user's extra rotation of the page (Page.rotate). */
  userRotate?: number;
  /** pdf.js view box of the source page ([x0, y0, x1, y1]) and its own /Rotate. */
  view?: number[];
  srcRotate?: number;
  /** Display size of the page at scale 1 (Page.w / Page.h). */
  pageSize?: { w: number; h: number };
}

export interface AppearanceText {
  name: string;
  reason?: string;
  location?: string;
  date: Date;
}

export interface SignRequest {
  /** Encrypted PKCS#12 bytes and the password that opens them (memory only). */
  p12: Uint8Array;
  password: string;
  /** Signer common name, shown in the appearance and stored as /Name. */
  name: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  signingTime?: Date;
  /** Omit for an invisible signature. */
  visible?: VisiblePlacement;
  /** Bytes reserved for the PKCS#7 (default 8192). */
  signatureLength?: number;
}

const norm = (deg: number) => ((Math.round(deg / 90) * 90) % 360 + 360) % 360;

/** Map display coordinates to PDF user space for a view box shown at `base` degrees (clockwise). */
export function displayToPdf(view: number[], base: number, x: number, y: number): [number, number] {
  const [x0, y0, x1, y1] = view;
  switch (norm(base)) {
    case 90:
      return [x0 + y, y0 + x];
    case 180:
      return [x1 - x, y0 + y];
    case 270:
      return [x1 - y, y1 - x];
    default:
      return [x0 + x, y1 - y];
  }
}

/** Widget rectangle ([llx, lly, urx, ury]) for a display box. */
export function widgetRectFor(view: number[], base: number, r: Box): number[] {
  const pts = [displayToPdf(view, base, r.x, r.y), displayToPdf(view, base, r.x + r.w, r.y), displayToPdf(view, base, r.x, r.y + r.h), displayToPdf(view, base, r.x + r.w, r.y + r.h)];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => Math.round(v * 1000) / 1000);
}

function pageView(page: PDFPage): number[] {
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, c.x), y0 = Math.max(m.y, c.y);
  const x1 = Math.min(m.x + m.width, c.x + c.width), y1 = Math.min(m.y + m.height, c.y + c.height);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : [m.x, m.y, m.x + m.width, m.y + m.height];
}

/**
 * Where the widget goes on the output page and how its appearance is rotated. Uses the source page's
 * geometry (like the export engine) unless the page was rasterised on export.
 */
export function resolvePlacement(page: PDFPage, p: VisiblePlacement): { widgetRect: number[]; base: number } {
  const outBase = norm(page.getRotation().angle - (p.userRotate ?? 0));
  let view = pageView(page);
  let base = outBase;
  if (p.view && p.view.length === 4 && p.srcRotate !== undefined) {
    const src = norm(p.srcRotate);
    const media = page.getMediaBox();
    const rasterBox = p.pageSize ? [0, 0, p.pageSize.w, p.pageSize.h] : null;
    const looksRaster =
      outBase !== src ||
      (!!rasterBox && (p.view[0] !== 0 || p.view[1] !== 0) && media.x === 0 && media.y === 0 && Math.abs(media.width - rasterBox[2]) < 0.5 && Math.abs(media.height - rasterBox[3]) < 0.5);
    if (looksRaster && rasterBox) {
      view = rasterBox;
      base = 0;
    } else {
      view = p.view;
      base = src;
    }
  }
  return { widgetRect: widgetRectFor(view, base, p.rect), base };
}

// ------------------------------------------------------------------ appearance

/** Acrobat-style date: 2026.12.14 10:22:33 +01'00' */
export function formatSigDate(d: Date) {
  const p = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.trunc(off / 60))}'${p(off % 60)}'`;
}

/** Lines shown next to (or under) the name. Shared by the editor preview and the PDF appearance. */
export function detailLines(t: AppearanceText): string[] {
  const out = [`Digitally signed by ${t.name}`, `Date: ${formatSigDate(t.date)}`];
  if (t.reason?.trim()) out.push(`Reason: ${t.reason.trim()}`);
  if (t.location?.trim()) out.push(`Location: ${t.location.trim()}`);
  return out;
}

export interface AppearanceLayout {
  /** Name block (box-relative, y down from the top). */
  name: { x: number; y: number; w: number; h: number; size: number };
  details: { x: number; y: number; w: number; h: number; size: number; lines: string[] };
  wide: boolean;
}

/**
 * Layout of the appearance inside a w×h box (points). `measure(text, size)` returns the width of text.
 * Wide boxes put the name left and details right (like Acrobat); narrow ones stack them.
 */
export function layoutAppearance(w: number, h: number, t: AppearanceText, measure: (text: string, size: number, bold?: boolean) => number): AppearanceLayout {
  const pad = Math.max(2, Math.min(8, Math.min(w, h) * 0.08));
  const wide = w >= h * 2.2;
  const lines = detailLines(t);
  const nameBox = wide ? { x: pad, y: pad, w: w * 0.48 - pad * 1.5, h: h - pad * 2 } : { x: pad, y: pad, w: w - pad * 2, h: (h - pad * 2) * 0.42 };
  const detBox = wide ? { x: w * 0.48 + pad * 0.5, y: pad, w: w * 0.52 - pad * 1.5, h: h - pad * 2 } : { x: pad, y: pad + nameBox.h + pad * 0.5, w: w - pad * 2, h: (h - pad * 2) * 0.58 - pad * 0.5 };
  const nameW1 = Math.max(1e-6, measure(t.name, 1, true));
  const nameSize = Math.max(3, Math.min(nameBox.h * (wide ? 0.55 : 0.85), nameBox.w / nameW1, 48));
  const widest = Math.max(1e-6, ...lines.map((l) => measure(l, 1)));
  const detSize = Math.max(3, Math.min(detBox.h / (lines.length * 1.25), detBox.w / widest, 11));
  return { name: { ...nameBox, size: nameSize }, details: { ...detBox, size: detSize, lines }, wide };
}

/**
 * The appearance uses the standard Helvetica fonts (WinAnsi). Characters they can't encode are shown
 * as "?", in the PDF and in the editor preview alike.
 */
export function winAnsiSafe(text: string) {
  let out = '';
  for (const ch of text.replace(/[\r\n\t]+/g, ' ')) out += Encodings.WinAnsi.canEncodeUnicodeCodePoint(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

const afmCache: { r?: Font; b?: Font } = {};
const afm = (bold: boolean) => (bold ? (afmCache.b ??= Font.load(FontNames.HelveticaBold)) : (afmCache.r ??= Font.load(FontNames.Helvetica)));

/** Width of text in Helvetica (Bold) at `size`, from the font's AFM metrics (same numbers as pdf-lib). */
export function measureHelvetica(text: string, size: number, bold = false) {
  const font = afm(bold);
  const names = [...winAnsiSafe(text)].map((ch) => Encodings.WinAnsi.encodeUnicodeCodePoint(ch.codePointAt(0)!).name);
  let w = 0;
  for (let i = 0; i < names.length; i++) {
    w += (font.getWidthOfGlyph(names[i]) || 0) + (i + 1 < names.length ? font.getXAxisKerningForPair(names[i], names[i + 1]) || 0 : 0);
  }
  return (w * size) / 1000;
}

/** Replace characters the font cannot encode. */
function safeText(font: PDFFont, text: string) {
  const set = new Set(font.getCharacterSet());
  let out = '';
  for (const ch of winAnsiSafe(text)) out += set.has(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

function clipToWidth(font: PDFFont, text: string, size: number, maxW: number) {
  if (font.widthOfTextAtSize(text, size) <= maxW) return text;
  let s = text;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}…`, size) > maxW) s = s.slice(0, -1);
  return `${s}…`;
}

async function buildAppearance(doc: PDFDocument, w: number, h: number, base: number, t: AppearanceText): Promise<PDFRef> {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const txt = { ...t, name: safeText(bold, t.name), reason: t.reason ? safeText(font, t.reason) : t.reason, location: t.location ? safeText(font, t.location) : t.location };
  // Same metrics as the editor preview, so the saved appearance has the layout the user saw.
  const L = layoutAppearance(w, h, txt, measureHelvetica);
  const ops: PDFOperator[] = [pushGraphicsState(), setFillingRgbColor(0.08, 0.08, 0.1)];
  // Name: vertically centred in its block. Box coordinates are y-down; PDF is y-up.
  const nameText = clipToWidth(bold, txt.name, L.name.size, L.name.w);
  const nameAscent = bold.heightAtSize(L.name.size, { descender: false });
  const nameTop = L.name.y + (L.name.h - nameAscent) / 2;
  ops.push(beginText(), setFontAndSize('F2', L.name.size), moveText(L.name.x, h - nameTop - nameAscent), showText(bold.encodeText(nameText)), endText());
  // Details
  const lh = L.details.size * 1.25;
  const block = lh * L.details.lines.length;
  let top = L.details.y + Math.max(0, (L.details.h - block) / 2);
  const asc = font.heightAtSize(L.details.size, { descender: false });
  for (const line of L.details.lines) {
    const s = clipToWidth(font, safeText(font, line), L.details.size, L.details.w);
    ops.push(beginText(), setFontAndSize('F1', L.details.size), moveText(L.details.x, h - top - asc - (lh - L.details.size) / 2), showText(font.encodeText(s)), endText());
    top += lh;
  }
  ops.push(popGraphicsState());
  const r = norm(base);
  const matrix = r === 90 ? [0, 1, -1, 0, 0, 0] : r === 180 ? [-1, 0, 0, -1, 0, 0] : r === 270 ? [0, -1, 1, 0, 0, 0] : [1, 0, 0, 1, 0, 0];
  const stream = doc.context.formXObject(ops, {
    BBox: [0, 0, w, h],
    Matrix: matrix,
    Resources: { Font: { F1: font.ref, F2: bold.ref } },
  });
  return doc.context.register(stream);
}

// ------------------------------------------------------------------ document helpers

/** pdf-lib's placeholder helper expects direct /Fields and /SigFlags; resolve indirect ones. */
function normalizeAcroForm(doc: PDFDocument) {
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!acro) return;
  const fields = acro.get(PDFName.of('Fields'));
  if (fields instanceof PDFRef) {
    const arr = doc.context.lookup(fields);
    acro.set(PDFName.of('Fields'), arr instanceof PDFArray ? arr : doc.context.obj([]));
  }
  const flags = acro.get(PDFName.of('SigFlags'));
  if (flags instanceof PDFRef) {
    const n = doc.context.lookup(flags);
    acro.set(PDFName.of('SigFlags'), n instanceof PDFNumber ? n : PDFNumber.of(0));
  }
}

function decodeTitle(v: unknown) {
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return '';
}

/** First "SignatureN" not used by a field yet. */
function uniqueFieldName(doc: PDFDocument) {
  const used = new Set<string>();
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = acro?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  const walk = (arr: PDFArray | undefined, prefix: string, depth: number) => {
    if (!arr || depth > 8) return;
    for (let i = 0; i < arr.size(); i++) {
      const f = arr.lookupMaybe(i, PDFDict);
      if (!f) continue;
      const t = decodeTitle(f.lookup(PDFName.of('T')));
      const full = prefix && t ? `${prefix}.${t}` : t || prefix;
      if (full) used.add(full);
      walk(f.lookupMaybe(PDFName.of('Kids'), PDFArray), full, depth + 1);
    }
  };
  walk(fields, '', 0);
  let n = 1;
  while (used.has(`Signature${n}`)) n++;
  return `Signature${n}`;
}

/** True when the bytes are an encrypted PDF. */
export async function isEncryptedPdf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return doc.isEncrypted;
}

/** Sign PDF bytes. The result is a complete file whose last revision is covered by the signature. */
export async function signPdfBytes(bytes: Uint8Array, req: SignRequest): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) throw new SignRefusedError(ENCRYPTED_MESSAGE);
  if (!doc.getPageCount()) throw new Error('The document has no pages to sign.');
  normalizeAcroForm(doc);
  const fieldName = uniqueFieldName(doc);
  const signingTime = req.signingTime ?? new Date();
  const vis = req.visible;
  const pageIndex = vis ? Math.max(0, Math.min(doc.getPageCount() - 1, vis.pageIndex)) : 0;
  const page = doc.getPage(pageIndex);
  const placed = vis ? resolvePlacement(page, vis) : null;

  // The placeholder helper encodes Unicode as a hex string but writes ASCII as a raw PDF literal.
  const literal = (s: string) => /[^\x00-\x7f]/.test(s) ? s : s.replace(/[\\()]/g, '\\$&');
  pdflibAddPlaceholder({
    pdfPage: page,
    reason: literal(req.reason?.trim() || ''),
    contactInfo: literal(req.contactInfo?.trim() || ''),
    name: literal(req.name),
    location: literal(req.location?.trim() || ''),
    signingTime,
    signatureLength: Math.max(8192, req.signatureLength ?? 8192),
    widgetRect: placed?.widgetRect ?? [0, 0, 0, 0],
    appName: APP_NAME,
  });

  // The helper appends the widget to the page's /Annots: name it and give it our appearance.
  const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
  const widgetRef = annots.get(annots.size() - 1);
  const widget = doc.context.lookup(widgetRef, PDFDict);
  widget.set(PDFName.of('T'), PDFString.of(fieldName));
  if (vis && placed) {
    const ap = await buildAppearance(doc, Math.max(1, vis.rect.w), Math.max(1, vis.rect.h), placed.base, {
      name: req.name,
      reason: req.reason,
      location: req.location,
      date: signingTime,
    });
    widget.set(PDFName.of('AP'), doc.context.obj({ N: ap }));
  }

  const prepared = await doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
  const signer = new P12Signer(NodeBuffer.from(req.p12), { passphrase: req.password });
  const signed = await new SignPdf().sign(NodeBuffer.from(prepared), signer, signingTime);
  return new Uint8Array(signed);
}
