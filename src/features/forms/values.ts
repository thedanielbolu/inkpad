/**
 * Form values of existing PDF fields, pure helpers (no pdf.js calls):
 *  - read the current values (pdf.js field objects + annotation storage),
 *  - plan "clear" (reset to defaults) and "import" as storage updates per widget id,
 *  - JSON and XFDF serialisation.
 *
 * Value conventions (what the PDF stores): text / combo box -> string; check box and radio ->
 * the on-state export value or "Off"; multi-select list box -> string[].
 * pdf.js annotation storage conventions: text and combo -> {value: string}; list box -> {value:
 * string | string[]}; check box and radio -> {value: boolean} per widget.
 */

import type { FieldValue } from '../../core/types';

/** A widget entry of `pdf.getFieldObjects()` (pdf.js). */
export interface FieldObject {
  id: string;
  name?: string;
  type: string; // 'text' | 'checkbox' | 'radiobutton' | 'combobox' | 'listbox' | 'button' | 'signature'
  value?: any;
  defaultValue?: any;
  exportValues?: any;
  editable?: boolean;
  password?: boolean;
  multipleSelection?: boolean;
  items?: { exportValue?: string; displayValue?: string }[];
  page?: number;
  hidden?: boolean;
  rect?: number[];
  /** Set on a field's own (parent) entry when its widgets are separate kids: not a widget. */
  kidIds?: string[];
}

export type FieldMap = Map<string, FieldObject[]>;
export type FormValue = string | string[];
export type StorageGet = (id: string) => { value?: unknown } | undefined;

export type StorageUpdate = FieldValue;

/** Only changed, non-password widgets. Never persist the whole PDF.js storage object. */
export function recoveryValues(fields: FieldMap, get: StorageGet): StorageUpdate[] {
  const out: StorageUpdate[] = [];
  for (const [, widgets] of valueFields(fields)) for (const w of widgets) {
    if (w.password) continue;
    const value = get(w.id)?.value;
    if (typeof value === 'string' || typeof value === 'boolean' || (Array.isArray(value) && value.every(x => typeof x === 'string')))
      out.push({ id: w.id, value });
  }
  return out;
}

const OFF = 'Off';
const valueTypes = new Set(['text', 'checkbox', 'radiobutton', 'combobox', 'listbox']);

const asArray = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v === null || v === undefined || v === '' ? [] : [String(v)]);
const exportOf = (w: FieldObject) => (typeof w.exportValues === 'string' ? w.exportValues : Array.isArray(w.exportValues) ? String(w.exportValues[0] ?? '') : '');

/** A widget that carries a value (not a push button, signature or a field's own parent entry). */
const isValueWidget = (w: FieldObject) => valueTypes.has(w.type) && !(Array.isArray(w.kidIds) && w.kidIds.length);

/**
 * Fields that carry a value (no push buttons or signatures), in document order, with their value
 * widgets only. pdf.js lists a field whose widgets are separate kids (every radio group, every
 * pdf-lib field) as its own entry first (`type: ''`, `kidIds`), then the widgets: that entry is dropped.
 */
export function valueFields(fields: FieldMap): [string, FieldObject[]][] {
  const out: [string, FieldObject[]][] = [];
  for (const [name, all] of fields) {
    const ws = all.filter(isValueWidget);
    if (ws.length) out.push([name, ws]);
  }
  return out;
}

/**
 * Page indices (of the source) that hold a value widget, or null when pdf.js did not report the
 * page of some widget (callers then treat every page as a possible field page).
 */
export function fieldPages(fields: FieldMap): Set<number> | null {
  const out = new Set<number>();
  for (const [, ws] of valueFields(fields)) {
    for (const w of ws) {
      if (typeof w.page !== 'number' || !Number.isInteger(w.page) || w.page < 0) return null;
      out.add(w.page);
    }
  }
  return out;
}

