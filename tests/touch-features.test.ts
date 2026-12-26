import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import { installBuiltins } from '../src/core/builtins';
import type { Source } from '../src/core/types';
import comments from '../src/features/comments';
import edit from '../src/features/edit';
import { Organizer } from '../src/features/organize/actions';
import { OrganizeView } from '../src/features/organize/view';
import { Viewer } from '../src/ui/viewer';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: async () => ({ getViewport: () => ({ width: 1, height: 1 }), render: () => ({ promise: Promise.resolve(), cancel() {} }), getTextContent: async () => ({ items: [], styles: {} }) }),
  getPdfTextItems: async () => [],
  pdfjs: { AnnotationMode: { ENABLE: 1 }, TextLayer: class { async render() {} cancel() {} } },
}));

let app: App;
const later = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const send = (el: Element, type: string, pointerType = 'touch', x = 110, y = 110) =>
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType, button: 0, clientX: x, clientY: y }));
const page = () => app.viewer.pageView(app.store.pages[0].id)!.el;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(648);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: (t: string) => ({ width: t.length * 6 }) } as any);
  HTMLElement.prototype.scrollTo = HTMLElement.prototype.scrollIntoView = () => {};
  document.hasFocus = () => true;
  app = new App();
  installBuiltins(app);
  comments.install(app);
  edit.install(app);
  app.viewer = new Viewer(app);
  document.body.append(app.viewer.el);
  app.emit('ready');
  app.store.addSource({ id: 's', name: 'a.pdf', bytes: new Uint8Array(), pdf: { loadingTask: { destroy: async () => {} } }, numPages: 5, encrypted: false } as unknown as Source);
  app.store.insertPages(0, Array.from({ length: 5 }, (_, index) => ({ src: 's', index, rotate: 0 as const, w: 600, h: 800 })));
  app.viewer.views.forEach((pv) => (pv.visible = true));
  app.viewer.layout();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a sticky note', () => {
  const note = () => app.store.addObj(app.store.pages[0].id, { type: 'note', x: 100, y: 100, w: 24, h: 24, text: 'Check this', replies: [], status: 'open' } as any, { select: false });
  const open = () => !!document.querySelector('.comments-pop');

  it.each(['touch', 'mouse'])('opens at the first %s press', async (kind) => {
    note();
    app.setTool('select');
    send(page(), 'pointerdown', kind);
    send(page(), 'pointerup', kind);
    await later();
    expect(open()).toBe(true);
  });

  it('is ready for typing before the tap is over, or an iPad shows no keyboard', () => {
    app.setTool('comments-note');
    send(page(), 'pointerdown');
    let during = '';
    window.addEventListener('pointerup', () => (during = document.activeElement?.className ?? ''), { once: true });
    send(page(), 'pointerup');
    expect(during).toContain('comments-pop-text');
  });

  it('asks for the focus once, because asking twice stops an iPad keyboard on its way up', async () => {
    app.setTool('comments-note');
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    send(page(), 'pointerdown');
    send(page(), 'pointerup');
    await later(60);
    const field = document.querySelector('.comments-pop-text');
    expect(document.activeElement).toBe(field);
    expect(focus.mock.contexts.filter((el) => el === field)).toHaveLength(1);
  });

  it('gets the cursor back when a mouse press moves it to the page', async () => {
    app.setTool('comments-note');
    send(page(), 'pointerdown', 'mouse');
    app.viewer.el.focus();
    await later(60);
    expect(document.activeElement?.className).toContain('comments-pop-text');
  });
});

describe('the text format bar', () => {
  it('keeps the text open when the browser follows a tap with mousedown', async () => {
    const o = app.store.addObj(app.store.pages[0].id, { type: 'textbox', x: 100, y: 100, w: 80, h: 20, text: 'Hello', size: 12, family: 'helvetica', color: '#111111', align: 'left', lineHeight: 1.2, padding: 2, widthMode: 'auto' } as any);
    app.viewer.editSelection();
    await later();
    const bold = document.querySelector<HTMLElement>('.edit-bar [aria-label="Bold"]')!;
    send(bold, 'pointerdown');
    // Unless it is prevented, mousedown takes the focus out of the text, and that ends the editing.
    expect(bold.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false);
    bold.click();
    await later();
    expect(app.store.obj(typeof o === 'string' ? o : o.id)!.bold).toBe(true);
    expect(app.viewer.isEditing).toBe(true);
  });
});

describe('tapping pages in Organize', () => {
  let view: OrganizeView;
  let org: Organizer;
  const selected = () => view.explicit().map((id) => app.store.pageIndex(id) + 1);
  const tap = (n: number) => {
    const tile = document.querySelector(`#organize-tile-${app.store.pages[n - 1].id}`)!;
    send(tile, 'pointerdown');
    send(tile, 'pointerup');
  };

  beforeEach(async () => {
    (app as any).shell = { setPageSelectionProvider() {} };
    org = new Organizer(app);
    view = org.host = new OrganizeView(app, org);
    view.mount(document.body.appendChild(document.createElement('div')));
    app.activeView = 'organize';
    view.show();
    await later();
  });

  it('starts with the page that is tapped, not the one that was being read', () => {
    expect(selected()).toEqual([1]);
    tap(4);
    expect(selected()).toEqual([4]);
    tap(2);
    expect(selected()).toEqual([2, 4]);
    tap(4);
    expect(selected()).toEqual([2]);
  });

  it('keeps the page being read when that is the one tapped', () => {
    tap(1);
    expect(selected()).toEqual([1]);
  });

  it('starts over after a page was opened to look at it', async () => {
    tap(5);
    tap(5); // a double tap opens the page
    app.viewer.goToPage(4, { instant: true });
    view.hide();
    view.show();
    expect(selected()).toEqual([5]);
    tap(2);
    expect(selected()).toEqual([2]);
  });

  it('keeps the pages that were chosen when another one is opened', () => {
    tap(2);
    tap(3);
    tap(5);
    tap(5);
    expect(selected()).toEqual([2, 3]);
  });

  it('starts over after the app moved on to the next page', () => {
    tap(3);
    app.store.removePages([app.store.pages[2].id]);
    view.select([app.store.pages[2].id]); // what Delete does
    tap(1);
    expect(selected()).toEqual([1]);
  });

  it('starts over after a page was held for its menu', async () => {
    const tile = document.querySelector(`#organize-tile-${app.store.pages[1].id}`)!;
    send(tile, 'pointerdown');
    await later(340);
    send(tile, 'pointerup');
    expect(selected()).toEqual([2]);
    tap(4);
    expect(selected()).toEqual([4]);
  });

  it('keeps pages that were just added selected until the next tap', () => {
    view.select([app.store.pages[2].id, app.store.pages[3].id]);
    view.hide();
    view.show();
    expect(selected()).toEqual([3, 4]);
    tap(1);
    expect(selected()).toEqual([1]);
  });

  it('shows the page being read when nothing else was selected', () => {
    view.hide();
    app.viewer.goToPage(3, { instant: true });
    view.show();
    expect(selected()).toEqual([4]);
  });
});
