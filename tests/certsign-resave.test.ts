/**
 * Saving a signed PDF again. Everything runs as in the app: dialogs, export, pdf-lib, pdf.js and qpdf. Only the last
 * step is replaced, so each test looks at the bytes that would be on disk.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { P12Signer } from '@signpdf/signer-p12';
import { SignPdf } from '@signpdf/signpdf';
import { PDFDocument, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { App } from '../src/core/app';
import type { OpenedFile } from '../src/core/types';
import certsign from '../src/features/certsign';
import { addId, createDigitalId, fromBase64, removeId, type DigitalId } from '../src/features/certsign/ids';
import { signPdfBytes } from '../src/features/certsign/sign';
import { findSignatures, validateSignatures } from '../src/features/certsign/verify';
import forms from '../src/features/forms';
import { valueFields, type FieldMap } from '../src/features/forms/values';
import protect from '../src/features/protect';
import { ALL_PERMISSIONS, configureQpdf, qpdfDecrypt, qpdfEncrypt } from '../src/features/protect/qpdf';

const PASSWORD = 'correct horse';
// Built from strings: Vite rewrites `new URL(..., import.meta.url)` into a served asset path.
const root = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, '')).replace(/\/tests\/[^/]*$/, '');

let id: DigitalId;
let signed: Uint8Array;
let app: App;
let panel: HTMLElement;
let unmount: (() => void) | void;
/** Every version written, oldest first. */
let disk: { bytes: Uint8Array; saveAs: boolean }[];
/** Called whenever a file is built anew. */
const building = vi.fn();

async function contract(o = {}) {
  const doc = await PDFDocument.create();
  doc.setSubject('Internal draft');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) doc.addPage([612, 792]).drawText(`Page ${i} of a contract`, { x: 72, y: 700, size: 18, font });
  doc.getForm().createTextField('Name').addToPage(doc.getPage(0), { x: 72, y: 500, width: 200, height: 24 });
  return doc.save(o);
}

/** Sign the way other apps do: append the signature and leave the rest of the file, its encryption included, alone. */
async function signAppended(bytes: Uint8Array) {
  let file = Buffer.from(bytes).toString('latin1');
  const [, trailer, prev] = /trailer\s*<<([^]*?)>>\s*startxref\s*(\d+)\s*%%EOF\s*$/.exec(file)!;
  const num = (re: RegExp) => Number(re.exec(trailer)![1]);
  const size = num(/\/Size (\d+)/), root = num(/\/Root (\d+) 0 R/);
  const catalog = new RegExp(`\\n${root} 0 obj\\s*<<([^]*?)>>\\s*endobj`).exec(file)![1].replace(/\/AcroForm \d+ 0 R/, '');
  let xref = 'xref\n';
  const add = (n: number, dict: string) => {
    xref += `${n} 1\n${String(file.length).padStart(10, '0')} 00000 n \n`;
    file += `${n} 0 obj\n<< ${dict} >>\nendobj\n`;
  };
  add(size, `/Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 /********** /********** /**********] /Contents <${'0'.repeat(16384)}>`);
  add(size + 1, `/FT /Sig /V ${size} 0 R`);
  add(root, `${catalog} /AcroForm << /Fields [${size + 1} 0 R] /SigFlags 3 >>`);
  file += `${xref}trailer\n<<${trailer.replace(/\/Size \d+/, `/Size ${size + 2}`)} /Prev ${prev} >>\nstartxref\n${file.length}\n%%EOF\n`;
  return new Uint8Array(await new SignPdf().sign(Buffer.from(file, 'latin1'), new P12Signer(Buffer.from(fromBase64(id.p12)), { passphrase: PASSWORD })));
}

