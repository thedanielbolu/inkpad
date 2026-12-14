/**
 * PDF output for forms:
 *  - `exportFormField`: a prepared 'formfield' object becomes a real AcroForm field (pdf-lib form API)
 *    whose widget covers exactly the box shown in the editor, upright like the page content
 *    (/MK /R = the source page's own rotation).
 *  - `flattenForm`: burns every field's current appearance into its page and removes the fields,
 *    one field at a time so a broken field never aborts the whole save.
 */
import {
  AnnotationFlags,
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
  TextAlignment,
  concatTransformationMatrix,
  degrees,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setFillingRgbColor,
  setLineWidth,
  setStrokingRgbColor,
  fill as fillOp,
  stroke as strokeOp,
  type PDFCheckBox,
  type PDFDropdown,
  type PDFField,
  type PDFFont,
  type PDFForm,
  type PDFOptionList,
  type PDFPage,
  type PDFRadioGroup,
  type PDFTextField,
} from 'pdf-lib';
import type { ExportCtx } from '../../core/export';
import { DATE_FORMAT, KINDS, fontSizeOf, matchChoice, normKind, optionList, sanitizeName, uniqueName, type FieldKind, type FormFieldObj } from './model';

export type PdfRect = [number, number, number, number];

/**
 * pdf-lib's createWidget grows the box by the border width and rotates it around (x, y). Returns the
 * x/y/width/height to pass so the final /Rect is exactly `rect` ([llx, lly, urx, ury] in PDF space).
 */
export function widgetPlacement(rect: PdfRect, rot: number, bw: number) {
  const [x1, y1, x2, y2] = rect;
  const W = Math.max(1, x2 - x1), H = Math.max(1, y2 - y1);
  const b = bw / 2;
  const r = ((Math.round(rot / 90) * 90) % 360 + 360) % 360;
  const side = (n: number) => Math.max(0.5, n - bw);
  switch (r) {
    case 90:
      return { x: x1 + W - b, y: y1 + b, width: side(H), height: side(W), rotate: 90 };
    case 180:
      return { x: x1 + W - b, y: y1 + H - b, width: side(W), height: side(H), rotate: 180 };
    case 270:
      return { x: x1 + b, y: y1 + H - b, width: side(H), height: side(W), rotate: 270 };
    default:
      return { x: x1 + b, y: y1 + b, width: side(W), height: side(H), rotate: 0 };
  }
}

interface Created {
  kind: FieldKind;
  name: string;
  field: PDFField | null;
}

interface Run {
  form: PDFForm;
  /** Names of the fields the document had before this export added any. */
  existing: Set<string>;
  /** Requested name -> field created for it during this export. */
  created: Map<string, Created>;
  used: Set<string>;
  font: PDFFont;
}

const runs = new WeakMap<PDFDocument, Run>();

function runFor(out: PDFDocument): Run {
  let run = runs.get(out);
  if (!run) {
    const form = out.getForm();
    const existing = new Set<string>();
    for (const f of form.getFields()) {
      try {
        existing.add(f.getName());
      } catch {
        /* nameless field */
      }
    }
    run = { form, existing, created: new Map(), used: new Set(), font: form.getDefaultFont() };
    runs.set(out, run);
  }
  return run;
}

/** True when the standard font used for appearances can encode every string. */
function encodable(font: PDFFont, strings: string[]) {
  try {
    for (const s of strings) if (s) font.encodeText(s);
    return true;
  } catch {
    return false;
  }
}

function needAppearances(form: PDFForm, field: PDFField) {
  form.markFieldAsClean(field.ref);
  form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
}

function setCommon(field: PDFField, o: FormFieldObj) {
  if (o.required) field.enableRequired();
  if (o.readOnly) field.enableReadOnly();
  const tip = String(o.tooltip ?? '').trim();
  if (tip) field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(tip));
}

const ALIGN: Record<string, TextAlignment> = { left: TextAlignment.Left, center: TextAlignment.Center, right: TextAlignment.Right };
const BORDER = rgb(0.25, 0.25, 0.25);

