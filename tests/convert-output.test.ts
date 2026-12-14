/**
 * Output paths of Convert: protection on compressed copies, print intent and burned-in redactions
 * when rendering pages, and the streaming zip for Export as Images.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import type { App } from '../src/core/app';
import type { ExportOptions } from '../src/core/export';
import type { Page } from '../src/core/types';

// pdf.js is replaced by fakes: these tests only check what Convert asks it to do.
vi.mock('../src/core/pdf', () => {
  class RenderingCancelledException extends Error {}
  return {
    pdfjs: { AnnotationMode: { DISABLE: 0, ENABLE: 1, ENABLE_FORMS: 2, ENABLE_STORAGE: 3 }, RenderingCancelledException },
    getPdfPage: vi.fn(),
    loadPdf: vi.fn(),
  };
});

import { getPdfPage, loadPdf } from '../src/core/pdf';
import { finishCompressed, finishOutput } from '../src/features/convert/compress';
import { estimateImageBytes } from '../src/features/convert/exportimg';
import { hasBurnIn, preparePages } from '../src/features/convert/shared';
import { ZipStream } from '../src/features/convert/zipstream';

// ------------------------------------------------------------------ compress

/** A stand-in for the protect-encrypt hook: adds 100 bytes of "encryption" when it protects. */
function protectHook(rule: (o: ExportOptions) => boolean, seen: ExportOptions[] = []) {
  return {
    seen,
    registry: {
      sortedHooks: () => [
        {
          id: 'protect-encrypt',
          postProcess: (b: Uint8Array, o: ExportOptions) => {
            seen.push({ ...o });
            if (!rule(o)) return b;
            const out = new Uint8Array(b.length + 100);
            out.set(b);
            return out;
          },
        },
      ],
    } as unknown as App['registry'],
  };
}

/** Rule of the protect feature: every written file is protected unless opted out (not print/preview). */
const current = (o: ExportOptions) => o.purpose !== 'print' && o.purpose !== 'preview' && o.protect !== false;
/** Older rule: only saves, or callers that ask for protection. */
const legacy = (o: ExportOptions) => o.protect === true || o.purpose === 'save';

const bytes = (n: number) => new Uint8Array(n).fill(7);

describe('convert: Reduce File Size keeps password protection', () => {
  const opts = { purpose: 'export' as const, skipPostProcess: true };

  it('runs the output hooks with protection on, whatever rule the hook uses', async () => {
    for (const rule of [current, legacy]) {
      const app = protectHook(rule);
      const out = await finishOutput(app, bytes(10), opts);
      expect(out.length).toBe(110);
      expect(app.seen[0]).toMatchObject({ purpose: 'export', skipPostProcess: false, protect: true });
    }
  });

  it('compares the protected copy with the protected export, not with unprotected bytes', async () => {
    const app = protectHook(legacy);
    const r = await finishCompressed(app, bytes(1000), bytes(600), opts, null);
    expect(r.bytes.length).toBe(700);
    expect(r.reference).toBe(1100);
  });

  it('falls back to the protected export when compression did not help', async () => {
    const app = protectHook(current);
    const r = await finishCompressed(app, bytes(500), bytes(800), opts, null);
    expect(r.bytes.length).toBe(600);
    expect(r.reference).toBe(r.bytes.length);
  });

  it('compares with the size on disk for an unchanged file', async () => {
    const app = protectHook(current);
    const r = await finishCompressed(app, bytes(1000), bytes(600), opts, 1234);
    expect(r).toMatchObject({ reference: 1234 });
    expect(r.bytes.length).toBe(700);
  });
});

// ------------------------------------------------------------------ page rendering

interface RenderCall {
  intent?: string;
  annotationMode?: number;
}

function fakeProxy(calls: RenderCall[]) {
  return {
    rotate: 0,
    getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
    render: (p: RenderCall) => {
      calls.push(p);
      return { promise: Promise.resolve(), cancel() {} };
    },
  };
}

const applied = { id: 'r1', type: 'redact', state: 'applied', x: 10, y: 10, w: 50, h: 10, rects: [{ x: 10, y: 10, w: 50, h: 10 }] };