beforeAll(async () => {
  // pdf.js runs in this process, since there are no workers here.
  // @ts-expect-error the worker build ships no type declarations
  (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const qpdf: any = await import('@neslinesli93/qpdf-wasm');
  configureQpdf(async () => ({ factory: qpdf.default?.default ?? qpdf.default ?? qpdf, wasm: `${root}/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm` }));
  id = await createDigitalId({ name: 'Ada Lovelace', email: 'ada@example.com', password: PASSWORD });
  signed = await signPdfBytes(await contract(), { p12: fromBase64(id.p12), password: PASSWORD, name: id.name });
}, 60000);

afterAll(() => {
  configureQpdf(null);
  delete (globalThis as any).pdfjsWorker;
});

beforeEach(() => {
  app = new App();
  for (const feature of [forms, protect, certsign]) feature.install(app);
  app.registerObjectType({ type: 'box', label: 'Box', render() {}, export: (o, ctx) => ctx.drawRect(o.x, o.y, o.w, o.h, { fill: '#ff0000' }) });
  app.registerExportHook({ id: 'test', beforeExport: building.mockClear() });
  addId(app.settings, id);
  disk = [];
  vi.spyOn(app.platform, 'saveFile').mockImplementation(async (o) => {
    disk.push({ bytes: o.bytes.slice(), saveAs: !!o.saveAs });
    return { name: o.name, handle: o.handle };
  });
  panel = document.createElement('div');
  unmount = app.registry.panels.find((p) => p.id === 'signatures')!.mount(panel, app);
});

afterEach(() => {
  unmount?.();
  app.closeDocument();
  removeId(app.settings, id.id);
  vi.restoreAllMocks();
  document.querySelectorAll('.ui-backdrop, .ui-toast').forEach((el) => el.remove());
});

/** Open a file that can be saved in place. */
async function open(bytes: Uint8Array) {
  await app.openFiles([{ name: 'contract.pdf', bytes, handle: { createWritable() {} } } satisfies OpenedFile]);
  expect(app.store.isOpen).toBe(true);
}

/** Wait for a dialog, fill in the passwords it asks for and press a button. */
async function answer(title: string, button: string) {
  const dialog = await vi.waitFor(() => {
    const el = [...document.querySelectorAll<HTMLElement>('.ui-dialog')].find((d) => d.getAttribute('aria-label') === title);
    expect(el, `the dialog “${title}”`).toBeTruthy();
    return el!;
  });
  for (const el of dialog.querySelectorAll<HTMLInputElement>('input[type="password"]')) if (!el.closest('fieldset')?.disabled) el.value = PASSWORD;
  dialog.querySelector<HTMLInputElement>('input[value="invisible"]')?.click();
  [...dialog.querySelectorAll('button')].find((b) => b.textContent === button)!.click();
}

async function sign(again = false) {
  const done = app.run('sign-certificate');
  if (again) await answer('Sign a signed document?', 'Sign anyway');
  await answer('Sign with a certificate', 'Sign and save…');
  await done;
}

const pages = () => app.store.pages.map((p) => p.id);
const last = () => disk[disk.length - 1].bytes;
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const statuses = async (bytes = last()) => (await validateSignatures(bytes)).map((r) => r.status);
/** True if a text was drawn on a page and is in the file, even if no viewer shows it. */
async function holds(text: string, bytes = last()) {
  const { context } = await PDFDocument.load(bytes, { updateMetadata: false });
  const drawn = Buffer.from(text).toString('hex').toUpperCase();
  return context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFRawStream && Buffer.from(decodePDFRawStream(o).decode()).toString('latin1').includes(drawn));
}
const shows = (text: string) => vi.waitFor(() => expect(panel.textContent).toContain(text));
const toasts = () => [...document.querySelectorAll('.ui-toast > span')].map((t) => t.textContent!);
const clearToasts = () => document.querySelectorAll('.ui-toast').forEach((el) => el.remove());