/** Write one prepared field into the output PDF. */
export function exportFormField(o: FormFieldObj, ctx: ExportCtx) {
  const kind = normKind(o.kind);
  const run = runFor(ctx.out);
  const { form, font } = run;
  const page = ctx.pdfPage;
  const rect = ctx.rectToPdf(o.x, o.y, Math.max(1, o.w), Math.max(1, o.h)) as PdfRect;
  const rot = ((Math.round((ctx.rotate?.angle ?? 0) / 90) * 90) % 360 + 360) % 360;
  const bw = o.border === false ? 0 : 1;
  const place = widgetPlacement(rect, rot, bw);
  const look = {
    x: place.x,
    y: place.y,
    width: place.width,
    height: place.height,
    rotate: degrees(place.rotate),
    borderWidth: bw,
    borderColor: bw ? BORDER : undefined,
    backgroundColor: o.fill ? rgb(1, 1, 1) : undefined,
    textColor: rgb(0, 0, 0),
  };

  // Name: same-name fields of the same kind share one field (radio groups, or linked copies);
  // anything colliding with another kind or with a field already in the PDF gets a suffix.
  const requested = sanitizeName(o.name) || KINDS[kind].prefix;
  const prev = run.created.get(requested);
  let reuse: PDFField | null = null;
  let name = requested;
  if (prev && prev.kind === kind && kind !== 'signature' && prev.field) {
    reuse = prev.field;
    name = prev.name;
  } else if (prev || run.existing.has(requested) || run.used.has(requested)) {
    name = uniqueName(requested, new Set([...run.existing, ...run.used]));
  }
  const remember = (field: PDFField | null) => {
    run.used.add(name);
    if (!run.created.has(requested)) run.created.set(requested, { kind, name, field });
  };

  switch (kind) {
    case 'text':
    case 'date': {
      const tf = (reuse as PDFTextField | null) ?? form.createTextField(name);
      const value = String(o.value ?? '');
      const multiline = kind === 'text' && !!o.multiline;
      const text = multiline ? value : value.replace(/\r?\n/g, ' ');
      const ok = encodable(font, [text]);
      if (!reuse) {
        if (multiline) tf.enableMultiline();
        tf.setAlignment(ALIGN[o.align || 'left'] ?? TextAlignment.Left);
        setCommon(tf, o);
        if (kind === 'date') addDateActions(ctx.out, tf);
        if (text && ok) tf.setText(text);
      }
      tf.addToPage(page, look);
      if (!reuse) {
        // The /DA font entry exists once a widget has an appearance.
        const size = fontSizeOf(o);
        if (size) tf.setFontSize(size);
        if (text && !ok) {
          tf.setText(text);
          needAppearances(form, tf);
        }
      }
      remember(tf);
      break;
    }
    case 'checkbox': {
      const cb = (reuse as PDFCheckBox | null) ?? form.createCheckBox(name);
      if (!reuse) setCommon(cb, o);
      cb.addToPage(page, look);
      if (o.checked) cb.check();
      remember(cb);
      break;
    }
    case 'radio': {
      const rg = (reuse as PDFRadioGroup | null) ?? form.createRadioGroup(name);
      if (!reuse) setCommon(rg, o);
      const taken = new Set(rg.getOptions());
      const option = uniqueName(sanitizeExport(o.exportValue) || 'Choice1', taken);
      rg.addOptionToPage(option, page, look);
      // pdf-lib always gives radios a white background and black border: honour the field's look.
      const widgets = rg.acroField.getWidgets();
      const mk = widgets[widgets.length - 1]?.getAppearanceCharacteristics();
      if (mk) {
        if (!o.fill) mk.dict.delete(PDFName.of('BG'));
        if (!bw) mk.dict.delete(PDFName.of('BC'));
        rg.updateAppearances();
      }
      if (o.checked) rg.select(option);
      remember(rg);
      break;
    }
    case 'dropdown':
    case 'listbox': {
      const choices = optionList(o);
      // The default as an option's own spelling ("yes" selects "Yes"); a value matching no option
      // cannot be selected (the editor shows it as invalid).
      const value = matchChoice(o, choices) ?? '';
      const ok = encodable(font, kind === 'listbox' ? [...choices, value] : [value]);
      const field = (reuse as PDFDropdown | PDFOptionList | null) ?? (kind === 'dropdown' ? form.createDropdown(name) : form.createOptionList(name));
      if (!reuse) {
        setCommon(field, o);
        if (ok) {
          field.setOptions(choices);
          if (value && choices.includes(value)) field.select(value);
        }
      }
      field.addToPage(page, look);
      if (!reuse) {
        const size = fontSizeOf(o);
        if (size) field.setFontSize(size);
        if (!ok) {
          field.setOptions(choices);
          if (value && choices.includes(value)) field.select(value);
          needAppearances(form, field);
        }
      }
      remember(field);
      break;
    }
    case 'signature': {
      addSignatureField(ctx.out, form, page, name, rect, rot, o, bw);
      remember(null);
      break;
    }
  }
}

