import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import type { Source } from '../src/core/types';
import { Viewer } from '../src/ui/viewer';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: async () => ({ getViewport: () => ({ width: 1, height: 1 }), render: () => ({ promise: Promise.resolve(), cancel() {} }), getTextContent: async () => ({}) }),
  pdfjs: { AnnotationMode: { ENABLE: 1 }, TextLayer: class { async render() {} cancel() {} } },
}));

// jsdom has no layout, so give the viewer a size, stack the pages the way the stylesheet does, and scroll like a
// browser: never past the end, and a smooth scroll takes time and stops when something else scrolls.
let width = 648;
let height = 600;
let hidden = false;
const px = (el: HTMLElement) => parseFloat(el.style.height || '0') + parseFloat(el.style.marginBottom || '0');
const real: Record<string, PropertyDescriptor | undefined> = {};
const fake: Record<string, (this: HTMLElement) => unknown> = {
  clientWidth() { return hidden ? 0 : width; },
  clientHeight() { return hidden ? 0 : height; },
  offsetParent() { return hidden ? null : document.body; },
  offsetHeight() { return parseFloat(this.style.height || '0'); },
  offsetTop() {
    if (hidden || !this.classList.contains('pv')) return 0;
    let top = 24;
    for (let p = this.previousElementSibling as HTMLElement | null; p; p = p.previousElementSibling as HTMLElement | null) top += px(p);
    return top;
  },
};

const SMOOTH_MS = 500;
function scrolling(el: HTMLElement) {
  let at = 0;
  let run = 0;
  const end = () => Math.max(0, Array.from(el.querySelectorAll<HTMLElement>('.pv')).reduce((sum, p) => sum + px(p), 48) - height);
  const put = (y: number) => {
    const to = Math.min(Math.max(0, y), end());
    if (hidden || to === at) return;
    at = to;
    requestAnimationFrame(() => el.dispatchEvent(new Event('scroll')));
  };
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => (hidden ? 0 : end() + height) });
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => (hidden ? 0 : Math.min(at, end())), set: (y) => (run++, put(y)) });
  el.scrollTo = (({ top, behavior }: ScrollToOptions) => {
    const mine = ++run;
    if (behavior === 'instant') return put(top!);
    const from = at, t0 = performance.now();
    const step = () => {
      if (mine !== run) return;
      const k = Math.min(1, (performance.now() - t0) / SMOOTH_MS);
      put(from + (top! - from) * k);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }) as typeof el.scrollTo;
}

