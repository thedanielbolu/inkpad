/**
 * Smoke test of the Compare view wiring with a fake app and a mocked pdf.js: header, change list, selection,
 * keyboard, swap, visual mode, zoom, close (returns to the previous view and frees the loaded files).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TextItem } from '../src/core/types';

const TEXT: Record<string, string[]> = {
  'old.pdf': ['The quick brown fox', 'jumps over the lazy dog'],
  'new.pdf': ['The quick red fox', 'jumps over the lazy dog', 'An extra page'],
  'scan.pdf': [''],
};

vi.mock('../src/core/pdf', () => ({
  getPdfPage: vi.fn(async () => ({
    rotate: 0,
    getViewport: ({ scale, rotation }: { scale: number; rotation?: number }) => ({
      width: ((rotation ?? 0) % 180 ? 792 : 612) * scale,
      height: ((rotation ?? 0) % 180 ? 612 : 792) * scale,
    }),
    render: () => ({ promise: Promise.resolve(), cancel() {} }),
  })),
  getPdfTextItems: vi.fn(async (src: { name: string }, index: number): Promise<TextItem[]> => {
    const line = TEXT[src.name]?.[index] ?? '';
    return line ? [{ str: line, x: 72, y: 72, w: line.length * 6, h: 12, fontSize: 12, angle: 0, origin: 'pdf', eol: true }] : [];
  }),
  pdfjs: { AnnotationMode: { ENABLE: 1 }, RenderingCancelledException: class {} },
}));

import { CompareView } from '../src/features/compare/view';
import type { Side } from '../src/features/compare/sides';

beforeAll(() => {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    private off = false;
    constructor(private cb: (e: any[]) => void) {}
    observe(el: Element) {
      queueMicrotask(() => !this.off && this.cb([{ target: el, isIntersecting: true }]));
    }
    disconnect() {
      this.off = true;
    }
  };
  Element.prototype.scrollIntoView = function () {};
  (HTMLCanvasElement.prototype as any).getContext = function () {
    const white = (w: number, hh: number) => ({ data: new Uint8ClampedArray(w * hh * 4).fill(255), width: w, height: hh });
    return { getImageData: (_x: number, _y: number, w: number, hh: number) => white(w, hh), createImageData: white, putImageData() {}, drawImage() {} };
  };
});

function fakeSource(name: string) {
  const n = TEXT[name].length;
  return { id: name, name, bytes: new Uint8Array(), numPages: n, encrypted: false, pdf: { numPages: n, loadingTask: { destroy: vi.fn(async () => {}) } } } as any;
}

function side(name: string): Side {
  const src = fakeSource(name);
  return { name, owned: src, pages: Array.from({ length: src.numPages }, (_, index) => ({ src, index, rotate: 0 as const, bw: 612, bh: 792 })) };
}

function fakeApp() {
  let view: CompareView;
  const app: any = {
    activeView: 'pages',
    activeMode: 'view',
    activeTool: 'select',
    busy: false,
    on: () => {},
    store: { isOpen: false, fileName: '', pages: [], on: () => {}, page: () => undefined, source: () => undefined },
    settings: { get: (_k: string, d: unknown) => d, set: () => {} },
    ui: { progress: () => ({ set() {}, cancelled: false, close() {} }), toast: vi.fn() },
    showView(id: string) {
      if (this.activeView === id) return;
      const was = this.activeView;
      this.activeView = id;
      if (was === 'compare') view.hide();
      if (id === 'compare') view.show();
    },
    setMode: vi.fn(),
    setTool: vi.fn(),
    tool: () => undefined,
    reportError: vi.fn(),
    run: vi.fn(),
  };
  view = new CompareView(app);
  const host = document.createElement('div');
  document.body.append(host);
  view.mount(host);
  return { app, view, host };
}

async function until(cond: () => boolean, ms = 4000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const count = (host: HTMLElement) => host.querySelector('.compare-count')!.textContent || '';
const items = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('.compare-item')];

afterEach(() => document.body.replaceChildren());

describe('compare: view', () => {
  it('compares text, lists changes, navigates, swaps, switches to visual, zooms and closes', async () => {
    const { app, view, host } = fakeApp();
    const A = side('old.pdf');
    const B = side('new.pdf');
    view.open(A, B);
    expect(app.activeView).toBe('compare');
    const names = [...host.querySelectorAll('.compare-head .compare-file-name')].map((e) => e.textContent);
    expect(names).toEqual(['old.pdf', 'new.pdf']);

    await until(() => count(host) !== 'Comparing…');
    expect(app.reportError).not.toHaveBeenCalled();
    expect(count(host)).toBe('2 changes');
    const rows = items(host);
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('brown');
    expect(rows[0].textContent).toContain('red');
    expect(rows[0].textContent).toContain('Page 1');
    expect(rows[1].textContent).toContain('An extra page');
    expect(rows[1].textContent).toContain('Page 3');

    // One page row per page of the longer file; the missing page is a placeholder.
    expect(host.querySelectorAll('.compare-pane')[0].querySelectorAll('.compare-cell')).toHaveLength(3);
    expect(host.querySelectorAll('.compare-pane')[0].querySelector('.compare-missing')).not.toBeNull();

    // Pages render lazily and get highlights: red on the left, green on the right.
    await until(() => host.querySelectorAll('.compare-mark-del').length > 0 && host.querySelectorAll('.compare-mark-ins').length > 0);

    rows[0].click();
    expect(count(host)).toBe('1 of 2 changes');
    expect(items(host)[0].getAttribute('aria-current')).toBe('true');
    host.querySelector('.compare-root')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    expect(count(host)).toBe('2 of 2 changes');

    // Swap: the insertion becomes a deletion.
    host.querySelector<HTMLButtonElement>('[aria-label="Swap sides"]')!.click();
    await until(() => count(host) === '2 changes');
    expect([...host.querySelectorAll('.compare-head .compare-file-name')].map((e) => e.textContent)).toEqual(['new.pdf', 'old.pdf']);
    expect(items(host)[1].textContent).toContain('Deleted');

    // Visual: identical renderings, one page only in one file.
    const visualBtn = [...host.querySelectorAll<HTMLButtonElement>('.compare-seg button')].find((b) => b.textContent === 'Visual')!;
    visualBtn.click();
    expect(visualBtn.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector<HTMLElement>('.compare-opacity')!.hidden).toBe(false);
    await until(() => count(host) !== 'Comparing…');
    expect(count(host)).toBe('1 difference');
    expect(items(host)[0].textContent).toContain('Page only in new.pdf');

    // Zoom relayouts both columns without losing the comparison.
    expect(view.zoomable).toBe(true);
    const before = host.querySelector<HTMLElement>('.compare-slot')!.style.width;
    view.zoomBy(1.25);
    expect(host.querySelector<HTMLElement>('.compare-slot')!.style.width).not.toBe(before);
    view.zoomBy(0);
    expect(host.querySelector<HTMLElement>('.compare-slot')!.style.width).toBe(before);

    // Close returns to the previous view and frees both files.
    const pane = host.querySelector('.compare-pane')!;
    await until(() => !!pane.querySelector('canvas'));
    const canvas = pane.querySelector('canvas')!;
    host.querySelector<HTMLButtonElement>('[aria-label="Close comparison"]')!.click();
    expect(pane.querySelector('.compare-cell')).toBeNull();
    expect(canvas.width).toBe(0);
    expect(app.activeView).toBe('pages');
    expect(host.querySelector('.compare-head')).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    expect(A.pages[0].src.pdf.loadingTask.destroy).toHaveBeenCalled();
    expect(B.pages[0].src.pdf.loadingTask.destroy).toHaveBeenCalled();
  });

  it('does not report identical text when neither file has a text layer', async () => {
    const { view, host } = fakeApp();
    view.open(side('scan.pdf'), side('scan.pdf'));
    await until(() => count(host) !== 'Comparing…');
    expect(count(host)).toBe('No text to compare');
    expect(host.querySelector('.compare-empty')!.textContent).toContain('Compare visually');
    view.close();
  });

  it('says when the text is the same and Escape closes', async () => {
    const { app, view, host } = fakeApp();
    view.open(side('old.pdf'), side('old.pdf'));
    await until(() => count(host) !== 'Comparing…');
    expect(count(host)).toBe('No changes');
    expect(host.querySelector('.compare-empty')!.textContent).toContain('same');
    host.querySelector('.compare-root')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(app.activeView).toBe('pages');
  });
});
