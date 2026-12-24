import { describe, expect, it } from 'vitest';
import { App } from '../src/core/app';
import feature from '../src/features/forms';
import { newField, normalizeFields, optionList, sanitizeName, type FormFieldObj } from '../src/features/forms/model';
import { currentValues, parseJsonData, parseXfdf, planImport, planReset, recoveryValues, toXfdf, type FieldMap, type FieldObject } from '../src/features/forms/values';

const fields: FieldMap = new Map<string, FieldObject[]>([
  ['name', [{ id: '1R', type: 'text', value: 'Ann', defaultValue: '' }]],
  ['agree', [{ id: '2R', type: 'checkbox', value: 'Off', defaultValue: 'Off', exportValues: 'Yes' }]],
  ['size', [
    { id: '3R', type: 'radiobutton', value: 'M', defaultValue: 'S', exportValues: 'S' },
    { id: '4R', type: 'radiobutton', value: 'M', defaultValue: 'S', exportValues: 'M' },
  ]],
  ['country', [{ id: '5R', type: 'combobox', value: ['Peru'], defaultValue: '' }]],
  ['colors', [{ id: '6R', type: 'listbox', value: ['Red'], defaultValue: [], multipleSelection: true }]],
  ['btn', [{ id: '7R', type: 'button' }]],
  ['parent.child', [{ id: '8R', type: 'text', value: '', defaultValue: 'x' }]],
]);

describe('form values', () => {
  it('keeps only changed value widgets in recovery, including clears and excluding passwords', () => {
    const all = new Map(fields);
    all.set('private', [{ id: '9R', type: 'text', password: true }]);
    const values: Record<string, unknown> = { '1R': '', '2R': false, '6R': ['Blue'], '7R': 'button', '9R': 'private' };
    expect(recoveryValues(all, id => ({ value: values[id] }))).toEqual([
      { id: '1R', value: '' }, { id: '2R', value: false }, { id: '6R', value: ['Blue'] },
    ]);
  });

  it('reads values from field objects and storage', () => {
    const storage = new Map<string, { value: unknown }>([['1R', { value: 'Bob' }], ['2R', { value: true }], ['3R', { value: true }], ['4R', { value: false }]]);
    const v = currentValues(fields, (id) => storage.get(id));
    expect(v).toEqual({ name: 'Bob', agree: 'Yes', size: 'S', country: 'Peru', colors: ['Red'], 'parent.child': '' });
    expect(currentValues(fields, () => undefined)).toMatchObject({ name: 'Ann', agree: 'Off', size: 'M' });
  });

  it('plans clear (defaults) and import by field name', () => {
    const reset = new Map(planReset(fields).map((u) => [u.id, u.value]));
    expect(Object.fromEntries(reset)).toEqual({ '1R': '', '2R': false, '3R': true, '4R': false, '5R': '', '6R': [], '8R': 'x' });

    const plan = planImport(fields, { name: 'Zoe', agree: true, size: 'M', country: 'Japan', colors: ['Red', 'Blue'], nope: 1 });
    expect(plan.unknown).toEqual(['nope']);
    expect(plan.matched).toHaveLength(5);
    expect(Object.fromEntries(plan.updates.map((u) => [u.id, u.value]))).toEqual({ '1R': 'Zoe', '2R': true, '3R': false, '4R': true, '5R': 'Japan', '6R': ['Red', 'Blue'] });
    expect(planImport(fields, { agree: 'Off', size: null }).updates.map((u) => u.value)).toEqual([false, false, false]);
  });

  it('round-trips XFDF with nested names and multi values', () => {
    const xml = toXfdf({ name: 'A & <B>', 'parent.child': 'c', colors: ['Red', 'Blue'] }, 'form.pdf');
    expect(xml).toContain('<field name="parent">');
    expect(xml).toContain('A &amp; &lt;B&gt;');
    expect(parseXfdf(xml)).toEqual({ name: 'A & <B>', 'parent.child': 'c', colors: ['Red', 'Blue'] });
    expect(() => parseXfdf('<nope/>')).toThrow();
  });

  it('flattens nested JSON objects into dotted names', () => {
    expect(parseJsonData('{"a": {"b": "x"}, "c": ["1", "2"], "d": true}')).toEqual({ 'a.b': 'x', c: ['1', '2'], d: true });
    expect(() => parseJsonData('[1,2]')).toThrow();
  });
});

