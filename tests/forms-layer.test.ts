/**
 * The forms page layer's build path with pdf.js mocked: pages that only carry own-canvas
 * annotations (sticky notes) get a layer with host boxes, Reset Form buttons mark the source
 * changed, and the layer has its own form owner (radio grouping per page view).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldMap } from '../src/features/forms/values';

const mocks = vi.hoisted(() => {
  const page = { view: [0, 0, 300, 300], getViewport: () => ({ clone: () => ({}) }), getAnnotations: async (): Promise<any[]> => [] };
  class FakeLayer {
    static last: FakeLayer | null = null;
    refreshCanvases = vi.fn();
    destroy() {}
    constructor(public opts: any) {
      FakeLayer.last = this;
    }
    /** Like pdf.js: one section per rendered annotation, with its data-annotation-id. */
    async render(p: any) {
      for (const a of p.annotations) {
        const s = document.createElement('section');
        s.setAttribute('data-annotation-id', String(a.id));
        s.append(document.createElement('a'));
        p.div.append(s);
      }
    }
  }
  return { page, FakeLayer };
});

vi.mock('../src/core/pdf', () => ({
  getPdfPage: async () => mocks.page,
  pdfjs: { AnnotationType: { TEXT: 1, LINK: 2, WIDGET: 20 }, AnnotationMode: { ENABLE: 1, ENABLE_FORMS: 2 }, AnnotationLayer: mocks.FakeLayer },
}));

const { FormsController } = await import('../src/features/forms/layer');

const fields: FieldMap = new Map([['Name', [{ id: '7R', type: 'text', page: 0 }]]]);

function setup(annotations: any[]) {
  mocks.page.getAnnotations = async () => annotations;
  const src = { id: 's1', name: 'a.pdf', pdf: { getFieldObjects: async () => fields, annotationStorage: { getRawValue: () => undefined } } };
  const page = { id: 'p0', src: 's1', index: 0 };
  const el = document.createElement('div');
  const pv = { id: 'p0', page, layers: new Map([['forms', el]]), visible: true };
  const app = {
    emit: vi.fn(),
    store: { pages: [page], sources: new Map([['s1', src]]), markDirty: vi.fn(), pageIndex: () => 0, primarySourceId: 's1' },
    viewer: { views: new Map([['p0', pv]]), pageView: () => pv, rerender: vi.fn(), pagesEl: document.createElement('div') },
    ui: { toast: vi.fn() },
  };
  const forms = new FormsController(app as any);
  document.body.append(el);
  return { app, forms, el, pv };
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe('forms layer build', () => {
  it('builds a layer for a page that only has a sticky note, so its own canvas is shown', async () => {
    const { forms, el, pv } = setup([{ id: '5R', annotationType: 1, hasOwnCanvas: true, rect: [100, 200, 120, 220] }]);
    await forms.layer.render(el, pv as any, null as any);
    const host = el.querySelector<HTMLElement>('section.forms-canvas-host[data-annotation-id="5R"]');
    expect(host).not.toBeNull();
    expect(host!.style.pointerEvents).toBe('none');
    expect(host!.style.left).toBe(`${100 / 3}%`);
    // pdf.js moves the canvas from the map into the host on refreshCanvases.
    expect(mocks.FakeLayer.last!.refreshCanvases).toHaveBeenCalled();
  });

  it('hides a sticky note that was taken off the page, and shows it again', async () => {
    const { app, forms, el, pv } = setup([
      { id: '5R', subtype: 'Text', annotationType: 1, hasOwnCanvas: true, rect: [100, 200, 120, 220] },
      { id: '6R', subtype: 'Stamp', annotationType: 13, hasOwnCanvas: true, rect: [0, 0, 10, 10] },
    ]);
    const shown = () => [...el.querySelectorAll<HTMLElement>('.forms-canvas-host')].filter((host) => !host.hidden).map((host) => host.dataset.subtype);
    (app as any).removedAnnotations = (subtype: string) => subtype === 'Text';
    await forms.layer.render(el, pv as any, null as any);
    expect(shown()).toEqual(['Stamp']);
    (app as any).removedAnnotations = undefined;
    forms.showCanvasHosts(el);
    expect(shown()).toEqual(['Text', 'Stamp']);
  });

  it('leaves a page without widgets, links or own-canvas annotations empty', async () => {
    const { forms, el, pv } = setup([{ id: '5R', annotationType: 1, hasOwnCanvas: false, rect: [0, 0, 10, 10] }]);
    await forms.layer.render(el, pv as any, null as any);
    expect(el.childElementCount).toBe(0);
  });

  it('wraps the layer in its own form owner for the source', async () => {
    const { forms, el, pv } = setup([{ id: '7R', annotationType: 20, rect: [0, 0, 10, 10] }]);
    await forms.layer.render(el, pv as any, null as any);
    const form = el.querySelector<HTMLFormElement>('form.forms-owner');
    expect(form?.dataset.src).toBe('s1');
    expect(form?.querySelector('.annotationLayer.forms-annot [data-annotation-id="7R"]')).not.toBeNull();
  });

  it('marks the source changed when a Reset Form button of the page is clicked', async () => {
    const { app, forms, el, pv } = setup([
      { id: '7R', annotationType: 20, rect: [0, 0, 10, 10] },
      { id: '40R', annotationType: 20, rect: [0, 20, 10, 30], resetForm: { fields: [], refs: [], include: false } },
    ]);
    await forms.layer.render(el, pv as any, null as any);
    el.querySelector<HTMLElement>('[data-annotation-id="7R"] a')!.click();
    expect(forms.changed.has('s1')).toBe(false);
    el.querySelector<HTMLElement>('[data-annotation-id="40R"] a')!.click();
    expect(forms.changed.has('s1')).toBe(true);
    expect(app.store.markDirty).toHaveBeenCalled();
    expect(app.emit).toHaveBeenCalledWith('externalChange', 'form');
  });
});
