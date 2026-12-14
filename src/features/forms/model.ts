/**
 * Prepared form fields ('formfield' objects): data model, defaults and naming rules. Pure (no DOM,
 * no pdf.js) so it can be unit-tested.
 *
 * A formfield is a design-time box placed with the field tools in Prepare Form (mode 'edit'). On
 * save it becomes a real AcroForm field (see pdfout.ts). Radio buttons that share a name form one
 * group; every other kind has a unique name.
 */
import type { Obj } from '../../core/types';

export const FORMFIELD = 'formfield';

export type FieldKind = 'text' | 'checkbox' | 'radio' | 'dropdown' | 'listbox' | 'date' | 'signature';
export type FieldAlign = 'left' | 'center' | 'right';

export interface FormFieldObj extends Obj {
  type: 'formfield';
  kind: FieldKind;
  /** Field name (unique except for radio buttons, where the name is the group). */
  name: string;
  tooltip?: string;
  required?: boolean;
  readOnly?: boolean;
  /** Default value (text, date, dropdown, list box). */
  value?: string;
  /** Checked by default (checkbox, radio). */
  checked?: boolean;
  /** On-state value of a radio button (unique within its group). */
  exportValue?: string;
  /** Font size in points; 0 = auto. */
  fontSize?: number;
  multiline?: boolean;
  align?: FieldAlign;
  /** Choices, one per line (dropdown, list box). */
  options?: string;
  /** Thin dark border (default on). */
  border?: boolean;
  /** White background (default off). */
  fill?: boolean;
}

export interface KindInfo {
  label: string;
  /** Auto-name prefix (Acrobat style: Text1, Check Box1, Group1...). */
  prefix: string;
  /** Default size in points when placed with a click. */
  w: number;
  h: number;
}

export const KINDS: Record<FieldKind, KindInfo> = {
  text: { label: 'Text field', prefix: 'Text', w: 160, h: 22 },
  checkbox: { label: 'Checkbox', prefix: 'Check Box', w: 14, h: 14 },
  radio: { label: 'Radio button', prefix: 'Group', w: 14, h: 14 },
  dropdown: { label: 'Dropdown', prefix: 'Dropdown', w: 160, h: 22 },
  listbox: { label: 'List box', prefix: 'List Box', w: 160, h: 64 },
  date: { label: 'Date field', prefix: 'Date', w: 110, h: 22 },
  signature: { label: 'Signature field', prefix: 'Signature', w: 190, h: 44 },
};

export const FIELD_KINDS = Object.keys(KINDS) as FieldKind[];
export const DATE_FORMAT = 'mm/dd/yyyy';

export const isFieldKind = (k: unknown): k is FieldKind => typeof k === 'string' && k in KINDS;
export const normKind = (k: unknown): FieldKind => (isFieldKind(k) ? k : 'text');
export const isFormField = (o: Obj | null | undefined): o is FormFieldObj => !!o && o.type === FORMFIELD;

/** Kinds whose value is text typed or chosen by the user. */
export const hasTextValue = (k: FieldKind) => k === 'text' || k === 'date' || k === 'dropdown' || k === 'listbox';
export const hasChoices = (k: FieldKind) => k === 'dropdown' || k === 'listbox';
export const isToggle = (k: FieldKind) => k === 'checkbox' || k === 'radio';

/**
 * A safe AcroForm partial name: no periods (they separate name levels), no control characters,
 * trimmed, at most 120 characters.
 */
export function sanitizeName(s: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\./g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** First `${prefix}${n}` (n >= 1) not in `taken`. */
export function nextName(prefix: string, taken: Set<string>): string {
  for (let n = 1; ; n++) {
    const name = `${prefix}${n}`;
    if (!taken.has(name)) return name;
  }
}

/** `base` if free, else `base_2`, `base_3`... */
export function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const name = `${base}_${n}`;
    if (!taken.has(name)) return name;
  }
}

/** Choices of a dropdown / list box: one per line, trimmed, non-empty, without duplicates. */
export function optionList(o: Pick<FormFieldObj, 'options'>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of String(o.options ?? '').split(/\r?\n/)) {
    const t = line.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/**
 * The option a dropdown / list box default (`value`) selects: the exact option, else the only option
 * equal ignoring case (its own spelling); null when the value is empty or matches no option.
 */
export function matchChoice(o: Pick<FormFieldObj, 'options' | 'value'>, choices: string[] = optionList(o)): string | null {
  const v = String(o.value ?? '').trim();
  if (!v) return null;
  if (choices.includes(v)) return v;
  const lower = v.toLowerCase();
  const same = choices.filter((c) => c.toLowerCase() === lower);
  return same.length === 1 ? same[0] : null;
}

export const fontSizeOf = (o: Pick<FormFieldObj, 'fontSize'>) => {
  const n = Number(o.fontSize);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 200) : 0;
};

