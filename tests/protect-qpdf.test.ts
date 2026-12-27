/**
 * qpdf-wasm round trips under Node. Skipped (not failed) when the wasm cannot be loaded here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  ALL_PERMISSIONS,
  configureQpdf,
  qpdfCopyEncryption,
  qpdfDecrypt,
  qpdfEncrypt,
  qpdfShowEncryption,
  runQpdf,
} from '../src/features/protect/qpdf';
import { App } from '../src/core/app';
import { renumber } from '../src/core/garbage';
import { removeLeftovers } from '../src/core/leftovers';
import feature from '../src/features/protect';
import { securityState } from '../src/features/protect/security';

// Built from strings: Vite rewrites `new URL(..., import.meta.url)` into a served asset path.
const root = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, '')).replace(/\/tests\/[^/]*$/, '');
const wasm = `${root}/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm`;
let available = false;

beforeAll(async () => {
  try {
    const mod: any = await import('@neslinesli93/qpdf-wasm');
    const factory = typeof mod.default === 'function' ? mod.default : mod.default?.default || mod;
    configureQpdf(async () => ({ factory, wasm }));
    const r = await runQpdf(() => ['--version'], {});
    available = r.code === 0 && r.output.some((l) => /version/i.test(l));
  } catch (err) {
    console.warn('qpdf-wasm not available under Node; skipping round trips', err);
  }
}, 60000);

afterAll(() => configureQpdf(null));

async function samplePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([300, 300]).drawText('Hello protected world', { x: 20, y: 150, size: 14, font });
  pdf.addPage([300, 300]);
  return pdf.save();
}

describe('qpdf encrypt / decrypt', () => {
  it('round-trips AES-256 with an open password and restrictions', async (ctx) => {
    if (!available) return ctx.skip();
    const plain = await samplePdf();
    const enc = await qpdfEncrypt(plain, { user: 'open sesame', owner: 'owner-pw', bits: 256, perms: { print: 'low', copy: false, modify: false, annotate: true, form: true, assemble: false } });
    expect(new TextDecoder('latin1').decode(enc)).toContain('/Encrypt');
    await expect(PDFDocument.load(enc)).rejects.toThrow();

    expect(await qpdfDecrypt(enc, 'wrong')).toBeNull();
    const dec = await qpdfDecrypt(enc, 'open sesame');
    const doc = await PDFDocument.load(dec!);
    expect(doc.isEncrypted).toBe(false);
    expect(doc.getPageCount()).toBe(2);

    const asUser = (await qpdfShowEncryption(enc, 'open sesame'))!;
    expect(asUser).toMatchObject({ encrypted: true, method: 'AES-256', userMatched: true, ownerMatched: false });
    expect(asUser.perms).toMatchObject({ print: 'low', copy: false, modify: false, annotate: true, assemble: false });
    expect((await qpdfShowEncryption(enc, 'owner-pw'))!.ownerMatched).toBe(true);
    expect(await qpdfShowEncryption(enc, 'nope')).toBeNull();
  });

  it('re-applies the original protection to new bytes (copy-encryption), also for AES-128', async (ctx) => {
    if (!available) return ctx.skip();
    for (const bits of [256, 128] as const) {
      const orig = await qpdfEncrypt(await samplePdf(), { user: 'u1', owner: 'o1', bits, perms: { print: 'none', copy: false, modify: false, annotate: false, form: true, assemble: false } });
      const edited = await samplePdf();
      const re = await qpdfCopyEncryption(edited, orig, 'u1');
      const info = (await qpdfShowEncryption(re, 'o1'))!;
      expect(info.ownerMatched).toBe(true);
      expect(info.method).toBe(bits === 256 ? 'AES-256' : 'AES-128');
      expect(info.perms.print).toBe('none');
      const dec = await qpdfDecrypt(re, 'u1');
      expect((await PDFDocument.load(dec!)).getPageCount()).toBe(2);
    }
  });

  it('opens files protected only by permissions with the empty password', async (ctx) => {
    if (!available) return ctx.skip();
    const enc = await qpdfEncrypt(await samplePdf(), { user: '', owner: 'secret-owner', bits: 256, perms: { print: 'full', copy: false, modify: true, annotate: true, form: true, assemble: true } });
    const info = (await qpdfShowEncryption(enc, ''))!;
    expect(info).toMatchObject({ userMatched: true, ownerMatched: false });
    expect(info.perms.copy).toBe(false);
    const dec = await qpdfDecrypt(enc, '');
    expect((await PDFDocument.load(dec!)).isEncrypted).toBe(false);
    expect((globalThis as any).process?.exitCode ?? 0).toBe(0);
  });

  it('protects a page taken out of a long document', async (ctx) => {
    if (!available) return ctx.skip();
    const pdf = await PDFDocument.load(await samplePdf());
    for (let i = 0; i < 5000; i++) pdf.context.register(pdf.context.obj({ Nothing: i }));
    const before = pdf.getPages().map((p) => p.ref);
    pdf.addPage([300, 300]); // the last one, with a high number
    pdf.removePage(0);
    removeLeftovers(pdf, before, [1, undefined]);
    // qpdf takes high numbers in a small file for a mistake.
    await expect(pdf.save().then((bytes) => qpdfEncrypt(bytes, { user: '', owner: 'o', bits: 256, perms: ALL_PERMISSIONS }))).rejects.toThrow();
    renumber(pdf);
    const enc = await qpdfEncrypt(await pdf.save(), { user: '', owner: 'o', bits: 256, perms: ALL_PERMISSIONS });
    expect((await PDFDocument.load((await qpdfDecrypt(enc, ''))!)).getPageCount()).toBe(2);
  });

  it('decrypts protected sources and re-applies the original protection only on save', async (ctx) => {
    if (!available) return ctx.skip();
    const app = new App();
    app.registerMode({ id: 'protect', label: 'Protect', order: 50 });
    feature.install(app);
    const perms = { print: 'low', copy: false, modify: false, annotate: true, form: true, assemble: false } as const;
    const enc = await qpdfEncrypt(await samplePdf(), { user: 'reader', owner: 'boss', bits: 256, perms });
    const src = { id: 's1', name: 'a.pdf', bytes: enc, pdf: { getPermissions: async () => new Set([4, 0x20]) }, numPages: 2, encrypted: true, password: 'reader' };
    app.store.addSource(src as any);
    app.store.state.pages = [{ id: 'p1', src: 's1', index: 0, rotate: 0, w: 300, h: 300, objs: [] }];
    expect(securityState(app).action).toBe('keep');
    const hooks = Object.fromEntries(app.registry.exportHooks.map((h) => [h.id, h]));

    const dec = (await hooks['protect-decrypt'].prepareSource!(src as any, enc, { purpose: 'save' }, app)) as Uint8Array;
    expect((await PDFDocument.load(dec)).isEncrypted).toBe(false);

    const edited = await samplePdf();
    const saved = await hooks['protect-encrypt'].postProcess!(edited, { purpose: 'save' }, app);
    const info = (await qpdfShowEncryption(saved, 'boss'))!;
    expect(info.ownerMatched).toBe(true);
    expect(info.perms).toMatchObject({ print: 'low', copy: false, modify: false });
    expect((await qpdfShowEncryption(saved, 'reader'))!.userMatched).toBe(true);
    expect(await hooks['protect-encrypt'].postProcess!(edited, { purpose: 'print' }, app)).toBe(edited);

    // Extract pages, Split and Reduce File Size write files too: same protection, no way around the
    // permissions password. Only an explicit opt-out writes plain bytes.
    for (const opts of [{ purpose: 'extract' }, { purpose: 'export' }, { purpose: 'export', protect: true }] as const) {
      const out = await hooks['protect-encrypt'].postProcess!(edited, { ...opts }, app);
      expect(out).not.toBe(edited);
      const i = (await qpdfShowEncryption(out, 'boss'))!;
      expect(i).toMatchObject({ encrypted: true, ownerMatched: true });
      expect(i.perms).toMatchObject({ copy: false, modify: false });
      expect(await qpdfDecrypt(out, 'wrong')).toBeNull();
    }
    expect(await hooks['protect-encrypt'].postProcess!(edited, { purpose: 'extract', protect: false }, app)).toBe(edited);
  });
});