let app: App;
let viewer: Viewer;
const ids = () => app.store.pages.map((p) => p.id);
const topOf = (id: string) => viewer.pageView(id)!.el.offsetTop;
const scrollTo = (y: number) => {
  viewer.el.scrollTop = y;
  vi.advanceTimersByTime(2000);
};
const add = (sizes: [number, number][]) => app.store.insertPages(app.store.pages.length, sizes.map(([w, h], index) => ({ src: 's', index, rotate: 0 as const, w, h })));
const replace = (sizes: [number, number][]) => {
  const old = ids();
  add(sizes);
  app.store.removePages(old);
  vi.advanceTimersByTime(2000);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
  for (const [k, get] of Object.entries(fake)) {
    real[k] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, k);
    Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get });
  }
  width = 648;
  height = 600;
  hidden = false;
  app = new App();
  viewer = app.viewer = new Viewer(app);
  document.body.append(viewer.el);
  scrolling(viewer.el);
  app.store.addSource({ id: 's', name: 'a.pdf', bytes: new Uint8Array(), pdf: { loadingTask: { destroy: async () => {} } }, numPages: 5, encrypted: false } as unknown as Source);
  add(Array.from({ length: 5 }, () => [600, 800]));
  vi.advanceTimersByTime(2000);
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

  it('is the page that gets turned, however often and wherever the view is', () => {
    const wrong: string[] = [];
    for (let y = 0; y <= viewer.el.scrollHeight - 600; y += 23) {
      scrollTo(y);
      const from = viewer.el.scrollTop;
      const id = viewer.currentPageId!;
      for (const turn of [90, 180]) {
        app.store.rotatePages([viewer.currentPageId!], 90);
        vi.advanceTimersByTime(2000);
        if (viewer.currentPageId !== id || app.store.page(id)!.rotate !== turn) wrong.push(`${y}: turn ${turn}`);
      }
      const view = [viewer.el.scrollTop, viewer.el.scrollTop + 600];
      if (view[1] < topOf(id) + 1 || view[0] > topOf(id) + viewer.pageView(id)!.el.offsetHeight - 1) wrong.push(`${y}: out of sight`);
      app.store.undo();
      app.store.undo();
      vi.advanceTimersByTime(2000);
      if (Math.abs(viewer.el.scrollTop - from) > 1) wrong.push(`${y}: undo went to ${viewer.el.scrollTop}`);
    }
    expect(wrong).toEqual([]);
  });

  it('is known, and kept in place, before the browser has reported a scroll', () => {
    const all = ids();
    viewer.el.scrollTop = topOf(all[2]) + 80; // the event is still to come: the browser is busy
    expect(viewer.currentPageId).toBe(all[2]);
    viewer.el.scrollTop = topOf(all[3]) + 80;
    app.store.rotatePages([all[0]], 180);
    expect(viewer.currentPageId).toBe(all[3]);
    expect(viewer.el.scrollTop).toBe(topOf(all[3]) + 80);
    viewer.el.scrollTop = topOf(all[1]) + 50;
    app.store.removePages([all[1]]);
    expect(viewer.currentPageId).toBe(all[2]);
    expect(viewer.el.scrollTop).toBe(topOf(all[2]) + 50);
    viewer.el.scrollTop = topOf(all[3]) + 100;
    width = 348; // half the scale
    viewer.layout();
    expect(viewer.currentPageId).toBe(all[3]);
    expect(viewer.el.scrollTop).toBeCloseTo(topOf(all[3]) + 50);
  });

  it('starts at the top of the next document, and never names a page that is gone', () => {
    scrollTo(topOf(ids()[3]) + 80);
    const named: (boolean | undefined)[] = [];
    viewer.on('page', (id) => named.push(!!app.store.page(id)));
    app.store.removePages([ids()[3]]);
    app.store.emit('doc'); // as opening another file does, at the end
    vi.advanceTimersByTime(2000);
    expect(viewer.currentPageIndex()).toBe(0);
    expect(viewer.el.scrollTop).toBe(0);
    expect(named.length).toBeGreaterThan(0);
    expect(named).not.toContain(false);
  });

  it('is found again when a document that was emptied gets its pages back', () => {
    const all = ids();
    app.store.undo(); // takes back that the pages were added
    expect(viewer.currentPageId).toBe(null);
    app.store.redo();
    expect(viewer.currentPageId).toBe(all[0]);
  });

  it('is the next page that is left when several are deleted', () => {
    const all = ids();
    scrollTo(topOf(all[2]) + 80);
    app.store.removePages(all.slice(0, 3));
    expect(viewer.currentPageId).toBe(all[3]);
    app.store.undo();
    scrollTo(topOf(all[4]) + 80);
    app.store.removePages(all.slice(3));
    expect(viewer.currentPageId).toBe(all[2]);
  });

  it('can be a first or last page that is too short to fill much of the view', () => {
    replace([[600, 150], [600, 800], [600, 800], [600, 150]]);
    scrollTo(0);
    expect(viewer.currentPageIndex()).toBe(0);
    scrollTo(99999);
    expect(viewer.currentPageIndex()).toBe(3);
    viewer.goToPage(1);
    vi.advanceTimersByTime(2000);
    viewer.goToPage(3);
    vi.advanceTimersByTime(3000);
    expect(viewer.currentPageIndex()).toBe(3);
  });
});

