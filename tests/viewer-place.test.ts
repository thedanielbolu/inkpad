import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import type { Source } from '../src/core/types';
import { Viewer } from '../src/ui/viewer';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: async () => ({ getViewport: () => ({ width: 1, height: 1 }), render: () => ({ promise: Promise.resolve(), cancel() {} }), getTextContent: async () => ({}) }),
  pdfjs: { AnnotationMode: { ENABLE: 1 }, TextLayer: class { async render() {} cancel() {} } },
}));

// jsdom has no layout, so give the viewer a size and stack the pages the way the stylesheet does.
let width = 648;
let hidden = false;
const px = (el: HTMLElement) => parseFloat(el.style.height || '0') + parseFloat(el.style.marginBottom || '0');
const real: Record<string, PropertyDescriptor | undefined> = {};
const fake: Record<string, (this: HTMLElement) => unknown> = {
  clientWidth() { return hidden ? 0 : width; },
  clientHeight() { return hidden ? 0 : 600; },
  offsetParent() { return hidden ? null : document.body; },
  offsetHeight() { return parseFloat(this.style.height || '0'); },
  offsetTop() {
    if (hidden || !this.classList.contains('pv')) return 0;
    let top = 24;
    for (let p = this.previousElementSibling as HTMLElement | null; p; p = p.previousElementSibling as HTMLElement | null) top += px(p);
    return top;
  },
};

let app: App;
let viewer: Viewer;
const ids = () => app.store.pages.map((p) => p.id);
const topOf = (id: string) => viewer.pageView(id)!.el.offsetTop;
const scrollTo = (y: number) => {
  viewer.el.scrollTop = y;
  viewer.el.dispatchEvent(new Event('scroll'));
  vi.runAllTimers();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
  for (const [k, get] of Object.entries(fake)) {
    real[k] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, k);
    Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get });
  }
  width = 648;
  hidden = false;
  app = new App();
  viewer = app.viewer = new Viewer(app);
  document.body.append(viewer.el);
  app.store.addSource({ id: 's', name: 'a.pdf', bytes: new Uint8Array(), pdf: { loadingTask: { destroy: async () => {} } }, numPages: 5, encrypted: false } as unknown as Source);
  app.store.insertPages(0, Array.from({ length: 5 }, (_, index) => ({ src: 's', index, rotate: 0 as const, w: 600, h: 800 })));
  vi.runAllTimers();
});

afterEach(() => {
  for (const [k, d] of Object.entries(real)) {
    if (d) Object.defineProperty(HTMLElement.prototype, k, d);
    else delete (HTMLElement.prototype as any)[k];
  }
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the current page', () => {
  it('follows the document order after pages are moved', () => {
    app.store.movePages([ids()[0]], 4);
    const seen = ids().map((id) => {
      scrollTo(topOf(id));
      return viewer.currentPageIndex();
    });
    expect(seen).toEqual([0, 1, 2, 3, 4]);
  });

  it('stays the same, at the same spot, when it is moved', () => {
    const id = ids()[2];
    scrollTo(topOf(id) + 80);
    app.store.movePages([id], 0);
    expect(viewer.currentPageId).toBe(id);
    expect(viewer.el.scrollTop).toBe(topOf(id) + 80);
  });

  it('becomes the next page when it is deleted', () => {
    const [, , third, fourth] = ids();
    scrollTo(topOf(third) + 80);
    app.store.removePages([third]);
    expect(viewer.currentPageId).toBe(fourth);
    expect(viewer.el.scrollTop).toBe(topOf(fourth) + 80);
  });

  it('is kept while another view covers the pages, and put back after', () => {
    const id = ids()[2];
    scrollTo(topOf(id) + 80);
    hidden = true;
    viewer.el.scrollTop = 0;
    app.store.movePages([ids()[0]], 4);
    expect(viewer.currentPageId).toBe(id);
    hidden = false;
    viewer.layout();
    expect(viewer.el.scrollTop).toBe(topOf(id) + 80);
  });

  it('can be chosen while another view covers the pages', () => {
    hidden = true;
    viewer.layout();
    viewer.goToPage(3);
    hidden = false;
    viewer.layout();
    expect(viewer.currentPageIndex()).toBe(3);
    expect(viewer.el.scrollTop).toBe(topOf(ids()[3]) - 12);
  });

  it('keeps its place when the window changes width', () => {
    const id = ids()[2];
    scrollTo(topOf(id) + 100);
    width = 348; // half the scale
    viewer.layout();
    expect(viewer.scale).toBeCloseTo(0.5);
    expect(viewer.el.scrollTop).toBeCloseTo(topOf(id) + 50);
  });
});
