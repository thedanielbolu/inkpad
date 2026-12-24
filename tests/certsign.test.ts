import { describe, expect, it } from 'vitest';
import { App } from '../src/core/app';
import type { Source } from '../src/core/types';
import certsign from '../src/features/certsign';
import { wrapP12 } from '../src/features/certsign/ids';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts, degrees } from 'pdf-lib';
import { createDigitalId, exportDigitalId, fromBase64, importDigitalId, unlockDigitalId, WrongPasswordError, addId, listIds, removeId, type DigitalId } from '../src/features/certsign/ids';
import { SignRefusedError, displayToPdf, layoutAppearance, resolvePlacement, signPdfBytes, widgetRectFor } from '../src/features/certsign/sign';
import { findSignatures, hasSignatures, parsePdfDate, validateSignatures } from '../src/features/certsign/verify';

async function samplePdf(rotate = 0) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) {
    const p = doc.addPage([612, 792]);
    p.drawText(`Page ${i + 1} of a contract`, { x: 72, y: 700, size: 18, font });
    if (rotate) p.setRotation(degrees(rotate));
  }
  return doc.save();
}

let shared: Promise<DigitalId> | null = null;
const PASSWORD = 'correct horse';
const getId = () => (shared ??= createDigitalId({ name: 'Ada Lovelace', email: 'ada@example.com', org: 'Analytical Engines', country: 'GB', password: PASSWORD }));

describe('digital IDs', () => {
  it('requires a local password before storing a passwordless import', async () => {
    const { key, cert } = unlockDigitalId(await getId(), PASSWORD);
    const file = wrapP12(key, [cert], '', 'Test');
    expect(() => importDigitalId(file, '')).toThrow(/password/);
    const id = importDigitalId(file, '', PASSWORD);
    expect(() => unlockDigitalId(id, '')).toThrow(WrongPasswordError);
    expect(unlockDigitalId(id, PASSWORD).cert.serialNumber).toBe(cert.serialNumber);
  }, 60000);

  it('creates a self-signed RSA 2048 / SHA-256 ID valid for 5 years', async () => {
    const id = await getId();
    expect(id.name).toBe('Ada Lovelace');
    expect(id.email).toBe('ada@example.com');
    expect(id.org).toBe('Analytical Engines');
    expect(id.country).toBe('GB');
    expect(id.selfSigned).toBe(true);
    const years = (new Date(id.notAfter).getTime() - new Date(id.notBefore).getTime()) / (365.25 * 86400_000);
    expect(years).toBeGreaterThan(4.9);
    expect(years).toBeLessThan(5.1);
    expect(JSON.stringify(id)).not.toContain(PASSWORD);
    const u = unlockDigitalId(id, PASSWORD);
    expect((u.key as any).n.bitLength()).toBe(2048);
    expect(u.cert.siginfo.algorithmOid).toBe('1.2.840.113549.1.1.11'); // sha256WithRSAEncryption
    expect(() => unlockDigitalId(id, 'nope')).toThrow(WrongPasswordError);
  }, 60000);

  it('exports and re-imports a .p12 with a password check', async () => {
    const id = await getId();
    const p12 = exportDigitalId(id, PASSWORD);
    expect(() => importDigitalId(p12, 'wrong')).toThrow(WrongPasswordError);
    const again = importDigitalId(p12, PASSWORD);
    expect(again.fingerprint).toBe(id.fingerprint);
    expect(again.origin).toBe('imported');
  }, 60000);

  it('stores IDs in settings without passwords and deletes them', async () => {
    const id = await getId();
    const data: Record<string, any> = {};
    const settings = { get: (k: string, f: any) => (k in data ? data[k] : f), set: (k: string, v: any) => (v === undefined ? delete data[k] : (data[k] = v)) };
    addId(settings, id);
    addId(settings, id); // same certificate: replaced, not duplicated
    expect(listIds(settings)).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain(PASSWORD);
    removeId(settings, id.id);
    expect(listIds(settings)).toHaveLength(0);
    expect('certsign.ids' in data).toBe(false);
  }, 60000);
});

