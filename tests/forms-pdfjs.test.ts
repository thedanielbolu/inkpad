// @vitest-environment node
/**
 * Forms against the real pdf.js (legacy build, in-process worker) and qpdf-wasm: field objects of
 * forms with separate widget kids, writing values into protected forms, own-canvas annotations.
 * The qpdf round trip is skipped (not failed) when the wasm cannot be loaded here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { configureQpdf, qpdfDecrypt, qpdfEncrypt, runQpdf } from '../src/features/protect/qpdf';
import { canvasHostBoxes } from '../src/features/forms/layer';
import { currentValues, fieldPages, planImport, planReset, valueFields, type FieldMap } from '../src/features/forms/values';

const root = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, '')).replace(/\/tests\/[^/]*$/, '');
const wasm = `${root}/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm`;
let qpdf = false;

beforeAll(async () => {
  try {
    const mod: any = await import('@neslinesli93/qpdf-wasm');
    const factory = typeof mod.default === 'function' ? mod.default : mod.default?.default || mod;
    configureQpdf(async () => ({ factory, wasm }));
    qpdf = (await runQpdf(() => ['--version'], {})).code === 0;
  } catch (err) {
    console.warn('qpdf-wasm not available under Node; skipping the protected-form round trip', err);
  }
}, 60000);

afterAll(() => configureQpdf(null));

async function pdfjs() {
  const lib: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // In-process worker (no Worker in Node).
  // @ts-expect-error the worker build ships no type declarations
  if (!(globalThis as any).pdfjsWorker) (globalThis as any).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return lib;
}

async function open(bytes: Uint8Array) {
  const lib = await pdfjs();
  return lib.getDocument({ data: bytes.slice(), isEvalSupported: false, enableXfa: false }).promise;
}

/** A pdf-lib form (separate widget kids for every field, like Inkpad's own prepared forms). */
async function samples() {
  const pdf = await PDFDocument.create();
  const p1 = pdf.addPage([300, 300]);
  const p2 = pdf.addPage([300, 300]);
  const form = pdf.getForm();
  form.createTextField('Name').addToPage(p1, { x: 10, y: 10, width: 120, height: 20 });
  const g = form.createRadioGroup('Gender');
  g.addOptionToPage('Male', p1, { x: 10, y: 50, width: 12, height: 12 });
  g.addOptionToPage('Female', p1, { x: 40, y: 50, width: 12, height: 12 });
  g.select('Male');
  const agree = form.createCheckBox('Agree');
  agree.addToPage(p2, { x: 10, y: 90, width: 12, height: 12 });
  agree.check();
  return pdf;
}

