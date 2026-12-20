/**
 * Regression tests for forms review fixes: parent field entries, check box import words, export
 * hook order (protected forms), Reset Form buttons, radio grouping across page views, own-canvas
 * annotation hosts, Tab across far pages, dropdown default choice.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import feature, { FORMS_HOOK_ORDER, formsExportHook } from '../src/features/forms';
import protect from '../src/features/protect';
import { FormsController, canvasHostBoxes, layerForm, syncToggleInputs } from '../src/features/forms/layer';
import { matchChoice, newField, type FormFieldObj } from '../src/features/forms/model';
import { currentValues, fieldPages, planImport, planReset, valueFields, type FieldMap, type FieldObject } from '../src/features/forms/values';

// As pdf.js 6 returns them: the field's own entry (no type, kidIds) before its widgets.
const withParents: FieldMap = new Map<string, FieldObject[]>([
  ['Name', [{ id: '6R', type: '', kidIds: ['7R'] }, { id: '7R', type: 'text', value: 'Ann', defaultValue: '', page: 0 }]],
  [
    'Gender',
    [
      { id: '10R', type: '', kidIds: ['11R', '12R'] },
      { id: '11R', type: 'radiobutton', value: 'Male', defaultValue: 'Off', exportValues: 'Male', page: 0 },
      { id: '12R', type: 'radiobutton', value: 'Male', defaultValue: 'Off', exportValues: 'Female', page: 2 },
    ],
  ],
  ['Agree', [{ id: '20R', type: '', kidIds: ['21R'] }, { id: '21R', type: 'checkbox', value: 'Off', defaultValue: 'Off', exportValues: 'Yes', page: 2 }]],
  ['Send', [{ id: '30R', type: 'button', page: 0 }]],
]);

describe('field objects with a parent entry (radio groups, pdf-lib fields)', () => {
  it('keeps the field and only its value widgets', () => {
    expect(valueFields(withParents).map(([n, ws]) => [n, ws.map((w) => w.id)])).toEqual([
      ['Name', ['7R']],
      ['Gender', ['11R', '12R']],
      ['Agree', ['21R']],
    ]);
  });

  it('exports, imports and clears them', () => {
    expect(currentValues(withParents, () => undefined)).toEqual({ Name: 'Ann', Gender: 'Male', Agree: 'Off' });
    const plan = planImport(withParents, { Gender: 'Female', Name: 'Zoe' });
    expect(plan).toMatchObject({ matched: ['Gender', 'Name'], unknown: [], invalid: [] });
    expect(Object.fromEntries(plan.updates.map((u) => [u.id, u.value]))).toEqual({ '11R': false, '12R': true, '7R': 'Zoe' });
    const reset = Object.fromEntries(planReset(withParents).map((u) => [u.id, u.value]));
    expect(reset).toEqual({ '7R': '', '11R': false, '12R': false, '21R': false });
    expect(reset).not.toHaveProperty('10R');
  });

  it('knows which pages hold fields (null when pdf.js did not say)', () => {
    expect(fieldPages(withParents)).toEqual(new Set([0, 2]));
    expect(fieldPages(new Map([['x', [{ id: '1R', type: 'text' }]]]))).toBeNull();
  });
});

describe('check box and radio import values', () => {
  const box: FieldMap = new Map([['agree', [{ id: '1R', type: 'checkbox', exportValues: 'Yes' }]]]);
  const value = (v: unknown, f: FieldMap = box) => planImport(f, { agree: v }).updates.map((u) => u.value);

  it('treats off words as off, case-insensitively', () => {
    for (const v of ['No', 'no', 'off', 'N', 'FALSE', 'false', '0', '', 'unchecked', 'Off', false, null, 0]) expect(value(v), String(v)).toEqual([false]);
  });

  it('treats on words and the export value as on', () => {
    for (const v of ['Yes', 'yes', 'Y', 'on', 'TRUE', '1', 'x', 'checked', true, 1]) expect(value(v), String(v)).toEqual([true]);
  });

  it('reports other values instead of checking the box', () => {
    const plan = planImport(box, { agree: 'maybe' });
    expect(plan).toMatchObject({ updates: [], matched: [], invalid: ['agree'] });
  });

  it('matches radio export values case-insensitively and leaves unknown ones unchanged', () => {
    const radios: FieldMap = new Map([
      [
        'agree',
        [
          { id: '1R', type: 'radiobutton', exportValues: 'Yes' },
          { id: '2R', type: 'radiobutton', exportValues: 'No' },
        ],
      ],
    ]);
    expect(value('no', radios)).toEqual([false, true]); // the radio button called "No", not "off"
    expect(value('YES', radios)).toEqual([true, false]);
    expect(value('Off', radios)).toEqual([false, false]);
    expect(planImport(radios, { agree: 'Maybe' }).invalid).toEqual(['agree']);
  });
});

describe('forms export hook', () => {
  it('writes values before protect-decrypt, so a protected form is decrypted with its values', () => {
    const app = new App();
    for (const [id, order] of [['fill', 20], ['edit', 30], ['protect', 50], ['tools', 60]] as const) app.registerMode({ id, label: id, order });
    feature.install(app);
    protect.install(app);
    const order = app.registry.sortedHooks().filter((h) => h.prepareSource).map((h) => h.id);
    expect(order.indexOf('forms')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('forms')).toBeLessThan(order.indexOf('protect-decrypt'));
    expect(FORMS_HOOK_ORDER).toBeLessThan(-100);
  });

  it('returns pdf.js output only for changed sources, and never drops an earlier transform', async () => {
    const app = new App();
    const forms = new FormsController(app);
    const hook = formsExportHook(app, forms);
    const filled = new Uint8Array([1, 2, 3]);
    const src = { id: 's1', name: 'a.pdf', bytes: new Uint8Array([9]), pdf: { saveDocument: vi.fn(async () => filled) } } as any;
    expect(await hook.prepareSource!(src, src.bytes, {} as any, app)).toBeUndefined();
    forms.markChanged('s1');
    expect(await hook.prepareSource!(src, src.bytes, {} as any, app)).toBe(filled);
    expect(await hook.prepareSource!(src, new Uint8Array([7]), {} as any, app)).toBeUndefined();
  });
});

/** A FormsController over a fake app: `pages` page ids p0..p(n-1) of source s1. */
function controller(n = 0) {
  const pages = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, src: 's1', index: i }));
  const views = new Map<string, any>();
  for (const p of pages) views.set(p.id, { id: p.id, page: p, layers: new Map([['forms', document.createElement('div')]]) });
  const app = {
    emit: vi.fn(),
    store: { pages, sources: new Map(), markDirty: vi.fn(), pageIndex: (id: string) => pages.findIndex((p) => p.id === id) },
    viewer: { views, pageView: (id: string) => views.get(id), pagesEl: document.createElement('div') },
  };
  return { app, forms: new FormsController(app as any), views };
}

