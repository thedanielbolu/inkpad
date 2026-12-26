import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import { createPlatform } from '../src/core/platform';

const PDF = new TextEncoder().encode('%PDF-1.4');
const device = (platform: string, touchPoints: number) => {
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: touchPoints, configurable: true });
};
const iPad = () => device('MacIntel', 5);

describe('saving in a browser', () => {
  let saved: { name: string; blob: Blob; inPage: boolean }[];
  const { createObjectURL, revokeObjectURL } = URL;

  beforeEach(() => {
    saved = [];
    const blobs: Blob[] = [];
    URL.createObjectURL = (b) => `blob:${blobs.push(b as Blob) - 1}`;
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, blob: blobs[Number(this.href.slice(5))], inPage: this.ownerDocument === document });
    });
    device('MacIntel', 0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    for (const k of ['platform', 'maxTouchPoints']) delete (navigator as any)[k];
  });

  it('gives a PDF its own type', async () => {
    expect(await createPlatform().saveFile({ bytes: PDF, name: 'report.pdf' })).toEqual({ name: 'report.pdf' });
    expect(saved.map((s) => [s.name, s.blob.type, s.inPage])).toEqual([['report.pdf', 'application/pdf', true]]);
  });

  it('hides the type from Safari on an iPad, which would open the PDF in place of InkPad', async () => {
    iPad();
    await createPlatform().saveFile({ bytes: PDF, name: 'report.pdf' });
    expect(saved.map((s) => [s.name, s.blob.type])).toEqual([['report.pdf', 'application/octet-stream']]);
  });

  it('starts from a hidden frame on an iPad, because a page that Safari began to leave loads no more fonts', async () => {
    iPad();
    const platform = createPlatform();
    await platform.saveFile({ bytes: PDF, name: 'one.pdf' });
    await platform.saveFile({ bytes: PDF, name: 'two.pdf' });
    expect(saved.map((s) => s.inPage)).toEqual([false, false]);
    const frames = [...document.querySelectorAll('iframe')];
    expect(frames.map((f) => f.hidden)).toEqual([true]);
  });

  it('does not claim that a file is downloaded while Safari on an iPad still asks about it', async () => {
    const toasts = () => [...document.querySelectorAll('.ui-toast')].map((t) => t.textContent);
    expect(await new App().saveCopy(PDF, 'report.pdf')).toBe(true);
    expect(toasts().join()).toContain('Downloaded report.pdf');
    document.body.replaceChildren();
    iPad();
    expect(await new App().saveCopy(PDF, 'report.pdf')).toBe(true);
    expect(toasts()).toEqual([]);
  });

  const parts = [
    { name: 'report (pages 1).pdf', bytes: PDF },
    { name: 'report (pages 2).pdf', bytes: new Uint8Array([1, 2, 3]) },
    { name: 'report (pages 2).pdf', bytes: new Uint8Array([4]) },
  ];

  it('sends several files to an iPad as one zip, because Safari there only keeps the last download', async () => {
    iPad();
    expect(await createPlatform().saveFiles(parts, 'Save split files', 'report (3 files).zip')).toBe(3);
    expect(saved.map((s) => s.name)).toEqual(['report (3 files).zip']);
    const files = unzipSync(new Uint8Array(await saved[0].blob.arrayBuffer()));
    expect(Object.keys(files)).toEqual(['report (pages 1).pdf', 'report (pages 2).pdf', 'report (pages 2) (2).pdf']);
    expect([...files['report (pages 1).pdf']]).toEqual([...PDF]);
    expect([...files['report (pages 2) (2).pdf']]).toEqual([4]);
  });

  describe('opened from the Home Screen of an iPad', () => {
    let share: any;
    const cancelled = () => Promise.reject(new DOMException('', 'AbortError'));
    const tooLate = () => Promise.reject(new DOMException('', 'NotAllowedError'));
    beforeEach(() => {
      iPad();
      Object.assign(navigator, { standalone: true, canShare: () => true, share: (share = vi.fn(async () => {})) });
    });
    afterEach(() => {
      for (const k of ['standalone', 'canShare', 'share']) delete (navigator as any)[k];
    });
    const shared = () => share.mock.calls[0][0].files.map((f: File) => [f.name, f.type]);

    it('uses the share window, since a download would fill the screen', async () => {
      expect(await createPlatform().saveFile({ bytes: PDF, name: 'report.pdf' })).toEqual({ name: 'report.pdf' });
      expect(shared()).toEqual([['report.pdf', 'application/pdf']]);
      expect(await createPlatform().saveFiles(parts.slice(0, 2), 'Save split files', 'report (2 files).zip')).toBe(2);
      expect(share.mock.calls[1][0].files).toHaveLength(2);
      expect(saved).toEqual([]);
    });

    it('knows when nothing was saved', async () => {
      share.mockImplementation(cancelled);
      expect(await createPlatform().saveFile({ bytes: PDF, name: 'report.pdf' })).toBeNull();
      expect(await createPlatform().saveFiles(parts, 'Save split files', 'report (3 files).zip')).toBe(0);
      expect(saved).toEqual([]);
    });

    it('downloads after all when the tap was too long ago for the share window', async () => {
      share.mockImplementation(tooLate);
      expect(await createPlatform().saveFile({ bytes: PDF, name: 'report.pdf' })).toEqual({ name: 'report.pdf' });
      expect(await createPlatform().saveFiles(parts, 'Save split files', 'report (3 files).zip')).toBe(3);
      expect(saved.map((s) => s.name)).toEqual(['report.pdf', 'report (3 files).zip']);
    });
  });

  it('downloads them one by one elsewhere, and a single file is never zipped', async () => {
    expect(await createPlatform().saveFiles(parts, 'Save split files', 'report (3 files).zip')).toBe(3);
    expect(saved.map((s) => s.name)).toEqual(parts.map((p) => p.name));
    saved = [];
    iPad();
    expect(await createPlatform().saveFiles(parts.slice(0, 1), 'Save split files', 'report (1 files).zip')).toBe(1);
    expect(saved.map((s) => s.name)).toEqual(['report (pages 1).pdf']);
  });
});