/** Build a new field of `kind` covering `rect`. `taken` = names already in use (objects and PDF fields). */
export function newField(kind: FieldKind, rect: { x: number; y: number; w: number; h: number }, taken: Set<string>, o: { group?: string; exportValue?: string } = {}): Omit<FormFieldObj, 'id'> {
  const f: Omit<FormFieldObj, 'id'> = {
    type: FORMFIELD,
    kind,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    name: kind === 'radio' && o.group ? o.group : nextName(KINDS[kind].prefix, taken),
    tooltip: '',
    required: false,
    readOnly: false,
    border: true,
    fill: false,
  };
  if (hasTextValue(kind)) {
    f.value = '';
    f.fontSize = 0;
  }
  if (kind === 'text') {
    f.multiline = false;
    f.align = 'left';
  }
  if (kind === 'date') f.align = 'left';
  if (hasChoices(kind)) f.options = 'Option 1\nOption 2\nOption 3';
  if (isToggle(kind)) f.checked = false;
  if (kind === 'radio') f.exportValue = o.exportValue || 'Choice1';
  return f;
}

/** Next unused export value ("Choice1", "Choice2"...) among the radios of a group. */
export function nextExportValue(radios: Pick<FormFieldObj, 'exportValue'>[]): string {
  return nextName('Choice', new Set(radios.map((r) => String(r.exportValue ?? ''))));
}

export interface Rename {
  id: string;
  from: string;
  to: string;
}

/**
 * Make names valid and unique, in creation order (older fields keep their names):
 *  - non-radio fields get a unique name (also unique against `pdfNames`, the fields already in the PDF);
 *  - radio buttons sharing a name stay one group, but a group colliding with another kind or a PDF
 *    field is renamed as a whole;
 *  - only one radio of a group may be checked by default (the most recently modified wins);
 *  - export values are unique within a radio group.
 * Mutates the objects; returns the renames.
 */
export function normalizeFields(fields: FormFieldObj[], pdfNames: Set<string>): { renames: Rename[]; changed: FormFieldObj[] } {
  const renames: Rename[] = [];
  const changed = new Set<FormFieldObj>();
  const sorted = [...fields].sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
  const owner = new Map<string, FieldKind>(); // name -> 'radio' for groups, else the kind
  const taken = new Set<string>(pdfNames);
  const groupRename = new Map<string, string>();
  for (const o of sorted) {
    const kind = normKind(o.kind);
    if (o.kind !== kind) {
      o.kind = kind;
      changed.add(o);
    }
    let name = sanitizeName(o.name);
    if (!name) name = nextName(KINDS[kind].prefix, new Set([...taken, ...owner.keys()]));
    if (kind === 'radio') {
      const mapped = groupRename.get(name);
      if (mapped) name = mapped;
      else if ((owner.has(name) && owner.get(name) !== 'radio') || (pdfNames.has(name) && !owner.has(name))) {
        const to = uniqueName(name, new Set([...taken, ...owner.keys()]));
        groupRename.set(name, to);
        name = to;
      }
      owner.set(name, 'radio');
    } else {
      if (owner.has(name) || pdfNames.has(name)) name = uniqueName(name, new Set([...taken, ...owner.keys()]));
      owner.set(name, kind);
    }
    if (name !== o.name) {
      renames.push({ id: o.id, from: String(o.name ?? ''), to: name });
      o.name = name;
      changed.add(o);
    }
  }
  // Radio groups: unique export values, one default.
  const groups = new Map<string, FormFieldObj[]>();
  for (const o of sorted) if (o.kind === 'radio') groups.set(o.name, [...(groups.get(o.name) || []), o]);
  for (const list of groups.values()) {
    const used = new Set<string>();
    for (const r of list) {
      let v = String(r.exportValue ?? '').trim();
      if (!v || used.has(v)) {
        v = nextName('Choice', new Set([...used, ...list.map((x) => String(x.exportValue ?? '').trim())]));
        r.exportValue = v;
        changed.add(r);
      }
      used.add(v);
    }
    const on = list.filter((r) => r.checked);
    if (on.length > 1) {
      const keep = on.reduce((a, b) => ((b.modified ?? b.created ?? 0) >= (a.modified ?? a.created ?? 0) ? b : a));
      for (const r of on) {
        if (r !== keep) {
          r.checked = false;
          changed.add(r);
        }
      }
    }
  }
  return { renames, changed: [...changed] };
}