describe('turning an iPad, or resizing the window', () => {
  /** The page at the top of the view and how far down it the view starts, in page points. */
  const top = () => {
    const at = ids().findLast((id) => topOf(id) <= viewer.el.scrollTop) ?? ids()[0];
    return { page: ids().indexOf(at), y: (viewer.el.scrollTop - topOf(at)) / viewer.scale };
  };
  const portrait = () => { [width, height] = [448, 1100]; viewer.layout(); };
  const landscape = () => { [width, height] = [848, 600]; viewer.layout(); };

  it('keeps the text at the top of the view there, however often', () => {
    portrait();
    for (const y of [700, 1100, 1390]) {
      scrollTo(y);
      const from = top();
      const read = viewer.currentPageIndex();
      for (let i = 0; i < 10; i++) {
        landscape();
        expect(top().page).toBe(from.page);
        expect(top().y).toBeCloseTo(from.y, 0);
        // Whatever the page number says is in view.
        const page = viewer.pageView(viewer.currentPageId!)!.el;
        const seen = Math.min(page.offsetTop + page.offsetHeight, viewer.el.scrollTop + height) - Math.max(page.offsetTop, viewer.el.scrollTop);
        expect(seen).toBeGreaterThan(height * 0.35 - 20);
        portrait();
      }
      expect(top().y).toBeCloseTo(from.y, 0);
      expect(viewer.currentPageIndex()).toBe(read);
    }
  });

  it('stays at the top of the document', () => {
    for (let i = 0; i < 3; i++) {
      portrait();
      expect(viewer.el.scrollTop).toBe(0);
      landscape();
      expect(viewer.el.scrollTop).toBe(0);
    }
  });

  it('comes back to the end of the document', () => {
    landscape();
    scrollTo(99999);
    const from = viewer.el.scrollTop;
    portrait();
    expect(viewer.currentPageIndex()).toBe(4);
    landscape();
    expect(viewer.el.scrollTop).toBeCloseTo(from, 0);
  });

  it.each(['jumped to', 'scrolled to'])('keeps the page number of a slide that was %s near the end', (how) => {
    replace(Array.from({ length: 12 }, () => [600, 338]));
    if (how === 'jumped to') viewer.goToPage(10, { instant: true });
    else scrollTo(topOf(ids()[10]) - 200);
    vi.advanceTimersByTime(100);
    expect(viewer.currentPageIndex()).toBe(10);
    for (const size of [900, 600, 1009, 600]) {
      height = size;
      // The browser moves the view when it can not be scrolled as far any more, and reports that as a scroll.
      viewer.el.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(60);
      viewer.layout();
      vi.advanceTimersByTime(100);
      expect(viewer.currentPageIndex()).toBe(10);
    }
  });

  it('never leaves the current page out of sight', () => {
    height = 1100;
    viewer.layout();
    scrollTo(topOf(ids()[2]) - 380); // page 3 is just above a third of the way down
    expect(viewer.currentPageIndex()).toBe(2);
    height = 300;
    viewer.layout();
    expect(viewer.currentPageIndex()).toBe(1);
  });

  it('leaves a short page that was jumped to where it is', () => {
    replace([[600, 800], [600, 100], [600, 800], [600, 800]]);
    viewer.goToPage(1, { instant: true });
    vi.advanceTimersByTime(100);
    const at = viewer.el.scrollTop;
    viewer.layout();
    expect(viewer.el.scrollTop).toBe(at);
    expect(viewer.currentPageIndex()).toBe(1);
    portrait();
    expect(viewer.currentPageIndex()).toBe(1);
    expect(viewer.el.scrollTop).toBe(topOf(ids()[1]) - 12);
  });
});

