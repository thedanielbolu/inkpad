/**
 * Prepare Form: the 'formfield' object type (a labeled box in the editor, a real AcroForm field in
 * the saved PDF) and the field tools of mode 'edit'.
 */
import { CalendarDays, Check, ChevronDown, CircleDot, FormInput, List, PenLine, SquareCheck, SquareChevronDown } from 'lucide-static';
import type { App } from '../../core/app';
import type { ExportCtx } from '../../core/export';
import type { MenuItem, ObjectType, PropSpec, Tool, ToolEvent } from '../../core/registry';
import type { Obj } from '../../core/types';
import { h, svgEl, type FieldSpec } from '../../core/ui';
import { clamp, uid } from '../../core/util';
import {
  FORMFIELD,
  KINDS,
  fontSizeOf,
  hasChoices,
  hasTextValue,
  isFormField,
  isToggle,
  matchChoice,
  newField,
  nextExportValue,
  normKind,
  optionList,
  type FieldKind,
  type FormFieldObj,
} from './model';
import { exportFormField } from './pdfout';

export const TOOL_PREFIX = 'forms-field-';
export const toolId = (k: FieldKind) => `${TOOL_PREFIX}${k}`;

export const KIND_ICONS: Record<FieldKind, string> = {
  text: FormInput,
  checkbox: SquareCheck,
  radio: CircleDot,
  dropdown: SquareChevronDown,
  listbox: List,
  date: CalendarDays,
  signature: PenLine,
};

const textish = (o: any) => hasTextValue(normKind(o.kind));

export const FIELD_PROPS: PropSpec[] = [
  { key: 'name', label: 'Name', kind: 'text' },
  { key: 'tooltip', label: 'Tooltip', kind: 'text' },
  { key: 'value', label: 'Default value', kind: 'text', when: (o) => textish(o) && !hasChoices(normKind(o.kind)) },
  { key: 'options', label: 'Options (one per line)', kind: 'textarea', when: (o) => hasChoices(normKind(o.kind)) },
  { key: 'value', label: 'Default choice', kind: 'text', when: (o) => hasChoices(normKind(o.kind)) },
  { key: 'exportValue', label: 'Button value', kind: 'text', when: (o) => o.kind === 'radio' },
  { key: 'checked', label: 'Checked by default', kind: 'toggle', when: (o) => isToggle(normKind(o.kind)) },
  { key: 'fontSize', label: 'Font size (0 = auto)', kind: 'number', min: 0, max: 72, step: 1, when: textish },
  {
    key: 'align',
    label: 'Alignment',
    kind: 'select',
    options: [
      { value: 'left', label: 'Left' },
      { value: 'center', label: 'Center' },
      { value: 'right', label: 'Right' },
    ],
    when: (o) => o.kind === 'text' || o.kind === 'date',
  },
  { key: 'multiline', label: 'Multi-line', kind: 'toggle', when: (o) => o.kind === 'text' },
  { key: 'required', label: 'Required', kind: 'toggle' },
  { key: 'readOnly', label: 'Read-only', kind: 'toggle' },
  { key: 'border', label: 'Border', kind: 'toggle' },
  { key: 'fill', label: 'White background', kind: 'toggle' },
];

/**
 * Font size of the preview. Auto (0) mirrors pdf-lib's appearance layout: the largest whole size whose
 * line (1.2 × Helvetica's 1.156 em box) fits the box inside border + 1pt padding.
 */
function previewSize(o: FormFieldObj) {
  const s = fontSizeOf(o);
  if (s) return s;
  if ((o.kind === 'text' && o.multiline) || o.kind === 'listbox') return 12;
  const inner = o.h - 2 * ((o.border === false ? 0 : 1) + 1);
  return clamp(Math.floor(inner / (1.156 * 1.2)), 4, 72);
}

