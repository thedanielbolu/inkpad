import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import { createPlatform } from '../src/core/platform';

const PDF = new TextEncoder().encode('%PDF-1.4');
const device = (platform: string, touchPoints: number) => {
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: touchPoints, configurable: true });
};
const parts = [
  { name: 'report (pages 1).pdf', bytes: PDF },
  { name: 'report (pages 2).pdf', bytes: new Uint8Array([1, 2, 3]) },
  { name: 'report (pages 2).pdf', bytes: new Uint8Array([4]) },
];
const save = () => createPlatform().saveFile({ bytes: PDF, name: 'report.pdf' });
const saveParts = (files = parts) => createPlatform().saveFiles(files, 'Save split files', 'report (3 files).zip');
const toasts = () => [...document.querySelectorAll('.ui-toast')].map((t) => t.textContent).join();

describe('saving in a browser', () => {
  let downloads: { name: string; blob: Blob; inPage: boolean }[];
  const { createObjectURL, revokeObjectURL } = URL;

  beforeEach(() => {
    downloads = [];
    const blobs: Blob[] = [];
    URL.createObjectURL = (b) => `blob:${blobs.push(b as Blob) - 1}`;
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, blob: blobs[Number(this.href.slice(5))], inPage: this.ownerDocument === document });
    });
    device('MacIntel', 0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe, .ui-backdrop, .ui-toast').forEach((el) => el.remove());
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    for (const k of ['platform', 'maxTouchPoints']) delete (navigator as any)[k];
  });

  it('downloads a PDF, and says so', async () => {
    expect(await save()).toEqual({ name: 'report.pdf' });
    expect(downloads.map((d) => [d.name, d.blob.type, d.inPage])).toEqual([['report.pdf', 'application/pdf', true]]);
    expect(await new App().saveCopy(PDF, 'report.pdf')).toBe(true);
    expect(toasts()).toContain('Downloaded report.pdf');
  });

  it('downloads several files one by one', async () => {
    expect(await saveParts()).toBe(3);
    expect(downloads.map((d) => d.name)).toEqual(parts.map((p) => p.name));
  });

  describe('on an iPad', () => {
    let share: any;
    const fails = (name: string) => () => Promise.reject(new DOMException('', name));
    const press = (label: string) => [...document.querySelectorAll<HTMLElement>('.ui-dialog button')].find((b) => b.textContent === label)!.click();
    const asked = () => vi.waitFor(() => expect(document.querySelector('.ui-dialog')?.textContent).toContain('ready'));

    beforeEach(() => {
      device('MacIntel', 5);
      Object.assign(navigator, { canShare: () => true, share: (share = vi.fn(async () => {})) });
    });
    afterEach(() => {
      for (const k of ['canShare', 'share']) delete (navigator as any)[k];
    });

    it('uses the share window, which has Save to Files and confirms by itself', async () => {
      expect(await save()).toEqual({ name: 'report.pdf', shared: true });
      expect(share.mock.calls[0][0].files.map((f: File) => [f.name, f.type])).toEqual([['report.pdf', 'application/pdf']]);
      expect(await saveParts(parts.slice(0, 2))).toBe(2);
      expect(share.mock.calls[1][0].files).toHaveLength(2);
      expect(await new App().saveCopy(PDF, 'report.pdf')).toBe(true);
      expect(toasts()).toBe('');
      expect(downloads).toEqual([]);
    });

    it('saves nothing when the window is closed, so the document still counts as changed', async () => {
      share.mockImplementation(fails('AbortError'));
      expect(await save()).toBeNull();
      expect(await saveParts()).toBe(0);
      expect(await new App().saveCopy(PDF, 'report.pdf')).toBe(false);
      expect(downloads).toEqual([]);
    });

    it('catches the tap that closes the window, which would go on to the page', async () => {
      let close = () => {};
      share.mockImplementation(() => new Promise((_, no) => (close = () => no(new DOMException('', 'AbortError')))));
      const saving = save();
      const shield = document.querySelector<HTMLElement>('.ui-shield')!;
      shield.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
      expect(shield.isConnected).toBe(true); // until the tap is over
      shield.click();
      expect(shield.isConnected).toBe(false); // even if Safari never reported back, InkPad must not stay blocked
      close();
      expect(await saving).toBeNull();
      share.mockImplementation(async () => {});
      await save();
      expect(document.querySelector('.ui-shield')).toBeNull();
    });

    it('asks for another tap when preparing a large file outlasted the first one', async () => {
      share.mockImplementationOnce(fails('NotAllowedError'));
      const saving = save();
      await asked();
      press('Save…');
      expect(share).toHaveBeenCalledTimes(2); // during the tap, or Safari would refuse again
      expect(await saving).toEqual({ name: 'report.pdf', shared: true });

      share.mockImplementationOnce(fails('NotAllowedError'));
      const splitting = saveParts();
      await asked();
      press('Cancel');
      expect(await splitting).toBe(0);
      expect(downloads).toEqual([]);
    });

    describe('without a share window, as on a page without https', () => {
      beforeEach(() => delete (navigator as any).canShare);

      it('downloads plain data from a hidden frame', async () => {
        // Safari would open a PDF in place of InkPad, and a page that it began to leave loads no more fonts.
        const platform = createPlatform();
        await platform.saveFile({ bytes: PDF, name: 'one.pdf' });
        await platform.saveFile({ bytes: PDF, name: 'two.pdf' });
        expect(downloads.map((d) => [d.name, d.blob.type, d.inPage])).toEqual([['one.pdf', 'application/octet-stream', false], ['two.pdf', 'application/octet-stream', false]]);
        expect([...document.querySelectorAll('iframe')].map((f) => f.hidden)).toEqual([true]);
      });

      it('puts several files into one zip, because Safari only keeps the last download', async () => {
        await saveParts();
        expect(downloads.map((d) => d.name)).toEqual(['report (3 files).zip']);
        const files = unzipSync(new Uint8Array(await downloads[0].blob.arrayBuffer()));
        expect(Object.keys(files)).toEqual(['report (pages 1).pdf', 'report (pages 2).pdf', 'report (pages 2) (2).pdf']);
        expect([...files['report (pages 1).pdf']]).toEqual([...PDF]);
        expect([...files['report (pages 2) (2).pdf']]).toEqual([4]);
      });

      it('does not count a file as saved, since Safari keeps the answer to itself', async () => {
        expect(await save()).toBeNull();
        expect(await saveParts()).toBe(0);
        expect(toasts()).toContain('can’t see your answer');
      });
    });
  });
});
