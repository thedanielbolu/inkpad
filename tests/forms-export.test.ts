import { describe, expect, it } from 'vitest';
import {
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFTextField,
  degrees,
  type PDFField,
} from 'pdf-lib';
import type { ExportCtx } from '../src/core/export';
import { newField, type FieldKind, type FormFieldObj } from '../src/features/forms/model';
import { exportFormField, flattenForm, guardAppearances, widgetPlacement, type PdfRect } from '../src/features/forms/pdfout';

/** Minimal export context: display (x, y) -> PDF for an unrotated or /Rotate 90 page. */
function ctxFor(out: PDFDocument, size: [number, number], rot: 0 | 90): ExportCtx {
  const pdfPage = out.addPage(size);
  const H = size[1];
  const toPdf = rot === 0 ? (x: number, y: number) => ({ x, y: H - y }) : (x: number, y: number) => ({ x: y, y: x });
  if (rot) pdfPage.setRotation(degrees(rot));
  return {
    out,
    pdfPage,
    rotate: degrees(rot),
    toPdf,
    rectToPdf(x: number, y: number, w: number, h: number) {
      const pts = [toPdf(x, y), toPdf(x + w, y), toPdf(x, y + h), toPdf(x + w, y + h)];
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    },
  } as unknown as ExportCtx;
}

let n = 0;
function field(kind: FieldKind, rect: { x: number; y: number; w: number; h: number }, patch: Partial<FormFieldObj> = {}): FormFieldObj {
  return { ...newField(kind, rect, new Set()), id: `o${++n}`, created: n, ...patch } as FormFieldObj;
}

function widgetRect(f: PDFField, i = 0): PdfRect {
  const r = f.acroField.getWidgets()[i].getRectangle();
  return [r.x, r.y, r.x + r.width, r.y + r.height];
}

function expectRect(actual: PdfRect, expected: PdfRect) {
  actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 4));
}

async function roundTrip(out: PDFDocument) {
  return PDFDocument.load(await out.save());
}