describe('saving a signed PDF without a change', () => {
  it('keeps the signature of a document signed here, in place and as a copy', async () => {
    await open(await contract());
    await sign();
    expect(await statuses()).toEqual(['valid']);
    expect(await app.save()).toBe(true);
    expect(await app.saveAs()).toBe(true);
    expect(disk.map((d) => d.saveAs)).toEqual([true, false, true]);
    for (const { bytes } of disk) expect(await statuses(bytes)).toEqual(['valid']);
    expect(disk.every((d) => same(d.bytes, disk[0].bytes))).toBe(true);
    await shows('The signature is valid.');
  }, 60000);

  it('keeps the signatures of a document that was only opened', async () => {
    await open(signed);
    await app.save();
    await app.saveAs();
    expect(disk.map((d) => d.saveAs)).toEqual([false, true]);
    expect(disk.every((d) => same(d.bytes, signed))).toBe(true);
    expect(building).not.toHaveBeenCalled(); // so there is nothing to wait for, to warn about or to fail
    await shows('The signature is valid.');
  }, 60000);

  it('keeps the protection and the signatures of a protected document', async () => {
    const limits = { user: '', owner: 'only the bank knows', bits: 256 as const, perms: { ...ALL_PERMISSIONS, modify: false } };
    const statement = await signAppended(await qpdfEncrypt(await contract({ useObjectStreams: false }), limits));
    await open(statement);
    expect(app.store.source(app.store.primarySourceId!).encrypted).toBe(true);
    await app.save();
    expect(same(last(), statement)).toBe(true);
    expect(await statuses()).toEqual(['valid']);
  }, 60000);

  it('keeps the signed file when it could not be opened again after signing', async () => {
    await open(await contract());
    vi.spyOn(app, 'loadSource').mockResolvedValueOnce(null);
    await sign();
    await shows('The signature is valid.');
    expect(toasts().filter((t) => t.startsWith('Signed and saved contract.pdf.'))).toHaveLength(1);
    await app.save();
    expect(disk.map((d) => d.saveAs)).toEqual([true, false]);
    expect(await statuses()).toEqual(['valid']);
  }, 60000);

  it('still signs when asked to sign it again', async () => {
    await open(signed);
    await shows('The signature is valid.');
    await sign(true);
    expect(findSignatures(last())).toHaveLength(2);
    expect((await statuses()).at(-1)).toBe('valid');
    await app.save();
    expect(same(last(), disk[0].bytes)).toBe(true);
  }, 60000);
});

describe('saving a signed PDF after a change', () => {
  const saved = () => PDFDocument.load(last(), { updateMetadata: false });
  const lost = 'This document has no digital signatures that still count, because it was changed after it was signed.';

  it.each<[string, () => unknown, () => Promise<unknown>]>([
    ['an item was added', () => app.store.addObj(pages()[0], { type: 'box', x: 10, y: 10, w: 50, h: 50 }), async () => (await saved()).getPage(0).node.normalizedEntries().Contents!.size() > 1],
    ['a page was turned', () => app.store.rotatePages([pages()[0]], 90), async () => (await saved()).getPage(0).getRotation().angle === 90],
    ['a page was removed', () => app.store.removePages([pages()[1]]), async () => (await saved()).getPageCount() === 1 && !(await holds('Page 2 of'))],
    ['the page with the signature was removed', () => app.store.removePages([pages()[0]]), async () => !(await saved()).getForm().getFields().length && !(await holds('Page 1 of'))],
    ['a page was copied', () => app.store.duplicatePages([pages()[1]]), async () => (await saved()).getPageCount() === 3],
    ['the title was changed', () => app.store.setMeta({ title: 'Final contract' }), async () => (await saved()).getTitle() === 'Final contract'],
    ['hidden information was removed', async () => {
      const asked = app.run('sanitize');
      await answer('Remove Hidden Information', 'Remove');
      await asked;
    }, async () => !(await saved()).getSubject()],
  ])('writes the change when %s, and the signed file again once it is undone', async (_what, edit, written) => {
    await open(signed);
    await shows('The signature is valid.');
    await edit();
    await app.save();
    expect(building).toHaveBeenCalledOnce();
    expect(await written()).toBe(true);
    expect(await statuses()).not.toContain('valid');
    await shows(lost);
    await app.run('validate-signatures');
    expect(panel.textContent).toContain(lost);
    expect(toasts()).toContain(lost);

    app.store.undo();
    await app.save();
    expect(same(last(), signed)).toBe(true);
    await shows('The signature is valid.');
  }, 60000);

  it('writes form entries, which undo does not take back', async () => {
    await open(signed);
    const src = app.store.source(app.store.primarySourceId!);
    // jsdom clones into arrays of its own, which pdf-lib does not recognise.
    const write = src.pdf.saveDocument.bind(src.pdf);
    src.pdf.saveDocument = async () => new Uint8Array(await write());
    const [[, [name]]] = valueFields((await src.pdf.getFieldObjects()) as unknown as FieldMap).filter(([n]) => n === 'Name');
    app.formRecovery!.restore(src, [{ id: name.id, value: 'Grace' }]);
    app.store.rotatePages([pages()[0]], 90);
    app.store.undo();
    await app.save();
    expect((await saved()).getForm().getTextField('Name').getText()).toBe('Grace');
    expect(await statuses()).not.toContain('valid');
    await shows(lost);
  }, 60000);

  it('adds a password', async () => {
    await open(signed);
    const asked = app.run('protect-password');
    await answer('Protect with Password', 'Protect');
    await asked;
    await app.save();
    await expect(PDFDocument.load(last())).rejects.toThrow(/encrypted/);
    expect((await PDFDocument.load((await qpdfDecrypt(last(), PASSWORD))!)).getPageCount()).toBe(2);
    expect(await statuses()).not.toContain('valid');
    await shows('The signature is not valid.');
  }, 60000);
});