describe('signing and validation', () => {
  it('rechecks the saved revision instead of showing the old source signature after Save As', async () => {
    const id = await getId();
    const bytes = await samplePdf();
    const signed = await signPdfBytes(bytes, { p12: fromBase64(id.p12), password: PASSWORD, name: id.name });
    const app = new App();
    certsign.install(app);
    const el = document.createElement('div');
    const unmount = app.registry.panels.find(p => p.id === 'signatures')!.mount(el, app);
    app.store.addSource({ id: 's', bytes: signed, name: 'signed.pdf' } as Source);
    app.store.state.pages = [{ id: 'p', src: 's', index: 0, rotate: 0, w: 612, h: 792, objs: [] }];
    app.store.emit('doc');
    await app.run('validate-signatures');
    expect(el.textContent).toContain('The signature is valid.');
    app.emit('saved', { name: 'copy.pdf', bytes });
    expect(el.textContent).toContain('no digital signatures');
    await app.run('validate-signatures');
    expect(el.textContent).toContain('no digital signatures');
    unmount?.();
  }, 60000);

  it('round-trips literal punctuation in signature details', async () => {
    const id = await getId();
    const reason = 'Review ) team A \\ final (';
    const signed = await signPdfBytes(await samplePdf(), { p12: fromBase64(id.p12), password: PASSWORD, name: id.name, reason });
    await PDFDocument.load(signed);
    expect((await validateSignatures(signed))[0]).toMatchObject({ status: 'valid', reason });
  }, 60000);

  it('rejects non-hex data in the signature contents', async () => {
    const id = await getId();
    const signed = await signPdfBytes(await samplePdf(), { p12: fromBase64(id.p12), password: PASSWORD, name: id.name });
    const [raw] = findSignatures(signed);
    signed[raw.byteRange[2] - 2] = 'Z'.charCodeAt(0);
    expect((await validateSignatures(signed))[0].status).toBe('invalid');
  }, 60000);

  it('signs a document invisibly and validates it', async () => {
    const id = await getId();
    const pdf = await samplePdf();
    expect(hasSignatures(pdf)).toBe(false);
    const signed = await signPdfBytes(pdf, { p12: fromBase64(id.p12), password: PASSWORD, name: id.name, reason: 'I approve this document', location: 'London', contactInfo: id.email });
    expect(hasSignatures(signed)).toBe(true);
    const reports = await validateSignatures(signed);
    expect(reports).toHaveLength(1);
    const r = reports[0];
    expect(r.status).toBe('valid');
    expect(r.digestOk).toBe(true);
    expect(r.signatureOk).toBe(true);
    expect(r.coversWholeFile).toBe(true);
    expect(r.signer?.name).toBe('Ada Lovelace');
    expect(r.signer?.email).toBe('ada@example.com');
    expect(r.signer?.selfSigned).toBe(true);
    expect(r.trusted).toBe(false);
    expect(r.reason).toBe('I approve this document');
    expect(r.location).toBe('London');
    expect(r.digestAlgorithm).toBe('sha256');
    // still a loadable PDF
    const doc = await PDFDocument.load(signed);
    expect(doc.getPageCount()).toBe(2);
  }, 60000);

  it('detects a flipped byte as changed', async () => {
    const id = await getId();
    const signed = await signPdfBytes(await samplePdf(), { p12: fromBase64(id.p12), password: PASSWORD, name: id.name });
    const [raw] = findSignatures(signed);
    const tampered = signed.slice();
    const at = Math.floor(raw.byteRange[1] / 2);
    tampered[at] ^= 0x01;
    const [r] = await validateSignatures(tampered);
    expect(r.status).toBe('changed');
    expect(r.digestOk).toBe(false);
  }, 60000);

  it('reports bytes appended after signing', async () => {
    const id = await getId();
    const signed = await signPdfBytes(await samplePdf(), { p12: fromBase64(id.p12), password: PASSWORD, name: id.name });
    const extra = new TextEncoder().encode('\n% later edit\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    const grown = new Uint8Array(signed.length + extra.length);
    grown.set(signed);
    grown.set(extra, signed.length);
    const [r] = await validateSignatures(grown);
    expect(r.status).toBe('appended');
    expect(r.coversWholeFile).toBe(false);
  }, 60000);

  it('places a visible signature with an appearance on the chosen page', async () => {
    const id = await getId();
    const signed = await signPdfBytes(await samplePdf(), {
      p12: fromBase64(id.p12),
      password: PASSWORD,
      name: id.name,
      reason: 'Approved',
      visible: { pageIndex: 1, rect: { x: 100, y: 600, w: 220, h: 60 } },
    });
    const doc = await PDFDocument.load(signed);
    const annots = doc.getPage(1).node.lookup(PDFName.of('Annots'), PDFArray);
    const widget = annots.lookup(annots.size() - 1, PDFDict);
    const rect = widget.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
    expect(rect).toEqual([100, 132, 320, 192]);
    const ap = widget.lookup(PDFName.of('AP'), PDFDict);
    expect(ap.get(PDFName.of('N'))).toBeDefined();
    expect(doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray)?.size() ?? 0).toBe(0);
    const [r] = await validateSignatures(signed);
    expect(r.status).toBe('valid');
  }, 60000);

  it('maps display coordinates on rotated pages like pdf.js', () => {
    const view = [0, 0, 612, 792];
    // 90°: display is 792 wide, 612 tall; display top-left is the PDF bottom-left corner.
    expect(displayToPdf(view, 90, 0, 0)).toEqual([0, 0]);
    expect(displayToPdf(view, 90, 792, 612)).toEqual([612, 792]);
    expect(displayToPdf(view, 180, 0, 0)).toEqual([612, 0]);
    expect(displayToPdf(view, 270, 0, 0)).toEqual([612, 792]);
    expect(widgetRectFor(view, 90, { x: 10, y: 20, w: 100, h: 40 })).toEqual([20, 10, 60, 110]);
  });

  it('uses the page rotation minus the user rotation for the appearance', async () => {
    const doc = await PDFDocument.load(await samplePdf(90));
    const page = doc.getPage(0);
    // Page saved with /Rotate 90: 90 from the source, user rotation 0.
    expect(resolvePlacement(page, { pageIndex: 0, rect: { x: 0, y: 0, w: 10, h: 10 }, userRotate: 0 }).base).toBe(90);
    // Source /Rotate 0 + user rotation 90 → appearance not rotated (it rotates with the page).
    expect(resolvePlacement(page, { pageIndex: 0, rect: { x: 0, y: 0, w: 10, h: 10 }, userRotate: 90, view: [0, 0, 612, 792], srcRotate: 0, pageSize: { w: 612, h: 792 } }).base).toBe(0);
  });

  it('refuses to sign an encrypted file', async () => {
    const id = await getId();
    const doc = await PDFDocument.load(await samplePdf());
    const enc = doc.context.obj({ Filter: 'Standard', V: 1, R: 2, O: 'x', U: 'y', P: -4 });
    doc.context.trailerInfo.Encrypt = doc.context.register(enc);
    const bytes = await doc.save({ useObjectStreams: false });
    await expect(signPdfBytes(bytes, { p12: fromBase64(id.p12), password: PASSWORD, name: id.name })).rejects.toBeInstanceOf(SignRefusedError);
  }, 60000);

  it('lays out the appearance inside the box', () => {
    const measure = (t: string, s: number) => t.length * s * 0.5;
    const L = layoutAppearance(240, 60, { name: 'Ada Lovelace', reason: 'Approved', date: new Date(2026, 0, 2, 3, 4, 5) }, measure);
    expect(L.wide).toBe(true);
    expect(L.details.lines[0]).toBe('Digitally signed by Ada Lovelace');
    expect(L.details.lines).toContain('Reason: Approved');
    expect(L.name.x + measure('Ada Lovelace', L.name.size)).toBeLessThanOrEqual(L.name.x + L.name.w + 0.01);
    for (const l of L.details.lines) expect(measure(l, L.details.size)).toBeLessThanOrEqual(L.details.w + 0.01);
  });

  it('parses PDF dates with time zones', () => {
    expect(parsePdfDate("D:20261214102233+01'00'")?.toISOString()).toBe('2026-12-14T09:22:33.000Z');
    expect(parsePdfDate('D:20261214102233Z')?.toISOString()).toBe('2026-12-14T10:22:33.000Z');
  });
});

describe('appearance metrics', () => {
  it('measures like pdf-lib and substitutes characters the standard fonts cannot show', async () => {
    const { measureHelvetica, winAnsiSafe } = await import('../src/features/certsign/sign');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const text = 'Digitally signed by Zoë Wołowska';
    const safe = winAnsiSafe(text);
    expect(safe).toBe('Digitally signed by Zoë Wo?owska');
    expect(measureHelvetica(text, 10)).toBeCloseTo(font.widthOfTextAtSize(safe, 10), 6);
    expect(measureHelvetica('Ada Lovelace', 24, true)).toBeCloseTo(bold.widthOfTextAtSize('Ada Lovelace', 24), 6);
  });
});
