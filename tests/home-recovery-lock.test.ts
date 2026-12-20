import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import type { Source } from '../src/core/types';
import { installRecovery } from '../src/features/home/recovery';

vi.mock('../src/core/pdf', () => ({}));

// Match IndexedDB's asynchronous success callback without a browser database.
function request<T>(result: T) {
  const req = { result, onsuccess: () => {} };
  queueMicrotask(() => req.onsuccess());
  return req;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('preserves an unseen draft when a second window gains the recovery lock', async () => {
  vi.useFakeTimers();
  const app = new App();
  const toast = vi.spyOn(app.ui, 'toast').mockReturnValue(() => {});
  const put = vi.fn();
  const remove = vi.fn();
  const drafts = { getKey: (key: string) => request(key), put, delete: remove };
  const db = { transaction: () => ({ objectStore: () => drafts }) };
  vi.stubGlobal('indexedDB', { open: () => request(db) });
  vi.stubGlobal('crypto', {}); // synchronous fallback for the file key
  let available = false;
  const lock = vi.fn(async (_name, _opts, callback) => callback(available ? {} : null));
  vi.stubGlobal('navigator', { locks: { request: lock } });

  app.confirmDiscard = async () => true;
  installRecovery(app);
  const s = app.store;
  s.fileName = 'report.pdf';
  s.addSource({ id: 'src', name: s.fileName, bytes: new Uint8Array([1]) } as Source);
  s.state.pages = [{ id: 'p', src: 'src', index: 0, rotate: 0, w: 600, h: 800, objs: [] }];
  s.emit('doc');
  await vi.advanceTimersByTimeAsync(0);
  expect(lock).toHaveBeenCalledOnce();

  // The first window closed without saving. Its draft is still in IndexedDB.
  available = true;
  s.rotatePages(['p'], 180);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(lock).toHaveBeenCalledTimes(2);
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('recovery copy'), expect.objectContaining({ kind: 'warn' }));
  expect(put).not.toHaveBeenCalled();
  expect(await app.confirmDiscard()).toBe(true);
  expect(remove).not.toHaveBeenCalled();
});