describe('Fit Page', () => {
  it('settles on one page when the sizes differ a lot', () => {
    replace([...Array(6).fill([595, 842]), [3024, 2268], ...Array(6).fill([595, 842])] as [number, number][]);
    const jumpy: string[] = [];
    for (let y = 0; y < 13; y += 0.1) {
      viewer.setZoom('fit-width');
      vi.advanceTimersByTime(2000);
      scrollTo((y / 13) * viewer.el.scrollHeight);
      viewer.setZoom('fit-page');
      const at = [viewer.scale, viewer.currentPageIndex(), viewer.el.scrollTop];
      for (let i = 0; i < 4; i++) {
        height = 600 - (i % 2) * 15; // the scroll bar below comes and goes
        viewer.layout();
        vi.advanceTimersByTime(60);
      }
      height = 600;
      viewer.layout();
      const now = [viewer.scale, viewer.currentPageIndex(), viewer.el.scrollTop];
      if (now.some((v, i) => Math.abs(v - at[i]) > (i === 2 ? 40 : 0.02))) jumpy.push(`${y.toFixed(1)}: ${at} became ${now}`);
    }
    expect(jumpy).toEqual([]);
  });
});

describe('a jump to a page', () => {
  it('to something at the foot of it stays put when the pages are laid out again', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.offsetTop - viewer.el.scrollTop;
      return { top, bottom: top + this.offsetHeight, left: 0, right: 600, width: 600, height: this.offsetHeight, x: 0, y: top } as DOMRect;
    });
    for (const y of [10, 400, 700, 760, 799]) {
      viewer.goToPage(2, { y, instant: true });
      vi.advanceTimersByTime(100);
      const at = viewer.el.scrollTop;
      viewer.layout();
      expect(viewer.el.scrollTop).toBe(at);
      expect(viewer.currentPageIndex()).toBe(2);
      const down = topOf(ids()[2]) + y - at;
      expect(down).toBeGreaterThan(100); // about a quarter of the way down the view
      expect(down).toBeLessThan(230);
    }
    vi.restoreAllMocks();
  });

  it('shows the page it is going to, not the ones on the way', () => {
    const seen: string[] = [];
    viewer.on('page', (id) => seen.push(id));
    viewer.goToPage(4);
    vi.advanceTimersByTime(3000);
    expect(seen).toEqual([ids()[4]]);
    expect(viewer.el.scrollTop).toBe(topOf(ids()[4]) - 12);
  });

  it('arrives even when the pages change size on the way', () => {
    viewer.goToPage(3);
    vi.advanceTimersByTime(60);
    width = 348; // half the scale, as when a sidebar opens or a scroll bar appears
    viewer.layout();
    vi.advanceTimersByTime(3000);
    expect(viewer.currentPageIndex()).toBe(3);
    expect(viewer.el.scrollTop).toBe(topOf(ids()[3]) - 12);
  });

  it.each([new WheelEvent('wheel'), new KeyboardEvent('keydown', { key: ' ' }), new Event('pointerdown')])('gives way when the person scrolls (%#)', (input) => {
    viewer.goToPage(4);
    vi.advanceTimersByTime(100);
    viewer.el.dispatchEvent(input);
    viewer.el.scrollTop = topOf(ids()[1]);
    expect(viewer.currentPageIndex()).toBe(1);
  });

  it('is over once it has arrived', () => {
    viewer.goToPage(4);
    vi.advanceTimersByTime(SMOOTH_MS + 40);
    viewer.el.scrollTop = topOf(ids()[1]); // such as with the scroll bar
    expect(viewer.currentPageIndex()).toBe(1);
    viewer.goToPage(2, { instant: true });
    viewer.goToPage(2); // already there
    vi.advanceTimersByTime(40);
    viewer.el.scrollTop = topOf(ids()[0]);
    expect(viewer.currentPageIndex()).toBe(0);
  });

  it('counts on from the page it is going to', () => {
    for (let i = 0; i < 3; i++) {
      viewer.goToPage(viewer.currentPageIndex() + 1);
      vi.advanceTimersByTime(60);
    }
    vi.advanceTimersByTime(3000);
    expect(viewer.currentPageIndex()).toBe(3);
  });

  it('goes by where it stopped when something else cut it short', () => {
    viewer.goToPage(4);
    vi.advanceTimersByTime(100);
    viewer.el.scrollTop = topOf(ids()[1]);
    vi.advanceTimersByTime(3000);
    expect(viewer.currentPageIndex()).toBe(1);
  });
});