function sanitizeExport(v: unknown) {
  return String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
}

/** Acrobat date formatting (keystroke + format actions); readers without JavaScript just see text. */
function addDateActions(out: PDFDocument, tf: PDFTextField) {
  const js = (code: string) => out.context.obj({ S: 'JavaScript', JS: PDFHexString.fromText(code) });
  tf.acroField.dict.set(
    PDFName.of('AA'),
    out.context.obj({ K: js(`AFDate_KeystrokeEx("${DATE_FORMAT}");`), F: js(`AFDate_FormatEx("${DATE_FORMAT}");`) }),
  );
}

/** pdf-lib cannot create signature fields: build the merged field/widget dictionary by hand. */
function addSignatureField(out: PDFDocument, form: PDFForm, page: PDFPage, name: string, rect: PdfRect, rot: number, o: FormFieldObj, bw: number) {
  const c = out.context;
  const [x1, y1, x2, y2] = rect;
  const W = x2 - x1, H = y2 - y1;
  const mk: Record<string, any> = { R: rot };
  if (bw) mk.BC = [0.25, 0.25, 0.25];
  if (o.fill) mk.BG = [1, 1, 1];
  const dict: Record<string, any> = {
    Type: 'Annot',
    Subtype: 'Widget',
    FT: 'Sig',
    T: PDFHexString.fromText(name),
    Rect: [x1, y1, x2, y2],
    F: AnnotationFlags.Print,
    P: page.ref,
    MK: mk,
  };
  if (bw) dict.BS = { W: bw, S: 'S' };
  const ff = (o.readOnly ? 1 : 0) | (o.required ? 2 : 0);
  if (ff) dict.Ff = ff;
  const tip = String(o.tooltip ?? '').trim();
  if (tip) dict.TU = PDFHexString.fromText(tip);
  if (bw || o.fill) {
    const ops = [pushGraphicsState()];
    if (o.fill) ops.push(setFillingRgbColor(1, 1, 1), rectangle(0, 0, W, H), fillOp());
    if (bw) ops.push(setStrokingRgbColor(0.25, 0.25, 0.25), setLineWidth(bw), rectangle(bw / 2, bw / 2, Math.max(0, W - bw), Math.max(0, H - bw)), strokeOp());
    ops.push(popGraphicsState());
    const ap = c.formXObject(ops, { BBox: [0, 0, W, H], Resources: {} });
    dict.AP = { N: c.register(ap) };
  }
  const ref = c.register(c.obj(dict));
  page.node.addAnnot(ref);
  form.acroForm.addField(ref);
}

// ------------------------------------------------------------------ flattening

function numbers(arr: unknown, n: number): number[] | null {
  if (!(arr instanceof PDFArray) || arr.size() < n) return null;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = arr.lookup(i);
    if (!(v instanceof PDFNumber)) return null;
    out.push(v.asNumber());
  }
  return out;
}

/** Matrix mapping the appearance's (transformed) BBox onto the widget rect (PDF 32000 §12.5.5). */
function appearanceMatrix(out: PDFDocument, apRef: PDFRef, r: { x: number; y: number; width: number; height: number }): number[] {
  const stream = out.context.lookup(apRef);
  const dict = stream instanceof PDFStream ? stream.dict : stream instanceof PDFDict ? stream : null;
  const bbox = dict ? numbers(dict.lookup(PDFName.of('BBox')), 4) : null;
  const m = (dict ? numbers(dict.lookup(PDFName.of('Matrix')), 6) : null) || [1, 0, 0, 1, 0, 0];
  if (!bbox) return [1, 0, 0, 1, r.x, r.y];
  const pts = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[0], bbox[3]],
    [bbox[2], bbox[3]],
  ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const bw = Math.max(...xs) - minX, bh = Math.max(...ys) - minY;
  const sx = bw > 1e-6 ? r.width / bw : 1;
  const sy = bh > 1e-6 ? r.height / bh : 1;
  return [sx, 0, 0, sy, r.x - minX * sx, r.y - minY * sy];
}

/**
 * Flatten all form fields of `pdf` into page content. Returns the number of fields that could not be
 * flattened (they are left in place).
 */
