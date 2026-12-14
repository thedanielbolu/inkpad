/**
 * Form data commands: Clear Form, Export Form Data (JSON / XFDF), Import Form Data (JSON / XFDF).
 * Values are written to pdf.js annotation storage (by widget id) and the layers are rebuilt.
 */
import type { App } from '../../core/app';
import { stripExt } from '../../core/util';
import { allFields } from './fieldtype';
import type { FormsController } from './layer';
import { currentValues, parseJsonData, parseXfdf, planImport, planReset, toJson, toXfdf, type FormValue } from './values';

const MAX_IMPORT = 20 * 1024 * 1024;

/** Finish typing in a form field (pdf.js commits formatted values on blur). */
function blurField() {
  const a = document.activeElement as HTMLElement | null;
  if (a?.closest?.('.forms-annot')) a.blur();
}

function ensureDoc(app: App) {
  if (app.store.isOpen) return true;
  app.ui.toast('Open a PDF first.', { kind: 'info' });
  return false;
}

async function sourcesOrExplain(app: App, forms: FormsController) {
  const list = await forms.formSources();
  if (!list.length) {
    app.ui.toast(
      allFields(app).length
        ? 'Prepared fields become fillable when you save the document. Save, then reopen it to fill them.'
        : 'This document has no form fields.',
      { kind: 'info', ms: 6000 },
    );
  }
  return list;
}

export async function clearForm(app: App, forms: FormsController) {
  if (!ensureDoc(app)) return;
  const list = await sourcesOrExplain(app, forms);
  if (!list.length) return;
  const ok = await app.ui.confirmDialog('Clear form?', 'Every form field goes back to its default value. This can’t be undone.', { ok: 'Clear Form', danger: true });
  if (!ok) return;
  app.viewer?.commitEdits();
  blurField();
  for (const { src, fields } of list) forms.apply(src, planReset(fields));
  forms.refresh(list.map((l) => l.src.id));
  app.ui.toast('Form cleared.', { kind: 'success' });
}

/** Current values of every field of every form source (the first source wins on duplicate names). */
async function collectValues(app: App, forms: FormsController) {
  const list = await sourcesOrExplain(app, forms);
  const values: Record<string, FormValue> = {};
  for (const { src, fields } of list) {
    const storage = src.pdf.annotationStorage;
    const cur = currentValues(fields, (id) => storage.getRawValue(id) as { value?: unknown } | undefined);
    for (const [k, v] of Object.entries(cur)) if (!(k in values)) values[k] = v;
  }
  return list.length ? values : null;
}

export async function exportData(app: App, forms: FormsController, format: 'json' | 'xfdf') {
  if (!ensureDoc(app)) return;
  blurField();
  const values = await collectValues(app, forms);
  if (!values) return;
  const base = stripExt(app.store.fileName || 'Untitled');
  const text = format === 'json' ? toJson(values) : toXfdf(values, app.outputName());
  const r = await app.platform.saveFile({
    bytes: new TextEncoder().encode(text),
    name: `${base}_data.${format}`,
    saveAs: true,
    mime: format === 'json' ? 'application/json' : 'application/vnd.adobe.xfdf',
    title: 'Export Form Data',
  });
  if (r) app.ui.toast(app.platform.kind === 'web' && !r.handle ? `Downloaded ${r.name}` : `Saved ${r.name}`, { kind: 'success' });
}

export async function importData(app: App, forms: FormsController) {
  if (!ensureDoc(app)) return;
  const list = await sourcesOrExplain(app, forms);
  if (!list.length) return;
  const files = await app.platform.pickFiles({ multiple: false, extensions: ['.json', '.xfdf', '.xml'], title: 'Import Form Data' });
  const file = files[0];
  if (!file) return;
  if (file.bytes.length > MAX_IMPORT) {
    app.ui.toast('That file is too large to be form data.', { kind: 'error' });
    return;
  }
  let data: Record<string, unknown>;
  try {
    const text = new TextDecoder().decode(file.bytes).replace(/^﻿/, '');
    data = text.trimStart().startsWith('<') ? parseXfdf(text) : parseJsonData(text);
  } catch (err) {
    app.reportError(`Could not read “${file.name}”`, err);
    return;
  }
  const matched = new Set<string>();
  const unknownSets: Set<string>[] = [];
  const invalidNames = new Set<string>();
  const touched: string[] = [];
  for (const { src, fields } of list) {
    const plan = planImport(fields, data);
    plan.matched.forEach((n) => matched.add(n));
    plan.invalid.forEach((n) => invalidNames.add(n));
    unknownSets.push(new Set(plan.unknown));
    if (plan.updates.length) {
      forms.apply(src, plan.updates);
      touched.push(src.id);
    }
  }
  const unknown = Object.keys(data).filter((n) => !matched.has(n) && !invalidNames.has(n) && unknownSets.every((s) => s.has(n)));
  // Not a valid state of the field (e.g. "maybe" for a check box): left unchanged, and said so.
  const invalid = [...invalidNames].filter((n) => !matched.has(n));
  const invalidNote = invalid.length
    ? `${invalid.length === 1 ? 'The value' : `${invalid.length} values`} for ${invalid.slice(0, 3).map((n) => `“${n}”`).join(', ')}${invalid.length > 3 ? '…' : ''} ${invalid.length === 1 ? 'is' : 'are'} not a valid choice, so ${invalid.length === 1 ? 'that field was' : 'those fields were'} left unchanged.`
    : '';
  if (!matched.size) {
    app.ui.toast(invalid.length ? `Nothing was imported from “${file.name}”. ${invalidNote}` : `None of the ${Object.keys(data).length} values in “${file.name}” match a field in this form.`, { kind: 'warn', ms: 8000 });
    return;
  }
  forms.refresh(touched);
  const n = matched.size;
  const warn = unknown.length > 0 || invalid.length > 0;
  app.ui.toast(
    `Imported ${n} field${n === 1 ? '' : 's'}${unknown.length ? `; ${unknown.length} value${unknown.length === 1 ? '' : 's'} had no matching field` : ''}.${invalidNote ? ` ${invalidNote}` : ''}`,
    { kind: warn ? 'warn' : 'success', ms: invalid.length ? 9000 : 6000 },
  );
}