describe('forms with pdf.js field objects', () => {
  it('exports, imports and clears radio groups and fields with widget kids', async () => {
    const doc = await open(await (await samples()).save());
    const fields = (await doc.getFieldObjects()) as FieldMap;
    // pdf.js lists the field itself first (no type, kidIds), then its widgets.
    expect(fields.get('Gender')![0]).toMatchObject({ type: '' });
    expect(valueFields(fields).map(([n, ws]) => [n, ws.map((w) => w.type)])).toEqual([
      ['Name', ['text']],
      ['Gender', ['radiobutton', 'radiobutton']],
      ['Agree', ['checkbox']],
    ]);
    expect(fieldPages(fields)).toEqual(new Set([0, 1]));

    const storage = doc.annotationStorage;
    const get = (id: string) => storage.getRawValue(id) as { value?: unknown } | undefined;
    expect(currentValues(fields, get)).toEqual({ Name: '', Gender: 'Male', Agree: 'Yes' });

    const plan = planImport(fields, { Name: 'Zoë', Gender: 'Female', Agree: 'No' });
    expect(plan).toMatchObject({ matched: ['Name', 'Gender', 'Agree'], unknown: [], invalid: [] });
    for (const u of plan.updates) storage.setValue(u.id, { value: u.value });
    expect(currentValues(fields, get)).toEqual({ Name: 'Zoë', Gender: 'Female', Agree: 'Off' });

    const saved = await PDFDocument.load(await doc.saveDocument());
    expect(saved.getForm().getTextField('Name').getText()).toBe('Zoë');
    expect(saved.getForm().getRadioGroup('Gender').getSelected()).toBe('Female');
    expect(saved.getForm().getCheckBox('Agree').isChecked()).toBe(false);

    // Clear Form reaches every field (defaults: none set, so empty / off).
    const reset = planReset(fields);
    expect(reset.map((u) => u.id).sort()).toEqual(valueFields(fields).flatMap(([, ws]) => ws.map((w) => w.id)).sort());
    for (const u of reset) storage.setValue(u.id, { value: u.value });
    expect(currentValues(fields, get)).toEqual({ Name: '', Gender: 'Off', Agree: 'Off' });
    await doc.loadingTask?.destroy?.();
  });

  it('writes the values of a protected form so the decrypt step keeps them (forms runs before protect-decrypt)', async (ctx) => {
    if (!qpdf) return ctx.skip();
    const perms = { print: 'full', copy: false, modify: false, annotate: true, form: true, assemble: false } as const;
    // Permissions-only protection: empty open password, opens without a prompt.
    const enc = await qpdfEncrypt(await (await samples()).save(), { user: '', owner: 'owner-pw', bits: 256, perms });
    const doc = await open(enc);
    const fields = (await doc.getFieldObjects()) as FieldMap;
    for (const u of planImport(fields, { Name: 'Ann', Gender: 'Female' }).updates) doc.annotationStorage.setValue(u.id, { value: u.value });

    // forms prepareSource: pdf.js writes an incremental update that is still encrypted...
    const filled: Uint8Array = await doc.saveDocument();
    expect((await PDFDocument.load(filled, { ignoreEncryption: true })).isEncrypted).toBe(true);
    // ...then protect-decrypt decrypts the bytes it receives: fields, text and values survive.
    const dec = await qpdfDecrypt(filled, '');
    expect(dec).not.toBeNull();
    const out = await PDFDocument.load(dec!, { ignoreEncryption: true });
    expect(out.isEncrypted).toBe(false);
    expect(out.getForm().getTextField('Name').getText()).toBe('Ann');
    expect(out.getForm().getRadioGroup('Gender').getSelected()).toBe('Female');
    await doc.loadingTask?.destroy?.();
  });
});

describe('own-canvas annotations on form pages', () => {
  it('gives a sticky note (drawn on its own canvas) a host box where pdf.js would place it', async () => {
    const pdf = await samples();
    const page = pdf.getPage(0);
    const ap = pdf.context.register(pdf.context.stream('1 1 0 rg 0 0 20 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] }));
    const note = pdf.context.register(
      pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 200, 120, 220], Contents: PDFString.of('Check this'), F: 4, AP: { N: ap } }),
    );
    page.node.addAnnot(note);
    expect(page.node.lookup(PDFName.of('Annots'))).toBeTruthy();

    const doc = await open(await pdf.save());
    const pdfPage = await doc.getPage(1);
    const all = (await pdfPage.getAnnotations({ intent: 'display' })) as any[];
    const sticky = all.find((a) => a.subtype === 'Text')!;
    expect(sticky.hasOwnCanvas).toBe(true);
    const widgets = new Set(all.filter((a) => a.subtype === 'Widget').map((a) => String(a.id)));
    const boxes = canvasHostBoxes(all, pdfPage.view, widgets);
    expect(boxes.map((b) => b.id)).toContain(String(sticky.id));
    const box = boxes.find((b) => b.id === String(sticky.id))!;
    expect(box.left).toBeCloseTo(100 / 3, 3);
    expect(box.top).toBeCloseTo((80 / 300) * 100, 3);
    expect(box.width).toBeCloseTo((20 / 300) * 100, 3);
    expect(box.height).toBeCloseTo((20 / 300) * 100, 3);
    expect(box.noRotate).toBe(true);
    await doc.loadingTask?.destroy?.();
  });
});