export function flattenForm(pdf: PDFDocument): number {
  if (!pdf.catalog.lookup(PDFName.of('AcroForm'))) return 0;
  const form = pdf.getForm();
  const anyForm = form as any;
  let font: PDFFont | undefined;
  try {
    font = form.getDefaultFont();
  } catch {
    font = undefined;
  }
  const fields = form.getFields();
  for (const f of fields) {
    try {
      if (f.needsAppearancesUpdate()) (f as any).defaultUpdateAppearances(font);
    } catch (err) {
      console.warn('[inkpad] forms: could not update appearance of', safeName(f), err);
    }
  }
  let failed = 0;
  for (const field of fields) {
    try {
      for (const widget of field.acroField.getWidgets()) {
        const flags = widget.getFlags();
        const hidden = (flags & AnnotationFlags.Hidden) !== 0 || (flags & AnnotationFlags.NoView) !== 0;
        const page: PDFPage = anyForm.findWidgetPage(widget);
        if (hidden) continue;
        let apRef: PDFRef | null = null;
        try {
          apRef = anyForm.findWidgetAppearanceRef(field, widget);
        } catch {
          apRef = null; // no appearance (e.g. an empty signature field): nothing to draw
        }
        if (!apRef) continue;
        const key = page.node.newXObject('FlatWidget', apRef);
        const m = appearanceMatrix(pdf, apRef, widget.getRectangle());
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(m[0], m[1], m[2], m[3], m[4], m[5]), drawObject(key), popGraphicsState());
      }
      removeField(pdf, form, field);
    } catch (err) {
      failed++;
      console.warn('[inkpad] forms: could not flatten field', safeName(field), err);
    }
  }
  try {
    if (!form.getFields().length) pdf.catalog.delete(PDFName.of('AcroForm'));
  } catch {
    /* keep the AcroForm */
  }
  return failed;
}

/**
 * pdf-lib regenerates missing / outdated field appearances when saving, and one field it cannot draw
 * (text outside the standard fonts' character set) makes the whole save fail. Pre-run that update one
 * field at a time; a field that fails gets empty appearances and /NeedAppearances so readers draw it.
 * Returns the number of fields left to the reader.
 */
export function guardAppearances(pdf: PDFDocument): number {
  if (!pdf.catalog.lookup(PDFName.of('AcroForm'))) return 0;
  const form = pdf.getForm();
  let font: PDFFont | undefined;
  try {
    font = form.getDefaultFont();
  } catch {
    return 0;
  }
  let deferred = 0;
  for (const field of form.getFields()) {
    let needs = false;
    try {
      needs = field.needsAppearancesUpdate();
      if (needs) (field as any).defaultUpdateAppearances(font);
    } catch {
      if (!needs) continue;
      deferred++;
      try {
        for (const w of field.acroField.getWidgets()) {
          const r = w.getRectangle();
          const empty = pdf.context.formXObject([], { BBox: [0, 0, r.width, r.height], Resources: {} });
          if (!(w.getAppearances()?.normal instanceof PDFStream)) w.setNormalAppearance(pdf.context.register(empty));
        }
        needAppearances(form, field);
      } catch (err) {
        console.warn('[inkpad] forms: could not prepare field', safeName(field), err);
      }
    }
  }
  return deferred;
}

/**
 * Remove a field and its widgets. (pdf-lib's PDFForm.removeField looks widgets up by their appearance
 * ref, so separate widget annotations stay on the page; remove them by their own ref.)
 */
function removeField(pdf: PDFDocument, form: PDFForm, field: PDFField) {
  const anyForm = form as any;
  const pages = new Set<PDFPage>();
  for (const widget of field.acroField.getWidgets()) {
    let page: PDFPage | undefined;
    try {
      page = anyForm.findWidgetPage(widget);
    } catch {
      page = undefined;
    }
    const ref = pdf.context.getObjectRef(widget.dict);
    for (const p of page ? [page] : pdf.getPages()) {
      if (ref) p.node.removeAnnot(ref);
      pages.add(p);
    }
  }
  for (const p of pages) p.node.removeAnnot(field.ref);
  form.acroForm.removeField(field.acroField);
  const kids = field.acroField.normalizedEntries().Kids;
  for (let i = 0, n = kids.size(); i < n; i++) {
    const kid = kids.get(i);
    if (kid instanceof PDFRef) pdf.context.delete(kid);
  }
  pdf.context.delete(field.ref);
}

function safeName(f: PDFField) {
  try {
    return f.getName();
  } catch {
    return '?';
  }
}
