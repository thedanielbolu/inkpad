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
  app.registerObjectType({ type: 'mark', label: 'Highlight', movable: false, resizable: false, render() {}, export() {} } as any);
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

describe('a drawn box', () => {
  /** Only its line can be hit, as with the drawing tools. */
  const outline = (o: Obj, x: number, y: number) => {
    const inside = (d: number) => x > o.x + d && x < o.x + o.w - d && y > o.y + d && y < o.y + o.h - d;
    return inside(-3) && !inside(3);
  };

  it('can be picked up beside its line, however large it is', () => {
    app.registerObjectType({ type: 'outline', label: 'Box', resizable: true, hitTest: outline, render() {}, export() {} } as any);
    const id = idOf(add({ type: 'outline', x: 100, y: 100, w: 300, h: 200 }));
    tap(250, 88, 'mouse');
    expect(app.store.selection).toEqual([]);
    for (const y of [88, 112]) {
      app.store.select([]);
      tap(250, y);
      expect(app.store.selection).toEqual([id]);
    }
    tap(250, 200); // well inside
    expect(app.store.selection).toEqual([]);
  });
});

describe('a highlight', () => {
  it('does not take taps meant for the text beside it', () => {
    const id = idOf(add({ type: 'mark', x: 60, y: 100, w: 480, h: 12 }));
    tap(300, 122);
    expect(app.store.selection).toEqual([]);
    tap(300, 106);
    expect(app.store.selection).toEqual([id]);
  });
});

describe('a short text right beside the selected one', () => {
  let selected: string;
  let beside: string;
  /** Where the left handle of the selected text is drawn: 14 px out, beside or on top of the other text. */
  const drawn = { left: 122, right: 138, top: 101, bottom: 117 };

  beforeEach(() => {
    document.documentElement.setAttribute('data-touch', '');
    drawn.left = 122;
    beside = idOf(add({ x: 100, y: 100, w: 18, h: 18 }));
    selected = idOf(add({ x: 144, y: 100, w: 18, h: 18 }));
    app.store.select([selected]);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.dataset.handle ? { ...drawn, x: 122, y: 101, width: 16, height: 16 } : { left: 0, top: 0, right: 600, bottom: 800, x: 0, y: 0, width: 600, height: 800 }) as DOMRect;
    });
  });

  it('can be tapped, though the handle reaches over it', () => {
    send('pointerdown', 110, 109, handle(selected, 'sw'));
    send('pointerup', 110, 109, handle(selected, 'sw'));
    expect(app.store.selection).toEqual([beside]);
  });

  it('can be tapped, and edited with a double tap, where the handle is drawn over it', () => {
    drawn.left = 105;
    const edit = vi.fn();
    app.registry.objectTypes.get('box')!.onDoubleClick = edit;
    send('pointerdown', 110, 109, handle(selected, 'sw'));
    send('pointerup', 110, 109, handle(selected, 'sw'));
    expect(app.store.selection).toEqual([beside]);
    tap(110, 109);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('gets the menu when it is held there, like a tap', () => {
    drawn.left = 105;
    const menu = () => handle(selected, 'sw')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 110, clientY: 109 }));
    menu(); // not trusted, as from our own long press
    expect(app.store.selection).toEqual([beside]);
    app.ui.closeMenu();
  });

  it('stays put when the handle that is drawn over it is dragged', () => {
    drawn.left = 105;
    send('pointerdown', 110, 109, handle(selected, 'sw'));
    for (const [x, y] of [[106, 117], [100, 129]]) send('pointermove', x, y, document.body);
    send('pointerup', 100, 129, document.body);
    expect(app.store.selection).toEqual([selected]);
    expect(app.store.obj(selected)).toMatchObject({ x: 134, y: 100, w: 28, h: 38 });
    expect(app.store.obj(beside)).toMatchObject({ x: 100, y: 100, w: 18, h: 18 });
  });

  it('gives way to the handle when it is a large item underneath', () => {
    app.store.updateObjs([beside], (o) => Object.assign(o, { x: 20, y: 20, w: 300, h: 300 }));
    send('pointerdown', 110, 109, handle(selected, 'sw'));
    send('pointermove', 100, 129, document.body);
    send('pointerup', 100, 129, document.body);
    expect(app.store.selection).toEqual([selected]);
    expect(app.store.obj(selected)).toMatchObject({ x: 134, y: 100, w: 28, h: 38 });
  });
});