function renderField(o: FormFieldObj, el: HTMLElement, scale: number) {
  const kind = normKind(o.kind);
  const info = KINDS[kind];
  const bw = o.border === false ? 0 : 1;
  const box = h('div', { class: `forms-ff forms-ff-${kind}${o.fill ? ' forms-ff-fill' : ''}${bw ? ' forms-ff-border' : ''}${o.required ? ' forms-ff-req' : ''}${kind === 'radio' ? ' forms-ff-round' : ''}` });
  if (bw) box.style.borderWidth = `${Math.max(1, bw * scale)}px`;
  const pad = 2 * scale;
  const size = previewSize(o) * scale;
  const name = String(o.name ?? '');
  switch (kind) {
    case 'text':
    case 'date': {
      const value = String(o.value ?? '');
      const multi = kind === 'text' && !!o.multiline;
      const val = h('div', { class: `forms-ff-val${multi ? ' forms-ff-multi' : ''}`, style: `padding:${multi ? pad : 0}px ${pad}px;font-size:${size}px;text-align:${o.align || 'left'}` });
      val.append(value ? h('span', null, multi ? value : value.replace(/\r?\n/g, ' ')) : h('span', { class: 'forms-ff-ph' }, kind === 'date' ? 'mm/dd/yyyy' : name));
      box.append(val);
      break;
    }
    case 'dropdown': {
      // Show what the saved field will select: the matching option, or the typed value marked invalid.
      const typed = String(o.value ?? '').trim();
      const value = matchChoice(o);
      const val = h('div', { class: 'forms-ff-val', style: `padding:0 0 0 ${pad}px;font-size:${size}px` });
      const shown = value
        ? h('span', null, value)
        : typed
          ? h('span', { class: 'forms-ff-invalid', title: `“${typed}” is not one of the options, so the saved field will have no default choice.` }, typed)
          : h('span', { class: 'forms-ff-ph' }, name);
      val.append(shown, h('span', { class: 'forms-ff-chev', style: `width:${Math.min(o.h, 16) * scale}px` }, svgEl(ChevronDown, '')));
      box.append(val);
      break;
    }
    case 'listbox': {
      const value = matchChoice(o);
      const list = h('div', { class: 'forms-ff-list', style: `padding:${pad / 2}px ${pad}px;font-size:${size}px;line-height:1.15` });
      for (const opt of optionList(o)) list.append(h('div', { class: opt === value ? 'on' : '' }, opt));
      box.append(list);
      break;
    }
    case 'checkbox':
      if (o.checked) box.append(h('div', { class: 'forms-ff-mark' }, svgEl(Check, '')));
      break;
    case 'radio':
      if (o.checked) box.append(h('div', { class: 'forms-ff-mark' }, h('div', { class: 'forms-ff-dot' })));
      break;
    case 'signature':
      box.append(h('div', { class: 'forms-ff-sig', style: `font-size:${clamp(o.h * 0.32, 6, 13) * scale}px` }, svgEl(PenLine, ''), h('span', null, name || info.label)));
      break;
  }
  box.append(h('div', { class: 'forms-ff-chip' }, `${info.label}: ${name}`));
  el.append(box);
  const tip = String(o.tooltip ?? '').trim();
  el.title = `${info.label} “${name}”${o.required ? ' (required)' : ''}${tip ? ` — ${tip}` : ''}`;
  el.setAttribute('aria-label', el.title);
}

/** Properties dialog (double click / context menu): same fields as the properties panel. */
export async function editFieldDialog(app: App, id: string) {
  const o = app.store.obj(id);
  if (!isFormField(o)) return;
  const kind = normKind(o.kind);
  const fields: FieldSpec[] = [
    { key: 'name', label: kind === 'radio' ? 'Group name' : 'Name', kind: 'text', value: o.name, required: true, help: kind === 'radio' ? 'Radio buttons with the same group name work together.' : undefined },
    { key: 'tooltip', label: 'Tooltip', kind: 'text', value: o.tooltip ?? '' },
  ];
  if (hasChoices(kind)) {
    fields.push({ key: 'options', label: 'Options (one per line)', kind: 'textarea', value: o.options ?? '' });
    fields.push({ key: 'value', label: 'Default choice', kind: 'text', value: o.value ?? '' });
  } else if (hasTextValue(kind)) fields.push({ key: 'value', label: 'Default value', kind: kind === 'text' && o.multiline ? 'textarea' : 'text', value: o.value ?? '' });
  if (kind === 'radio') fields.push({ key: 'exportValue', label: 'Button value', kind: 'text', value: o.exportValue ?? '' });
  if (isToggle(kind)) fields.push({ key: 'checked', label: 'Checked by default', kind: 'checkbox', value: !!o.checked });
  if (hasTextValue(kind)) fields.push({ key: 'fontSize', label: 'Font size (0 = auto)', kind: 'number', value: fontSizeOf(o), min: 0, max: 72, step: 1 });
  if (kind === 'text') fields.push({ key: 'multiline', label: 'Multi-line', kind: 'checkbox', value: !!o.multiline });
  fields.push(
    { key: 'required', label: 'Required', kind: 'checkbox', value: !!o.required },
    { key: 'readOnly', label: 'Read-only', kind: 'checkbox', value: !!o.readOnly },
    { key: 'border', label: 'Border', kind: 'checkbox', value: o.border !== false },
    { key: 'fill', label: 'White background', kind: 'checkbox', value: !!o.fill },
  );
  const v = await app.ui.formDialog({
    title: `${KINDS[kind].label} properties`,
    fields,
    ok: 'Apply',
    validate: (r) => {
      if (!String(r.name ?? '').trim()) return 'Enter a name for the field.';
      if (hasChoices(kind) && String(r.value ?? '').trim() && !matchChoice({ options: String(r.options ?? ''), value: String(r.value ?? '') }))
        return 'The default choice must be one of the options (or leave it empty).';
      return undefined;
    },
  });
  if (!v) return;
  const patch: Record<string, any> = { ...v };
  if ('fontSize' in patch) patch.fontSize = Math.max(0, Math.min(72, Number(patch.fontSize) || 0));
  app.store.updateObj(id, patch, 'Field properties');
}