function fakeApp(page: Page) {
  const paint = vi.fn();
  const hooks = [
    {
      id: 'protect-redact',
      pageMode: (p: Page) => (p.objs.some((o) => o.type === 'redact' && o.state === 'applied') ? 'raster' : undefined),
      rasterPaint: paint,
    },
  ];
  const app = {
    store: { pages: [page], source: () => ({ id: 's1' }) },
    viewer: { commitEdits() {} },
    registry: { sortedHooks: () => hooks },
    exportPdf: vi.fn(async () => ({ bytes: new Uint8Array([1]) })),
    reportError: vi.fn(),
  } as unknown as App;
  return { app, paint };
}

const page = (objs: any[] = []): Page => ({ id: 'p1', src: 's1', index: 0, rotate: 0, w: 612, h: 792, objs });

describe('convert: rendering pages for print and image export', () => {
  let calls: RenderCall[];
  const ctx = { save() {}, restore() {}, setTransform() {} };

  beforeEach(() => {
    calls = [];
    vi.mocked(getPdfPage).mockResolvedValue(fakeProxy(calls) as any);
    vi.mocked(loadPdf).mockResolvedValue({ numPages: 1, getPage: async () => fakeProxy(calls), loadingTask: { destroy: async () => {} } } as any);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as any);
  });
  afterEach(() => vi.restoreAllMocks());

  it('prints with the print intent (Print / NoView flags) and exports images with the display intent', async () => {
    const { app } = fakeApp(page());
    for (const withEdits of [true, false]) {
      calls.length = 0;
      const pr = await preparePages(app, [0], withEdits, 'print', 'Print');
      await pr!.pages[0].render(1);
      const img = await preparePages(app, [0], withEdits, 'export', 'Images');
      await img!.pages[0].render(1);
      expect(calls.map((c) => c.intent)).toEqual(['print', 'display']);
      // Edited pages show their own annotations; original pages also show filled-in form values.
      expect(calls[0].annotationMode).toBe(withEdits ? 1 : 3);
    }
  });

  it('burns applied redactions into original pages when comments and edits are left out', async () => {
    const pg = page([applied]);
    const { app, paint } = fakeApp(pg);
    expect(hasBurnIn(app)).toBe(true);
    const set = await preparePages(app, [0], false, 'print', 'Print');
    await set!.pages[0].render(2);
    expect(paint).toHaveBeenCalledTimes(1);
    const [p, , scale, o] = paint.mock.calls[0];
    expect(p).toBe(pg);
    expect(scale).toBe(2);
    expect(o).toMatchObject({ purpose: 'print' });
  });

  it('paints nothing extra on pages without applied redactions', async () => {
    const { app, paint } = fakeApp(page([{ ...applied, state: 'marked' }]));
    expect(hasBurnIn(app)).toBe(false);
    const set = await preparePages(app, [0], false, 'export', 'Images');
    await set!.pages[0].render(1);
    expect(paint).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ images zip

describe('convert: Export as Images zip', () => {
  it('streams files into a valid stored zip', async () => {
    const zip = new ZipStream();
    const files: Record<string, Uint8Array> = {};
    for (let i = 1; i <= 3; i++) {
      const data = new Uint8Array(50_000 * i);
      for (let j = 0; j < data.length; j++) data[j] = (j * 31 + i) & 255;
      files[`doc-page-${i}.png`] = data;
      zip.add(`doc-page-${i}.png`, data);
    }
    expect(zip.files).toBe(3);
    const out = await zip.bytes();
    expect(out.length).toBe(zip.size);
    const back = unzipSync(out);
    expect(Object.keys(back)).toEqual(Object.keys(files));
    for (const [name, data] of Object.entries(files)) expect(back[name]).toEqual(data);
  });

  it('estimates large exports so the user can be warned first', () => {
    const letter = { w: 612, h: 792 };
    const huge = estimateImageBytes(Array(200).fill(letter), 600, 'png', 0.85);
    expect(huge).toBeGreaterThan(1024 ** 3);
    const small = estimateImageBytes(Array(5).fill(letter), 150, 'jpeg', 0.85);
    expect(small).toBeLessThan(100 * 1024 ** 2);
  });
});