/** Current value of every field. */
export function currentValues(fields: FieldMap, get: StorageGet): Record<string, FormValue> {
  const out: Record<string, FormValue> = {};
  for (const [name, widgets] of valueFields(fields)) {
    const type = widgets[0].type;
    if (type === 'checkbox' || type === 'radiobutton') {
      let on: string | null = null;
      for (const w of widgets) {
        const stored = get(w.id);
        const ev = exportOf(w);
        const checked = stored && typeof stored.value === 'boolean' ? stored.value : String(w.value ?? OFF) !== OFF && String(w.value) === ev;
        if (checked) {
          on = ev || 'Yes';
          break;
        }
      }
      out[name] = on ?? OFF;
    } else if (type === 'text') {
      const stored = widgets.map((w) => get(w.id)).find((s) => s && s.value !== undefined);
      out[name] = String(stored ? stored.value ?? '' : widgets[0].value ?? '');
    } else {
      const stored = widgets.map((w) => get(w.id)).find((s) => s && s.value !== undefined);
      const vals = asArray(stored ? stored.value : widgets[0].value);
      out[name] = type === 'listbox' && widgets[0].multipleSelection ? vals : vals[0] ?? '';
    }
  }
  return out;
}

/** Check box / radio values that mean "off" and (for a single on-state box) "on", compared lower case. */
const OFF_TOKENS = new Set(['off', 'no', 'n', 'false', '0', '', 'unchecked', 'unselected', 'none']);
const ON_TOKENS = new Set(['true', 'yes', 'y', 'on', '1', 'x', 'checked', 'selected']);

/**
 * Storage updates that set one field to `value` (see the conventions above), or null when the value
 * is not valid for a check box / radio field (not an export value, nor a recognised on / off word).
 */
function updatesFor(widgets: FieldObject[], value: unknown): StorageUpdate[] | null {
  const type = widgets[0].type;
  const out: StorageUpdate[] = [];
  if (type === 'checkbox' || type === 'radiobutton') {
    const s = typeof value === 'boolean' ? (value ? 'true' : OFF) : value === null || value === undefined ? OFF : Array.isArray(value) ? String(value[0] ?? OFF) : String(value);
    const norm = s.trim().toLowerCase();
    const exports = widgets.map(exportOf);
    let target = -1;
    if (norm !== '' && norm !== 'off') {
      // An export value wins over the on / off words (a radio button may be called "No").
      target = exports.findIndex((e) => e === s);
      if (target < 0) target = exports.findIndex((e) => e.trim().toLowerCase() === norm);
      if (target < 0 && !OFF_TOKENS.has(norm)) {
        // true / "Yes" / "On" for a check box whose widgets share one on-state (true: the first one).
        if (type === 'checkbox' && ON_TOKENS.has(norm) && (norm === 'true' || new Set(exports).size === 1)) target = 0;
        else return null;
      }
    }
    const on = target >= 0 ? exports[target] : null;
    widgets.forEach((w, i) => out.push({ id: w.id, value: on !== null && (exports[i] === on || (i === target && !exports[i])) }));
    return out;
  }
  if (type === 'text') {
    const s = Array.isArray(value) ? value.join(', ') : value === null || value === undefined ? '' : String(value);
    for (const w of widgets) out.push({ id: w.id, value: s });
    return out;
  }
  const vals = asArray(value);
  // pdf.js: combo boxes need a string ('' = nothing chosen); list boxes take a string or an array.
  const v = type === 'listbox' ? (widgets[0].multipleSelection ? vals : vals.length ? vals[0] : []) : vals[0] ?? '';
  for (const w of widgets) out.push({ id: w.id, value: v });
  return out;
}

/** Updates that reset every field to its default value (Acrobat "Clear Form"). */
export function planReset(fields: FieldMap): StorageUpdate[] {
  const out: StorageUpdate[] = [];
  for (const [, widgets] of valueFields(fields)) {
    const w0 = widgets[0];
    let dv: unknown = w0.defaultValue;
    if (w0.type === 'checkbox' || w0.type === 'radiobutton') dv = dv === undefined || dv === null || dv === '' ? OFF : dv;
    // A default that is not one of the field's states clears it.
    out.push(...(updatesFor(widgets, dv ?? '') ?? updatesFor(widgets, OFF)!));
  }
  return out;
}