export function formFieldType(app: App): ObjectType<FormFieldObj> {
  return {
    type: FORMFIELD,
    label: 'Form field',
    props: FIELD_PROPS,
    render(o, el, ctx) {
      renderField(o, el, ctx.scale);
    },
    export(o: FormFieldObj, ctx: ExportCtx) {
      exportFormField(o, ctx);
    },
    describe(o) {
      return `${KINDS[normKind(o.kind)].label}: ${o.name}`;
    },
    onDoubleClick(o) {
      void editFieldDialog(app, o.id);
    },
    contextItems(o): MenuItem[] {
      return [{ label: 'Field Properties…', run: () => void editFieldDialog(app, o.id) }];
    },
  };
}

// ------------------------------------------------------------------ tools

/** Every formfield object of the document. */
export function allFields(app: App): FormFieldObj[] {
  const out: FormFieldObj[] = [];
  for (const p of app.store.pages) for (const o of p.objs) if (isFormField(o)) out.push(o);
  return out;
}

export function fieldTools(app: App, takenNames: () => Set<string>): Tool[] {
  let radioGroup: string | null = null;

  const place = (e: ToolEvent, kind: FieldKind) => {
    const store = app.store;
    const page = store.page(e.page.id);
    if (!page) return;
    const info = KINDS[kind];
    const fit = (r: { x: number; y: number; w: number; h: number }) => {
      const w = clamp(r.w, 4, page.w), hh = clamp(r.h, 4, page.h);
      return { x: clamp(r.x, 0, page.w - w), y: clamp(r.y, 0, page.h - hh), w, h: hh };
    };
    const small = kind === 'checkbox' || kind === 'radio';
    const click = fit({ x: small ? e.x - info.w / 2 : e.x, y: e.y - info.h / 2, w: info.w, h: info.h });
    const taken = takenNames();
    let group: string | undefined;
    let exportValue: string | undefined;
    if (kind === 'radio') {
      const existing = radioGroup ? allFields(app).filter((f) => f.kind === 'radio' && f.name === radioGroup) : [];
      if (radioGroup && existing.length) {
        group = radioGroup;
        exportValue = nextExportValue(existing);
      }
    }
    const before = store.checkpoint();
    const o = { ...newField(kind, click, taken, { group, exportValue }), id: uid('o'), created: Date.now() } as FormFieldObj;
    if (kind === 'radio') radioGroup = o.name;
    page.objs.push(o as Obj);
    store.touch({ pages: [page.id], live: true });
    e.drag(
      (mx, my) => {
        const dx = Math.abs(mx - e.x), dy = Math.abs(my - e.y);
        if (dx < 3 && dy < 3) Object.assign(o, click);
        else Object.assign(o, fit({ x: Math.min(e.x, mx), y: Math.min(e.y, my), w: Math.max(dx, small ? 8 : 12), h: Math.max(dy, 8) }));
        store.touch({ pages: [page.id], live: true });
      },
      () => {
        store.commit(before, `Add ${info.label.toLowerCase()}`, { pages: [page.id] });
        store.select([o.id]);
        if (kind !== 'radio') app.setTool('select');
      },
    );
  };

  return (Object.keys(KINDS) as FieldKind[]).map((kind, i) => ({
    id: toolId(kind),
    mode: 'edit',
    label: KINDS[kind].label,
    icon: KIND_ICONS[kind],
    order: 60 + i,
    cursor: 'crosshair',
    sticky: kind === 'radio',
    hint:
      kind === 'radio'
        ? 'Each click adds a choice to the same radio group. To add choices to an existing group, select one of its buttons first.'
        : `Click to place a ${KINDS[kind].label.toLowerCase()}, or drag to draw it. Double-click a field to edit its properties.`,
    activate() {
      if (kind !== 'radio') return;
      // Continue the group of a selected radio button, else start a new group.
      const sel = app.store.selectedObjs();
      radioGroup = sel.length === 1 && isFormField(sel[0]) && sel[0].kind === 'radio' ? sel[0].name : null;
    },
    pointerDown(e: ToolEvent) {
      if (!app.store.isOpen) return false;
      place(e, kind);
      return true;
    },
    keyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape') {
        app.setTool('select');
        return true;
      }
    },
  }));
}

