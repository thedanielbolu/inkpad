import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import type { Source } from '../src/core/types';
import draw from '../src/features/draw';
import { Viewer } from '../src/ui/viewer';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: async () => ({ getViewport: () => ({ width: 1, height: 1 }), render: () => ({ promise: Promise.resolve(), cancel() {} }), getTextContent: async () => ({ items: [], styles: {} }) }),
  getPdfTextItems: async () => [],
  pdfjs: { AnnotationMode: { ENABLE: 1 }, TextLayer: class { async render() {} cancel() {} } },
}));

let app: App;
type At = [number, number];
const page = () => app.viewer.pageView(app.store.pages[0].id)!.el;
const pointer = (type: string, [x, y]: At, kind: string, packed: At[] = []) => {
  const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: kind, button: 0, clientX: x, clientY: y });
  e.getCoalescedEvents = () => packed.map((p) => pointer(type, p, kind));
  return e;
};
/** One stroke as Safari on iPad reports it: a single move, with everywhere the finger went inside it. */
const stroke = (path: At[], kind: string) => {
  page().dispatchEvent(pointer('pointerdown', path[0], kind));
  page().dispatchEvent(pointer('pointermove', path.at(-1)!, kind, path.slice(1)));
  page().dispatchEvent(pointer('pointerup', path.at(-1)!, kind));
};
const drawn = () => app.store.allObjs().filter((o) => o.type === 'ink');

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(648);
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
  app = new App();
  draw.install(app);
  app.viewer = new Viewer(app);
  document.body.append(app.viewer.el);
  app.store.addSource({ id: 's', name: 'a.pdf', bytes: new Uint8Array(), pdf: { loadingTask: { destroy: async () => {} } }, numPages: 1, encrypted: false } as unknown as Source);
  app.store.insertPages(0, [{ src: 's', index: 0, rotate: 0, w: 600, h: 800 }]);
  app.viewer.views.forEach((pv) => (pv.visible = true));
  app.viewer.layout();
});
afterEach(() => {
  document.body.replaceChildren();
  delete (navigator as any).maxTouchPoints;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('drawing when the browser packs many points into one move', () => {
  it.each(['touch', 'pen', 'mouse'])('keeps the curve of a %s stroke', (kind) => {
    app.setTool('draw-pen');
    stroke([[100, 100], [130, 60], [160, 100], [190, 140], [220, 100]], kind);
    const { scale } = app.viewer;
    const [pts] = drawn()[0].strokes as number[][][];
    const y = pts.map((p) => Math.round(p[1] * scale));
    expect(Math.min(...y)).toBe(60);
    expect(Math.max(...y)).toBe(140);
  });

  it('erases what the finger passed over, not what lies on a straight line between its ends', () => {
    app.setTool('draw-pen');
    stroke([[300, 40], [330, 40]], 'mouse'); // on the way
    app.store.emit('doc'); // so that the next stroke starts a drawing of its own
    stroke([[300, 200], [330, 200]], 'mouse'); // between the ends
    expect(drawn()).toHaveLength(2);
    app.setTool('draw-eraser');
    stroke([[200, 200], [315, 40], [430, 200]], 'touch');
    const { scale } = app.viewer;
    expect(drawn().map((o) => Math.round((o.strokes as number[][][])[0][0][1] * scale))).toEqual([200]);
  });
});