/**
 * Updates that apply imported values (by fully qualified field name). `invalid`: fields that exist
 * but whose value is not one of their states (check box / radio); they are left unchanged.
 */
export function planImport(fields: FieldMap, data: Record<string, unknown>): { updates: StorageUpdate[]; matched: string[]; unknown: string[]; invalid: string[] } {
  const updates: StorageUpdate[] = [];
  const matched: string[] = [];
  const unknown: string[] = [];
  const invalid: string[] = [];
  const byName = new Map(valueFields(fields));
  for (const [name, value] of Object.entries(data)) {
    const widgets = byName.get(name);
    if (!widgets) {
      unknown.push(name);
      continue;
    }
    const u = updatesFor(widgets, value);
    if (!u) {
      invalid.push(name);
      continue;
    }
    matched.push(name);
    updates.push(...u);
  }
  return { updates, matched, unknown, invalid };
}

// ------------------------------------------------------------------ JSON

/** Parse imported JSON: `{name: value}`; nested objects become dotted names. */
export function parseJsonData(text: string): Record<string, unknown> {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The file does not contain form data (expected an object of field names and values).');
  const out: Record<string, unknown> = {};
  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      const name = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v) && depth < 32) walk(v as Record<string, unknown>, name, depth + 1);
      else out[name] = v;
    }
  };
  walk(data, '', 0);
  return out;
}

export function toJson(values: Record<string, FormValue>): string {
  return JSON.stringify(values, null, 2) + '\n';
}

// ------------------------------------------------------------------ XFDF

const xmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface XNode {
  children: Map<string, XNode>;
  value?: FormValue;
}

/** XFDF document (fields nested by name level, as Acrobat writes them). */
export function toXfdf(values: Record<string, FormValue>, fileName = ''): string {
  const root: XNode = { children: new Map() };
  for (const [name, value] of Object.entries(values)) {
    let node = root;
    for (const part of name.split('.')) {
      let next = node.children.get(part);
      if (!next) node.children.set(part, (next = { children: new Map() }));
      node = next;
    }
    node.value = value;
  }
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">'];
  if (fileName) lines.push(`  <f href="${xmlEsc(fileName)}"/>`);
  lines.push('  <fields>');
  const emit = (node: XNode, depth: number) => {
    for (const [part, child] of node.children) {
      const pad = '  '.repeat(depth);
      lines.push(`${pad}<field name="${xmlEsc(part)}">`);
      if (child.value !== undefined) for (const v of Array.isArray(child.value) ? child.value : [child.value]) lines.push(`${pad}  <value>${xmlEsc(v)}</value>`);
      emit(child, depth + 1);
      lines.push(`${pad}</field>`);
    }
  };
  emit(root, 2);
  lines.push('  </fields>', '</xfdf>', '');
  return lines.join('\n');
}

/** Parse XFDF (nested or dotted field names; several <value> elements = multi-select). */
export function parseXfdf(text: string): Record<string, unknown> {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The XFDF file is not valid XML.');
  const root = doc.documentElement;
  if (!root || root.localName !== 'xfdf') throw new Error('This is not an XFDF file.');
  const out: Record<string, unknown> = {};
  const fieldsEl = Array.from(root.children).find((c) => c.localName === 'fields');
  if (!fieldsEl) return out;
  const walk = (el: Element, prefix: string, depth: number) => {
    for (const child of Array.from(el.children)) {
      if (child.localName !== 'field') continue;
      const part = child.getAttribute('name') ?? '';
      const name = prefix ? `${prefix}.${part}` : part;
      const vals = Array.from(child.children).filter((c) => c.localName === 'value' || c.localName === 'value-richtext').map((c) => c.textContent ?? '');
      if (vals.length) out[name] = vals.length > 1 ? vals : vals[0];
      if (depth < 32) walk(child, name, depth + 1);
    }
  };
  walk(fieldsEl, '', 0);
  return out;
}
