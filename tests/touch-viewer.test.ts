import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import { installBuiltins } from '../src/core/builtins';
import type { Obj, Source } from '../src/core/types';
import { Viewer } from '../src/ui/viewer';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: async () => ({ getViewport: () => ({ width: 1, height: 1 }), render: () => ({ promise: Promise.resolve(), cancel() {} }), getTextContent: async () => ({}) }),
  pdfjs: { AnnotationMode: { ENABLE: 1 }, TextLayer: class { async render() {} cancel() {} } },
}));

// The page is 600 pt wide and drawn at 1:1 with its corner at 0,0, so client and page coordinates are the same.
let app: App;
let viewer: Viewer;
let page: string;
const send = (type: string, x: number, y: number, target?: Element | null, pointerType = 'touch') =>
  (target || viewer.pageView(page)!.el).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType, button: 0, clientX: x, clientY: y }));
const tap = (x: number, y: number, pointerType = 'touch') => {
  send('pointerdown', x, y, null, pointerType);
  send('pointerup', x, y, null, pointerType);
};
const add = (o: Partial<Obj>) => app.store.addObj(page, { type: 'box', x: 100, y: 100, w: 14, h: 14, ...o } as Obj, { select: false })!;
const drawn = (id: string) => document.querySelector<HTMLElement>(`.obj[data-id="${id}"]`)!;
const handle = (id: string, name: string) => drawn(id).querySelector<HTMLElement>(`[data-handle="${name}"]`)!;
const idOf = (o: unknown) => (typeof o === 'string' ? o : (o as Obj).id);

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(648);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
  app = new App();
  installBuiltins(app);
  app.registerObjectType({ type: 'box', label: 'Box', resizable: true, render() {}, export() {} } as any);
  app.registerObjectType({ type: 'line', label: 'Line', handles: (o: Obj) => [{ id: 'w', x: o.x, y: o.y }, { id: 'e', x: o.x + o.w, y: o.y }], render() {}, export() {} } as any);
  viewer = app.viewer = new Viewer(app);
  document.body.append(viewer.el);
  app.store.addSource({ id: 's', name: 'a.pdf', bytes: new Uint8Array(), pdf: { loadingTask: { destroy: async () => {} } }, numPages: 1, encrypted: false } as unknown as Source);
  app.store.insertPages(0, [{ src: 's', index: 0, rotate: 0, w: 600, h: 800 }]);
  page = app.store.pages[0].id;
  viewer.pageView(page)!.visible = true;
  app.setTool('select');
});

afterEach(() => {
  document.documentElement.removeAttribute('data-touch');
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('small items on a touch screen', () => {
  it('are picked up by a finger that just misses them, but not by a mouse', () => {
    const id = idOf(add({}));
    tap(124, 107, 'mouse');
    expect(app.store.selection).toEqual([]);
    tap(124, 107);
    expect(app.store.selection).toEqual([id]);
    tap(300, 400);
    expect(app.store.selection).toEqual([]);
  });

  it('get their handles moved out of the way, by how close together the handles are', () => {
    const look = (o: Partial<Obj>) => {
      const id = idOf(add(o));
      app.store.select([id]);
      return [...drawn(id).classList].filter((c) => /tiny|compact/.test(c)).join();
    };
    expect(look({})).toBe('obj-tiny');
    expect(look({ w: 200, h: 60 })).toBe('obj-compact');
    expect(look({ w: 200, h: 120 })).toBe('');
    expect(look({ type: 'line', w: 30, h: 1 })).toBe('obj-tiny');
    expect(look({ type: 'line', w: 200, h: 1 })).toBe('');
  });

  it('have handles that know which way is outward', () => {
    const id = idOf(add({}));
    app.store.select([id]);
    const way = (name: string) => ['--ox', '--oy'].map((p) => Number(handle(id, name).style.getPropertyValue(p)));
    expect(way('nw')).toEqual([-1, -1]);
    expect(way('se')).toEqual([1, 1]);
    expect(way('e')).toEqual([1, 0]);
  });

  it.each(['touch', 'mouse'])('grow by as much as the pointer moves, wherever it took hold of the handle (%s)', (kind) => {
    document.documentElement.setAttribute('data-touch', ''); // an iPad can have a trackpad too
    const id = idOf(add({}));
    app.store.select([id]);
    send('pointerdown', 134, 138, handle(id, 'se'), kind);
    send('pointermove', 164, 168, document.body, kind);
    send('pointerup', 164, 168, document.body, kind);
    expect(app.store.obj(id)).toMatchObject({ x: 100, y: 100, w: 44, h: 44 });
  });

  it('follow the pointer on a computer, as before', () => {
    const id = idOf(add({}));
    app.store.select([id]);
    send('pointerdown', 116, 116, handle(id, 'se'), 'mouse');
    send('pointermove', 144, 144, document.body, 'mouse');
    send('pointerup', 144, 144, document.body, 'mouse');
    expect(app.store.obj(id)).toMatchObject({ x: 100, y: 100, w: 44, h: 44 });
  });
});
