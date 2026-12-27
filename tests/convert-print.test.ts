import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../src/core/app';
import { printImages } from '../src/features/convert/print';

const app = { store: { fileName: 'report.pdf' }, ui: { progress: () => ({ close() {} }) }, reportError: vi.fn() } as unknown as App;
const frame = () => document.querySelector<HTMLIFrameElement>('iframe[title="Print"]');

describe('the pages handed to the print window', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    for (const k of ['platform', 'maxTouchPoints']) delete (navigator as any)[k];
  });
  const print = async (touchPoints: number) => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: touchPoints, configurable: true });
    const revoke = vi.fn();
    await printImages(app, [], revoke);
    frame()!.contentWindow!.dispatchEvent(new Event('afterprint'));
    await vi.advanceTimersByTimeAsync(5000);
    return revoke;
  };

  it('go once printing is over', async () => {
    const revoke = await print(0);
    expect(frame()).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('stay on an iPad, where the window is still open then and draws them again when an option changes', async () => {
    const revoke = await print(5);
    expect(frame()).not.toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body); // or a hardware keyboard would type into the frame
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000); // but not for ever
    expect(frame()).toBeNull();
    expect(app.reportError).not.toHaveBeenCalled();
  });
});