describe('formfield export', () => {
  it('creates real AcroForm fields with the right types, names and rects', async () => {
    const out = await PDFDocument.create();
    const ctx = ctxFor(out, [612, 792], 0);
    const objs = [
      field('text', { x: 72, y: 100, w: 200, h: 24 }, { name: 'Full name', value: 'Jane Doe', required: true, tooltip: 'Your name' }),
      field('checkbox', { x: 72, y: 140, w: 14, h: 14 }, { name: 'Agree', checked: true }),
      field('radio', { x: 72, y: 170, w: 14, h: 14 }, { name: 'Size', exportValue: 'S' }),
      field('radio', { x: 100, y: 170, w: 14, h: 14 }, { name: 'Size', exportValue: 'M', checked: true }),
      field('dropdown', { x: 72, y: 200, w: 150, h: 22 }, { name: 'Country', options: 'France\nJapan\nPeru', value: 'Japan' }),
      field('listbox', { x: 72, y: 240, w: 150, h: 60 }, { name: 'Colors', options: 'Red\nGreen', value: 'Green' }),
      field('date', { x: 300, y: 100, w: 100, h: 22 }, { name: 'When' }),
      field('signature', { x: 300, y: 400, w: 190, h: 44 }, { name: 'Sign here' }),
      field('text', { x: 300, y: 500, w: 200, h: 60 }, { name: 'Notes', multiline: true, readOnly: true, border: false, fontSize: 10 }),
    ];
    for (const o of objs) exportFormField(o, ctx);

    const doc = await roundTrip(out);
    const form = doc.getForm();
    const byName = new Map(form.getFields().map((f) => [f.getName(), f]));
    expect([...byName.keys()].sort()).toEqual(['Agree', 'Colors', 'Country', 'Full name', 'Notes', 'Sign here', 'Size', 'When']);

    const pdfRect = (o: FormFieldObj): PdfRect => [o.x, 792 - o.y - o.h, o.x + o.w, 792 - o.y];

    const name = byName.get('Full name')!;
    expect(name).toBeInstanceOf(PDFTextField);
    expect((name as PDFTextField).getText()).toBe('Jane Doe');
    expect(name.isRequired()).toBe(true);
    expect(name.acroField.dict.lookup(PDFName.of('TU'))?.toString()).toContain('FEFF'); // tooltip as text string
    expectRect(widgetRect(name), pdfRect(objs[0]));

    const agree = byName.get('Agree')!;
    expect(agree).toBeInstanceOf(PDFCheckBox);
    expect((agree as PDFCheckBox).isChecked()).toBe(true);
    expectRect(widgetRect(agree), pdfRect(objs[1]));

    const size = byName.get('Size') as PDFRadioGroup;
    expect(size).toBeInstanceOf(PDFRadioGroup);
    expect(size.getOptions()).toEqual(['S', 'M']);
    expect(size.getSelected()).toBe('M');
    expect(size.acroField.getWidgets().length).toBe(2);
    expectRect(widgetRect(size, 0), pdfRect(objs[2]));
    expectRect(widgetRect(size, 1), pdfRect(objs[3]));

    const country = byName.get('Country') as PDFDropdown;
    expect(country).toBeInstanceOf(PDFDropdown);
    expect(country.getOptions()).toEqual(['France', 'Japan', 'Peru']);
    expect(country.getSelected()).toEqual(['Japan']);

    const colors = byName.get('Colors') as PDFOptionList;
    expect(colors).toBeInstanceOf(PDFOptionList);
    expect(colors.getSelected()).toEqual(['Green']);
    expectRect(widgetRect(colors), pdfRect(objs[5]));

    const when = byName.get('When')!;
    expect(when).toBeInstanceOf(PDFTextField);
    const aa = when.acroField.dict.lookup(PDFName.of('AA'), PDFDict);
    expect(aa.has(PDFName.of('F'))).toBe(true);
    expect(aa.has(PDFName.of('K'))).toBe(true);

    const sig = byName.get('Sign here')!;
    expect(sig).toBeInstanceOf(PDFSignature);
    expectRect(widgetRect(sig), pdfRect(objs[7]));

    const notes = byName.get('Notes') as PDFTextField;
    expect(notes.isMultiline()).toBe(true);
    expect(notes.isReadOnly()).toBe(true);
    expectRect(widgetRect(notes), pdfRect(objs[8]));

    // Every widget is on the page.
    const annots = doc.getPage(0).node.Annots()!;
    expect(annots.size()).toBe(9);
  });

  it('keeps the box and makes the widget upright on a /Rotate 90 page', async () => {
    const out = await PDFDocument.create();
    const ctx = ctxFor(out, [600, 800], 90);
    const o = field('text', { x: 100, y: 50, w: 160, h: 22 }, { name: 'Rotated', value: 'Hello' });
    exportFormField(o, ctx);
    const doc = await roundTrip(out);
    const f = doc.getForm().getTextField('Rotated');
    expectRect(widgetRect(f), [50, 100, 72, 260]);
    const mk = f.acroField.getWidgets()[0].getAppearanceCharacteristics()!;
    expect(mk.getRotation()).toBe(90);
  });

  it('renames fields that collide with fields already in the PDF', async () => {
    const out = await PDFDocument.create();
    const ctx = ctxFor(out, [612, 792], 0);
    out.getForm().createTextField('Text1').addToPage(ctx.pdfPage, { x: 10, y: 10, width: 50, height: 20 });
    exportFormField(field('text', { x: 72, y: 72, w: 100, h: 20 }, { name: 'Text1' }), ctx);
    exportFormField(field('checkbox', { x: 72, y: 120, w: 14, h: 14 }, { name: 'Text1' }), ctx);
    const doc = await roundTrip(out);
    const names = doc.getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['Text1', 'Text1_2', 'Text1_3']);
    expect(doc.getForm().getField('Text1_3')).toBeInstanceOf(PDFCheckBox);
  });

  it('places widgets exactly for every rotation and border width', () => {
    const rect: PdfRect = [40, 60, 240, 90];
    for (const rot of [0, 90, 180, 270]) {
      for (const bw of [0, 1, 2]) {
        const p = widgetPlacement(rect, rot, bw);
        // pdf-lib: width/height grow by bw, then rotateRectangle(x, y, w, h, bw, rot).
        const w = p.width + bw, h = p.height + bw, b = bw / 2;
        const r = rot === 0 ? { x: p.x - b, y: p.y - b, w, h } : rot === 90 ? { x: p.x - h + b, y: p.y - b, w: h, h: w } : rot === 180 ? { x: p.x - w + b, y: p.y - h + b, w, h } : { x: p.x - b, y: p.y - w + b, w: h, h: w };
        expectRect([r.x, r.y, r.x + r.w, r.y + r.h], rect);
      }
    }
  });

  it('saves values the standard fonts cannot draw (reader regenerates them)', async () => {
    const out = await PDFDocument.create();
    const ctx = ctxFor(out, [612, 792], 0);
    exportFormField(field('text', { x: 72, y: 100, w: 200, h: 24 }, { name: 'Kanji', value: '日本語' }), ctx);
    exportFormField(field('listbox', { x: 72, y: 140, w: 200, h: 60 }, { name: 'Cyr', options: 'Да\nНет', value: 'Да' }), ctx);
    // A field from "another tool" without appearances and a value Helvetica cannot encode.
    const raw = out.getForm().createTextField('Raw');
    raw.addToPage(ctx.pdfPage, { x: 300, y: 300, width: 100, height: 20 });
    raw.setText('Ωμέγα');
    expect(guardAppearances(out)).toBe(1);
    const doc = await roundTrip(out);
    const form = doc.getForm();
    expect(form.getTextField('Kanji').getText()).toBe('日本語');
    expect(form.getOptionList('Cyr').getSelected()).toEqual(['Да']);
    expect(form.getTextField('Raw').getText()).toBe('Ωμέγα');
    expect(form.acroForm.dict.lookup(PDFName.of('NeedAppearances'))?.toString()).toBe('true');
  });

  it('flattens filled fields into page content and removes the form', async () => {
    const out = await PDFDocument.create();
    const ctx = ctxFor(out, [612, 792], 0);
    exportFormField(field('text', { x: 72, y: 100, w: 200, h: 24 }, { name: 'A', value: 'Flat' }), ctx);
    exportFormField(field('checkbox', { x: 72, y: 140, w: 14, h: 14 }, { name: 'B', checked: true }), ctx);
    exportFormField(field('signature', { x: 72, y: 200, w: 150, h: 40 }, { name: 'C' }), ctx);
    const doc = await roundTrip(out);
    expect(flattenForm(doc)).toBe(0);
    const again = await roundTrip(doc);
    expect(again.catalog.lookup(PDFName.of('AcroForm'))).toBeUndefined();
    expect(again.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    const xobjects = again.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects.keys().length).toBe(3);
    void PDFNumber;
  });
});
