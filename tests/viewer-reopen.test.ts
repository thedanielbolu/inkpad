import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import type { Source } from '../src/core/types';
import { Viewer } from '../src/ui/viewer';

vi.mock('../src/core/pdf', () => ({
  getPdfPage: (src: Source, index: number) => src.pdf.getPage(index + 1),
  pdfjs: {
    AnnotationMode: { ENABLE: 1 },
    TextLayer: class {
      async render() {}
      cancel() {}
    },
  },
}));

function pdfPage() {
  return {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
    getTextContent: vi.fn(async () => ({})),
  };
}

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const file = { name: 'report.pdf', bytes: new Uint8Array() };
let app: App;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private notify: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[]) => void) {}
    observe(target: Element) {
      queueMicrotask(() => this.notify([{ target, isIntersecting: true }]));
    }
    unobserve() {}
  });
  app = new App();
  app.viewer = new Viewer(app);
  document.body.append(app.viewer.el);
  Object.defineProperties(app.viewer.el, {
    clientWidth: { value: 948 }, offsetParent: { value: document.body }, scrollTo: { value: vi.fn() },
  });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(page: ReturnType<typeof pdfPage>, lookup = Promise.resolve(page)) {
  // The first lookup measures the page during open. The viewer then requests it to paint.
  const getPage = vi.fn(() => lookup).mockResolvedValueOnce(page);
  const pdf = { numPages: 1, getPage, loadingTask: { destroy: vi.fn(async () => {}) } };
  vi.spyOn(app, 'loadSource').mockResolvedValueOnce({
    ...file, id: 'source', numPages: 1, encrypted: false, pdf: pdf as unknown as Source['pdf'],
  });
  expect(await app.openDocument(file)).toBe(true);
  await vi.advanceTimersByTimeAsync(50); // The viewer debounces visible page renders.
  return app.viewer.pageView(app.store.pages[0].id)!;
}

describe('reopening a PDF while the previous viewer is busy', () => {
  it('paints the saved file without asking a cancelled page for text', async () => {
    const old = pdfPage();
    const paint = pending<void>();
    const cancel = vi.fn(() => paint.reject(Object.assign(new Error(), { name: 'RenderingCancelledException' })));
    old.render.mockReturnValue({ promise: paint.promise, cancel });
    // Once the old worker is destroyed, a new text request can wait forever.
    old.getTextContent.mockReturnValue(new Promise(() => {}));
    await open(old);
    expect(old.render).toHaveBeenCalledOnce();
    vi.spyOn(app, 'exportPdf').mockResolvedValue({ ...file, warnings: [], rasterized: false });
    vi.spyOn(app.platform, 'saveFile').mockResolvedValue(file);
    expect(await app.save()).toBe(true);

    const reopened = await open(pdfPage());
    expect(cancel).toHaveBeenCalledOnce();
    expect(old.getTextContent).not.toHaveBeenCalled();
    expect(reopened.canvas.width).toBe(900);
    expect(reopened.renderedScale).toBe(app.viewer.scale);
    expect(reopened.textLayer.querySelector('.endOfContent')).toBeTruthy();
  });

  it('does not paint a detached page if its lookup finishes after reopening', async () => {
    const old = pdfPage();
    const lookup = pending<typeof old>();
    const painted = vi.fn();
    app.viewer.on('rendered', painted);
    await open(old, lookup.promise);
    const reopened = await open(pdfPage());
    expect(painted).toHaveBeenCalledWith(reopened.id);
    lookup.resolve(old);
    await vi.advanceTimersByTimeAsync(0);
    expect(old.render).not.toHaveBeenCalled();
    expect(painted).toHaveBeenCalledOnce();
  });

  it('renders independently of outstanding text work and ignores late results', async () => {
    const old = pdfPage();
    const text = pending<object>();
    old.getTextContent.mockReturnValue(text.promise);
    const removed = await open(old);
    expect(old.getTextContent).toHaveBeenCalledOnce();

    const current = pdfPage();
    const paint = pending<void>();
    current.render.mockReturnValue({ promise: paint.promise, cancel: vi.fn() });
    const reopened = await open(current);
    expect(current.render).toHaveBeenCalledOnce();
    text.resolve({});
    app.viewer.layout();
    await vi.advanceTimersByTimeAsync(50);
    expect(removed.textLayer.childElementCount).toBe(0);
    expect(current.render).toHaveBeenCalledOnce();
    paint.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened.renderedScale).toBe(app.viewer.scale);
    expect(reopened.textLayer.querySelector('.endOfContent')).toBeTruthy();
  });
});