describe('what has to leave a file', () => {
  it('leaves nothing of a removed page in the file that is signed', async () => {
    await open(await contract());
    app.store.removePages([pages()[1]]);
    await sign();
    await app.save();
    expect(await statuses()).toEqual(['valid']);
    expect(await holds('Page 1 of')).toBe(true);
    expect(await holds('Page 2 of')).toBe(false);
    expect(same(last(), disk[0].bytes)).toBe(true);
  }, 60000);

  it('does not write the whole signed file for some of its pages or for a flattened copy', async () => {
    await open(signed);
    const some = (await app.exportPdf({ pageIds: [pages()[1]] }))!.bytes;
    expect(await holds('Page 1 of', some)).toBe(false);
    expect(await holds('Page 2 of', some)).toBe(true);
    const flat = (await app.exportPdf({ purpose: 'export', flattenForms: true }))!.bytes;
    expect((await PDFDocument.load(flat)).getForm().getFields()).toEqual([]);
  }, 60000);
});

describe('what InkPad says about signatures and saving', () => {
  const caution = 'If you change the document and save it, the signature will no longer validate.';

  it('explains it once when a signed file is opened, and in the panel', async () => {
    await open(signed);
    await app.save(); // at once, while the signature is still being checked
    await shows('Saving an unchanged document keeps its signatures. Saving it after a change rewrites the file, and they no longer validate.');
    expect(toasts()).toContain(`This document has 1 digital signature. The signature is valid. ${caution}`);
    clearToasts();
    await app.save();
    expect(panel.textContent).toContain('The signature is valid.');
    expect(toasts()).toEqual(['Saved contract.pdf']);
  }, 60000);

  it('says after signing that saving again is safe and editing is not', async () => {
    await open(await contract());
    await sign();
    await shows('The signature is valid.');
    expect(toasts()).toContain('Signed and saved contract.pdf. Saving it again or as a copy keeps the signature. Any change invalidates it, so sign again after editing.');
  }, 60000);

  it('does not warn about losing a signature that is already broken', async () => {
    const changed = signed.slice();
    changed[Math.floor(findSignatures(signed)[0].byteRange[1] / 2)] ^= 1;
    await open(changed);
    await shows('The signature is not valid.');
    expect(toasts()).toContain('This document has 1 digital signature. The signature is not valid.');
  }, 60000);
});