describe('prepared field naming', () => {
  const mk = (kind: FormFieldObj['kind'], name: string, created: number, patch: Partial<FormFieldObj> = {}) =>
    ({ ...newField(kind, { x: 0, y: 0, w: 10, h: 10 }, new Set()), id: `o${created}`, name, created, ...patch }) as FormFieldObj;

  it('auto-names, sanitizes and keeps names unique', () => {
    expect(newField('checkbox', { x: 0, y: 0, w: 1, h: 1 }, new Set(['Check Box1'])).name).toBe('Check Box2');
    expect(sanitizeName(' a.b\nc ')).toBe('a_b c');
    expect(optionList({ options: ' A \n\nB\nA' })).toEqual(['A', 'B']);
    const list = [mk('text', 'Name', 1), mk('text', 'Name', 2), mk('checkbox', 'Taken', 3), mk('radio', 'G', 4), mk('radio', 'G', 5, { exportValue: 'Choice1' }), mk('text', 'G', 6)];
    const { renames } = normalizeFields(list, new Set(['Taken']));
    expect(list.map((o) => o.name)).toEqual(['Name', 'Name_2', 'Taken_2', 'G', 'G', 'G_2']);
    expect(renames.map((r) => r.to)).toEqual(['Name_2', 'Taken_2', 'G_2']);
    expect(list[4].exportValue).not.toBe(list[3].exportValue);
  });

  it('keeps one default per radio group (latest change wins)', () => {
    const a = mk('radio', 'G', 1, { checked: true, modified: 10 });
    const b = mk('radio', 'G', 2, { exportValue: 'Choice2', checked: true, modified: 20 });
    normalizeFields([a, b], new Set());
    expect([a.checked, b.checked]).toEqual([false, true]);
  });
});

describe('forms feature wiring', () => {
  const app = new App();
  app.registerMode({ id: 'fill', label: 'Fill & Sign', order: 20 });
  app.registerMode({ id: 'edit', label: 'Edit', order: 30 });
  app.registerMode({ id: 'tools', label: 'Tools', order: 60 });
  feature.install(app);
  const reg = app.registry;

  it('registers the menu commands, layer, render params and export hook', () => {
    for (const id of ['forms-prepare', 'forms-clear', 'forms-export-data', 'forms-import-data']) expect(reg.commands.has(id)).toBe(true);
    const layer = reg.pageLayers.find((l) => l.id === 'forms')!;
    expect(layer).toMatchObject({ z: 30, interactive: true });
    expect(reg.renderParams.length).toBe(1);
    const hook = reg.exportHooks.find((h) => h.id === 'forms')!;
    expect(typeof hook.prepareSource).toBe('function');
    expect(typeof hook.finalizeDoc).toBe('function');
    expect(reg.objectTypes.has('formfield')).toBe(true);
  });

  it('adds field tools to Edit and action tools to Fill and Tools without shortcuts', () => {
    const edit = reg.tools.filter((t) => t.mode === 'edit').map((t) => t.id);
    expect(edit).toEqual(expect.arrayContaining(['forms-field-text', 'forms-field-checkbox', 'forms-field-radio', 'forms-field-dropdown', 'forms-field-listbox', 'forms-field-date', 'forms-field-signature']));
    expect(reg.tools.filter((t) => t.mode === 'fill' && t.action).length).toBeGreaterThanOrEqual(4);
    expect(reg.tools.filter((t) => t.mode === 'tools' && t.action).length).toBeGreaterThanOrEqual(4);
    expect(reg.tools.filter((t) => t.id.startsWith('forms-') && t.shortcut)).toEqual([]);
  });

  it('renders a labeled box without interpreting markup', () => {
    const type = reg.objectTypes.get('formfield')!;
    const o = { ...newField('text', { x: 0, y: 0, w: 100, h: 20 }, new Set()), id: 'f1', name: '<b>Name</b>', value: '' } as FormFieldObj;
    const el = document.createElement('div');
    type.render(o, el, { app, page: {} as any, pv: {} as any, scale: 2, selected: false });
    expect(el.querySelector('.forms-ff')).not.toBeNull();
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toContain('<b>Name</b>');
  });
});