describe('Reset Form buttons in the PDF', () => {
  it('marks the source changed when a reset button is clicked', () => {
    const { app, forms } = controller();
    const div = document.createElement('div');
    div.innerHTML = '<section data-annotation-id="40R"><a href="#">Clear</a></section><section data-annotation-id="41R"><a href="#">Link</a></section>';
    document.body.append(div);
    (forms as any).wire(div, { id: 's1' }, new Set(['40R']));
    div.querySelector<HTMLElement>('[data-annotation-id="41R"] a')!.click();
    expect(forms.changed.has('s1')).toBe(false);
    div.querySelector<HTMLElement>('[data-annotation-id="40R"] a')!.click();
    expect(forms.changed.has('s1')).toBe(true);
    expect(app.store.markDirty).toHaveBeenCalled();
    div.remove();
  });
});

describe('radio buttons of different copies of a form', () => {
  const radio = (div: HTMLElement, id: string) => {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'Status';
    input.setAttribute('data-element-id', id);
    div.append(input);
    return input;
  };

  it('are grouped per page view, not across the document', () => {
    // Without a form owner the browser groups both copies: checking one unchecks the other.
    const a0 = document.createElement('div'), b0 = document.createElement('div');
    document.body.append(a0, b0);
    const ra0 = radio(a0, '12R'), rb0 = radio(b0, '13R');
    ra0.checked = true;
    rb0.checked = true;
    expect(ra0.checked).toBe(false);
    a0.remove();
    b0.remove();

    const a = document.createElement('div'), b = document.createElement('div');
    const fa = layerForm(a, 's1'), fb = layerForm(b, 's2');
    document.body.append(fa, fb);
    const married = radio(a, '12R'), single = radio(b, '13R');
    married.checked = true;
    single.checked = true;
    expect([married.checked, single.checked]).toEqual([true, true]);
    expect(fa.dataset.src).toBe('s1');
    // Never submits (Enter in a field would otherwise reload the page).
    const ev = new Event('submit', { cancelable: true });
    fa.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    fa.remove();
    fb.remove();
  });

  it('show the stored values in every layer', () => {
    const div = document.createElement('div');
    document.body.append(layerForm(div, 's1'));
    const a = radio(div, '1R'), b = radio(div, '2R');
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.setAttribute('data-element-id', '3R');
    const d = document.createElement('input');
    d.type = 'checkbox';
    d.setAttribute('data-element-id', '4R');
    d.checked = true;
    div.append(c, d);
    a.checked = true;
    const stored = new Map<string, { value: unknown }>([['1R', { value: false }], ['2R', { value: true }], ['3R', { value: true }]]);
    syncToggleInputs(div, { getRawValue: (id) => stored.get(id) });
    expect([a.checked, b.checked, c.checked, d.checked]).toEqual([false, true, true, true]);
    div.closest('form')!.remove();
  });
});

