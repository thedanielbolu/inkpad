// @vitest-environment node
/**
 * Password protection against the real qpdf-wasm and pdf.js (legacy build, in-process worker):
 * accented AES-128 passwords, and decrypting the bytes the decrypt hook receives (the forms feature's
 * incremental update of a protected form). Skipped (not failed) when the wasm cannot be loaded here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { configureQpdf, qpdfCopyEncryption, qpdfDecrypt, qpdfEncrypt, qpdfShowEncryption, runQpdf, type Permissions } from '../src/features/protect/qpdf';
import { __test as security } from '../src/features/protect/security';

const root = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, '')).replace(/\/tests\/[^/]*$/, '');
const wasm = `${root}/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm`;
let available = false;

beforeAll(async () => {
  try {
    const mod: any = await import('@neslinesli93/qpdf-wasm');
    const factory = typeof mod.default === 'function' ? mod.default : mod.default?.default || mod;
    configureQpdf(async () => ({ factory, wasm }));
    available = (await runQpdf(() => ['--version'], {})).code === 0;
  } catch (err) {
    console.warn('qpdf-wasm not available under Node; skipping', err);
  }
}, 60000);

afterAll(() => configureQpdf(null));

async function pdfjs() {
  const lib: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // @ts-expect-error the worker build ships no type declarations
  if (!(globalThis as any).pdfjsWorker) (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return lib;
}

async function open(bytes: Uint8Array, password?: string) {
  const lib = await pdfjs();
  return lib.getDocument({ data: bytes.slice(), password, isEvalSupported: false, enableXfa: false }).promise;
}

const perms: Permissions = { print: 'low', copy: false, modify: false, annotate: true, form: true, assemble: false };

async function sample(form = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const p = pdf.addPage([300, 300]);
  p.drawText('Hello protected world', { x: 20, y: 250, size: 14, font });
  if (form) pdf.getForm().createTextField('Name').addToPage(p, { x: 10, y: 10, width: 120, height: 20 });
  pdf.addPage([300, 300]);
  return pdf.save();
}

describe('AES-128 with accented passwords', () => {
  it('writes files pdf.js opens with the password, and qpdf reads them again', async (ctx) => {
    if (!available) return ctx.skip();
    const enc = await qpdfEncrypt(await sample(), { user: 'Müller', owner: 'Größe-Chef', bits: 128, perms });
    // The app's own loader (pdf.js) opens it with the password as typed.
    const doc = await open(enc, 'Müller');
    expect(doc.numPages).toBe(2);
    await doc.loadingTask?.destroy?.();
    await expect(open(enc, 'Muller')).rejects.toThrow();

    // qpdf (decrypt on save, inspect, copy-encryption) accepts the same password.
    const dec = await qpdfDecrypt(enc, 'Müller');
    expect(dec).not.toBeNull();
    expect((await PDFDocument.load(dec!)).isEncrypted).toBe(false);
    const asUser = (await qpdfShowEncryption(enc, 'Müller'))!;
    expect(asUser).toMatchObject({ method: 'AES-128', userMatched: true });
    expect(asUser.perms).toMatchObject({ print: 'low', copy: false });
    expect((await qpdfShowEncryption(enc, 'Größe-Chef'))!.ownerMatched).toBe(true);

    const again = await qpdfCopyEncryption(await sample(), enc, 'Müller');
    const reopened = await open(again, 'Müller');
    expect(reopened.numPages).toBe(2);
    await reopened.loadingTask?.destroy?.();
    expect((await qpdfShowEncryption(again, 'Größe-Chef'))!.ownerMatched).toBe(true);
  });
});

describe('protect-decrypt decrypts the bytes it receives', () => {
  it('keeps typed form values of a password-protected form vector and fillable', async (ctx) => {
    if (!available) return ctx.skip();
    const enc = await qpdfEncrypt(await sample(true), { user: 'reader', owner: 'boss', bits: 256, perms });
    const src = { id: 's1', name: 'form.pdf', bytes: enc, encrypted: true, password: 'reader' } as any;

    // What the forms hook hands on: pdf.js's incremental update, still encrypted.
    const doc = await open(enc, 'reader');
    const fields: Map<string, { id: string; type: string }[]> = await doc.getFieldObjects();
    const widget = fields.get('Name')!.find((w) => w.type === 'text')!;
    doc.annotationStorage.setValue(widget.id, { value: 'Ann' });
    const filled: Uint8Array = await doc.saveDocument();
    await doc.loadingTask?.destroy?.();
    expect((await PDFDocument.load(filled, { ignoreEncryption: true })).isEncrypted).toBe(true);

    const out = await security.decryptSource(src, filled);
    expect(out).toBeInstanceOf(Uint8Array);
    const loaded = await PDFDocument.load(out!, { ignoreEncryption: true });
    expect(loaded.isEncrypted).toBe(false);
    expect(loaded.getForm().getTextField('Name').getText()).toBe('Ann');

    // The cache is per input: the original bytes still decrypt to the original (empty) field.
    const orig = await security.decryptSource(src, enc);
    expect((await PDFDocument.load(orig!)).getForm().getTextField('Name').getText()).toBeUndefined();
    expect(await security.decryptSource(src, filled)).toBe(out);
    // Unencrypted sources are left alone.
    expect(await security.decryptSource({ ...src, encrypted: false, bytes: await sample() }, filled)).toBeUndefined();
  });
});
