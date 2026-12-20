import { describe, expect, it, vi } from 'vitest';
import type { App } from '../src/core/app';
import { getPdfTextItems, renderPageCanvas } from '../src/core/pdf';
import { createEngine } from '../src/features/ocr/engine';
import { isRunning, runOcr } from '../src/features/ocr/run';

vi.mock('../src/core/pdf', () => ({
  pdfjs: { AnnotationMode: { DISABLE: 0 } }, getPdfTextItems: vi.fn(), renderPageCanvas: vi.fn(),
}));
vi.mock('../src/features/ocr/engine', () => ({
  OcrCancelled: class extends Error {}, OcrLoadError: class extends Error {}, createEngine: vi.fn(), MB_PER_LANGUAGE: 1,
}));

const options = { pageIds: ['page'], langs: ['eng'], skipText: true };
function fixture() {
  const page = { id: 'page', src: 's', index: 0, w: 612, h: 792, rotate: 0 };
  const progress = { cancelled: false, set: vi.fn(), close: vi.fn() };
  const store = { primarySourceId: 's', page: () => page, source: vi.fn(), transact: vi.fn() };
  const ui = { progress: () => progress, toast: vi.fn() };
  const settings = { get: () => [], set: vi.fn() };
  const app = { store, ui, settings } as unknown as App;
  return { progress, app, ui, store };
}

describe('recognition lifecycle', () => {
  it('explains a skipped page and closes progress without starting a worker', async () => {
    const { app, progress, ui } = fixture();
    vi.mocked(getPdfTextItems).mockResolvedValueOnce([{ str: 'Already has enough selectable text' } as any]);
    await runOcr(app, options);
    expect(ui.toast).toHaveBeenCalledWith(expect.stringContaining('already has'), expect.anything());
    expect(createEngine).not.toHaveBeenCalled();
    expect(progress.close).toHaveBeenCalledOnce();
  });

  it('drops a result racing Cancel and releases the bitmap and worker', async () => {
    const { app, progress, store, ui } = fixture();
    const canvas = document.createElement('canvas');
    const terminate = vi.fn();
    vi.mocked(renderPageCanvas).mockResolvedValueOnce(canvas);
    vi.mocked(createEngine).mockResolvedValueOnce({ recognize: async () => {
      progress.cancelled = true;
      return [];
    }, terminate });
    await runOcr(app, { ...options, skipText: false });
    expect(terminate).toHaveBeenCalledOnce();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(store.transact).not.toHaveBeenCalled();
    expect(ui.toast).toHaveBeenCalledWith(expect.stringContaining('cancelled'), expect.anything());
    expect(isRunning()).toBe(false);
  });
});