describe('own-canvas annotation hosts', () => {
  it('places a box like pdf.js for each own-canvas annotation without an element', () => {
    const view = [10, 20, 310, 420]; // 300 x 400, offset origin
    const all = [
      { id: '5R', hasOwnCanvas: true, rect: [40, 320, 70, 360], noRotate: true },
      { id: '6R', hasOwnCanvas: true, rect: [0, 0, 10, 10] }, // has its element already
      { id: '7R', hasOwnCanvas: false, rect: [0, 0, 10, 10] },
      { id: '8R', hasOwnCanvas: true, hidden: true, rect: [0, 0, 10, 10] },
      { id: '9R', hasOwnCanvas: true, rect: [5, 5, 5, 9] },
    ];
    const boxes = canvasHostBoxes(all, view, new Set(['6R']));
    expect(boxes.map((b) => b.id)).toEqual(['5R']);
    const [b] = boxes;
    expect(b.left).toBeCloseTo(10);
    expect(b.top).toBeCloseTo(15); // (420 - 360 + 20 - 20) / 400
    expect(b.width).toBeCloseTo(10);
    expect(b.height).toBeCloseTo(10);
    expect(b.noRotate).toBe(true);
  });
});

describe('Tab to a field on a far page', () => {
  const fieldsOn = (...pages: number[]): FieldMap => new Map(pages.map((p, i) => [`f${i}`, [{ id: `${i}R`, type: 'text', page: p }]]));

  it('only waits for pages that hold fields, however far away', async () => {
    const { forms, views } = controller(120);
    (forms as any).known.set('s1', fieldsOn(0, 109));
    const pv0 = document.createElement('div');
    pv0.className = 'pv';
    pv0.dataset.pageId = 'p0';
    const field = document.createElement('input');
    pv0.append(field);
    expect((forms as any).morePages(field, 1)).toBe(true);
    const built: number[] = [];
    (forms as any).renderLayer = async (_el: HTMLElement, pv: any) => void built.push(pv.page.index);
    await (forms as any).tabFrom(field, 1);
    expect(built).toEqual([109]);
    expect(views.size).toBe(120);

    // No later field: Tab is left to the browser (not swallowed).
    const other = controller(120).forms;
    (other as any).known.set('s1', fieldsOn(0));
    expect((other as any).morePages(field, 1)).toBe(false);
  });
});

describe('dropdown default choice', () => {
  it('matches an option ignoring case, else nothing', () => {
    expect(matchChoice({ options: 'Yes\nNo', value: 'yes' })).toBe('Yes');
    expect(matchChoice({ options: 'Yes\nNo', value: ' No ' })).toBe('No');
    expect(matchChoice({ options: 'Yes\nNo', value: 'maybe' })).toBeNull();
    expect(matchChoice({ options: 'Yes\nNo', value: '' })).toBeNull();
    expect(matchChoice({ options: 'ab\nAB', value: 'Ab' })).toBeNull(); // ambiguous
    expect(matchChoice({ options: 'ab\nAB', value: 'AB' })).toBe('AB');
  });

  it('previews what the saved field will select', () => {
    const app = new App();
    for (const [id, order] of [['fill', 20], ['edit', 30], ['tools', 60]] as const) app.registerMode({ id, label: id, order });
    feature.install(app);
    const type = app.registry.objectTypes.get('formfield')!;
    const render = (value: string) => {
      const o = { ...newField('dropdown', { x: 0, y: 0, w: 100, h: 20 }, new Set()), id: 'd1', options: 'Yes\nNo', value } as FormFieldObj;
      const el = document.createElement('div');
      type.render(o, el, { app, page: {} as any, pv: {} as any, scale: 1, selected: false });
      return el;
    };
    // The first span is the shown value (the chevron icon follows it).
    expect(render('yes').querySelector('.forms-ff-val > span')!.textContent).toBe('Yes');
    expect(render('yes').querySelector('.forms-ff-invalid')).toBeNull();
    expect(render('maybe').querySelector('.forms-ff-val > span')!.className).toBe('forms-ff-invalid');
    expect(render('maybe').querySelector('.forms-ff-invalid')?.textContent).toBe('maybe');
    expect(render('').querySelector('.forms-ff-val > span')!.className).toBe('forms-ff-ph');
  });
});
