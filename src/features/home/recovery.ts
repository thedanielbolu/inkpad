/**
 * Autosave & recovery.
 *
 * While a document has unsaved changes, every 20 s (and when the window is hidden or closed) a
 * snapshot goes to IndexedDB: the DocState JSON, assets, file name/path and time, plus the bytes of
 * every source it uses (stored once per source, by SHA-256, in a separate object store). Snapshots
 * are keyed by the SHA-256 of the file as it is on disk: the bytes that were opened, or after a save,
 * the bytes that were written. Opening a file whose key has a snapshot newer than its last save
 * offers to restore it. Snapshots are deleted on save, close and "Don't save"; at most 5 are kept,
 * about 300 MB in total.
 *
 * Pure helpers (key, eviction plan) live in recovery-model.ts.
 */
import type { App } from '../../core/app';
import type { Asset, DocState, Source } from '../../core/types';
import { h } from '../../core/ui';
import { K } from './kit';
import { MAX_BYTES, formatSnapshotTime, planEviction, recoveryKey, shouldOffer, trimSavedMap, type SnapshotInfo } from './recovery-model';

const DB_NAME = 'inkpad-recovery';
const SNAPS = 'snapshots';
const BLOBS = 'blobs';
const INTERVAL_MS = 20_000;
const SAVED_KEY = 'home.recoverySaved';

interface SnapshotRecord {
  key: string;
  savedAt: number;
  fileName: string;
  filePath: string | null;
  /** Snapshot-local id of the primary source. */
  primary: string;
  sources: { id: string; name: string; hash: string; size: number }[];
  state: string;
  assets: Asset[];
  ownSize: number;
  session: string;
}

interface BlobRecord {
  hash: string;
  bytes: Uint8Array;
  size: number;
}

// ------------------------------------------------------------------ IndexedDB

let dbp: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is not available'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPS)) db.createObjectStore(SNAPS, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS, { keyPath: 'hash' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbp = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Recovery storage is busy'));
  });
  dbp = p;
  p.catch(() => {
    if (dbp === p) dbp = null;
  });
  return p;
}

const reqP = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const txDone = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });

async function getSnapshot(key: string): Promise<SnapshotRecord | null> {
  const db = await openDb();
  return ((await reqP(db.transaction(SNAPS).objectStore(SNAPS).get(key))) as SnapshotRecord | undefined) || null;
}

async function getBlob(hash: string): Promise<Uint8Array | null> {
  const db = await openDb();
  const r = (await reqP(db.transaction(BLOBS).objectStore(BLOBS).get(hash))) as BlobRecord | undefined;
  if (!r) return null;
  const b: any = r.bytes;
  return b instanceof Uint8Array ? b : new Uint8Array(b);
}

const info = (s: SnapshotRecord): SnapshotInfo => ({ key: s.key, savedAt: s.savedAt, ownSize: s.ownSize || 0, blobs: (s.sources || []).map((x) => ({ hash: x.hash, size: x.size })) });

/** Drop old snapshots (keep `keep`) and blobs nothing references. */
async function evict(keep: string | null) {
  const db = await openDb();
  const tx = db.transaction([SNAPS, BLOBS]);
  const [snaps, blobKeys] = await Promise.all([reqP(tx.objectStore(SNAPS).getAll()), reqP(tx.objectStore(BLOBS).getAllKeys())]);
  const plan = planEviction((snaps as SnapshotRecord[]).map(info), { keep, allBlobs: blobKeys.map(String) });
  if (!plan.deleteKeys.length && !plan.deleteBlobs.length) return;
  const w = db.transaction([SNAPS, BLOBS], 'readwrite');
  plan.deleteKeys.forEach((k) => w.objectStore(SNAPS).delete(k));
  plan.deleteBlobs.forEach((b) => w.objectStore(BLOBS).delete(b));
  await txDone(w);
}

async function deleteSnapshot(key: string) {
  const db = await openDb();
  const tx = db.transaction(SNAPS, 'readwrite');
  tx.objectStore(SNAPS).delete(key);
  await txDone(tx);
  await evict(null);
}

/** Delete every recovery snapshot (when the user turns recovery off). */
export async function clearAllSnapshots() {
  try {
    const db = await openDb();
    const tx = db.transaction([SNAPS, BLOBS], 'readwrite');
    tx.objectStore(SNAPS).clear();
    tx.objectStore(BLOBS).clear();
    await txDone(tx);
  } catch (err) {
    console.warn('[inkpad] could not clear recovery copies', err);
  }
}

const withTimeout = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);

// ------------------------------------------------------------------ lifecycle

export function installRecovery(app: App) {
  const store = app.store;
  const session = Math.random().toString(36).slice(2);
  const hashes = new WeakMap<Source, Promise<string>>();
  const hashOf = (src: Source) => {
    let p = hashes.get(src);
    if (!p) hashes.set(src, (p = recoveryKey(src.bytes)));
    return p;
  };

  /** Key of the file on disk for the open document. */
  let keyP: Promise<string> | null = null;
  let docGen = 0;
  let changed = false;
  let writing = false;
  let restoring = false;
  let offering = false;
  let discarded = false;
  let warnedSize = false;
  let lastSaveBytes: Uint8Array | null = null;
  let lockRelease: (() => void) | null = null;
  let lockedKey: string | null = null;
  let evictedFor: string | null = null;

  const enabled = () => app.settings.get<boolean>(K.recovery, true) !== false;
  const savedMap = () => {
    const m = app.settings.get<Record<string, number>>(SAVED_KEY, {});
    return m && typeof m === 'object' ? m : {};
  };
  const markSavedKey = (keys: (string | null | undefined)[], t: number) => {
    const m = { ...savedMap() };
    keys.forEach((k) => k && (m[k] = t));
    app.settings.set(SAVED_KEY, trimSavedMap(m));
  };
  const primary = () => (store.primarySourceId ? store.sources.get(store.primarySourceId) || null : null);

  // A Web Lock per open file tells other windows (desktop) that this one is editing it.
  const lockName = (key: string) => `inkpad-recovery:${key}`;
  const releaseLock = () => {
    lockRelease?.();
    lockRelease = null;
    lockedKey = null;
  };
  const acquireLock = (key: string) => {
    if (lockedKey === key) return;
    releaseLock();
    const locks = (navigator as any).locks;
    if (!locks?.request) return;
    lockedKey = key;
    locks.request(lockName(key), { ifAvailable: true }, (lock: unknown) => (lock ? new Promise<void>((r) => (lockRelease = r)) : undefined)).catch(() => {});
  };
  const heldElsewhere = async (key: string) => {
    const locks = (navigator as any).locks;
    if (!locks?.query || lockedKey === key) return false;
    try {
      const q = await locks.query();
      return (q.held || []).some((l: { name?: string }) => l.name === lockName(key));
    } catch {
      return false;
    }
  };

  // ---------------------------------------------------------------- writing

  async function writeSnapshot() {
    if (!enabled() || !store.isOpen || !store.dirty || !changed || writing || restoring || offering || discarded || app.busy) return;
    if (!keyP) {
      const p = primary();
      if (!p) return;
      keyP = hashOf(p); // recovery was turned on while this document was open
    }
    writing = true;
    changed = false;
    const gen = docGen;
    try {
      const key = await keyP;
      // Hash every source first (cached), then capture the state synchronously so they agree.
      const all = [...store.sources.values()];
      const hashed = new Map<string, string>();
      for (const s of all) hashed.set(s.id, await hashOf(s));
      if (gen !== docGen || !store.isOpen) return;
      const state = store.checkpoint();
      const used = new Set(store.pages.map((p) => p.src)); // same tick as the checkpoint
      if (store.primarySourceId) used.add(store.primarySourceId);
      const sources: SnapshotRecord['sources'] = [];
      for (const id of used) {
        const src = store.sources.get(id);
        const hash = hashed.get(id);
        if (!src || !hash) {
          changed = true; // a source arrived while hashing; try again next time
          return;
        }
        sources.push({ id, name: src.name, hash, size: src.bytes.byteLength });
      }
      const assets = [...store.assets.values()];
      const ownSize = state.length + assets.reduce((n, a) => n + (a.url?.length || 0), 0);
      const total = ownSize + sources.reduce((n, s) => n + s.size, 0);
      if (total > MAX_BYTES) {
        if (!warnedSize) console.warn('[inkpad] document too large for a recovery copy');
        warnedSize = true;
        return;
      }
      const rec: SnapshotRecord = {
        key,
        savedAt: Date.now(),
        fileName: store.fileName || 'Untitled',
        filePath: store.filePath,
        primary: store.primarySourceId!,
        sources,
        state,
        assets,
        ownSize,
        session,
      };
      const db = await openDb();
      const tx = db.transaction([SNAPS, BLOBS], 'readwrite');
      const blobs = tx.objectStore(BLOBS);
      for (const s of sources) {
        const src = store.sources.get(s.id)!;
        const r = blobs.getKey(s.hash);
        r.onsuccess = () => {
          if (r.result !== undefined) return;
          const b = src.bytes;
          // Structured clone copies the whole underlying buffer, so store an exact-size copy of views.
          const bytes = b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : b.slice();
          blobs.put({ hash: s.hash, bytes, size: s.size } satisfies BlobRecord);
        };
      }
      tx.objectStore(SNAPS).put(rec);
      await txDone(tx);
      // The set of snapshots only changes when a key is written for the first time.
      if (evictedFor !== key) {
        evictedFor = key;
        await evict(key);
      }
    } catch (err) {
      changed = true;
      console.warn('[inkpad] could not write a recovery copy', err);
    } finally {
      writing = false;
    }
  }

  // ---------------------------------------------------------------- restoring

  async function restore(snap: SnapshotRecord): Promise<boolean> {
    const prog = app.ui.progress('Restoring changes');
    restoring = true;
    try {
      const pMeta = snap.sources.find((s) => s.id === snap.primary);
      if (!pMeta) throw new Error('The recovery copy is incomplete.');
      const cur = primary();
      const curHash = cur ? await hashOf(cur) : '';
      if (pMeta.hash !== curHash) {
        // Saved in place since the copy was made: rebuild from the bytes the edits apply to.
        prog.set(null, pMeta.name);
        const bytes = await getBlob(pMeta.hash);
        if (!bytes) throw new Error('The recovery copy is incomplete.');
        const ok = await app.openDocument({ name: store.fileName || snap.fileName, bytes, path: store.filePath || undefined, handle: store.fileHandle || undefined });
        if (!ok) return false;
      }
      const ids = new Map<string, string>([[pMeta.id, store.primarySourceId!]]);
      const others = snap.sources.filter((s) => s.id !== snap.primary);
      for (let i = 0; i < others.length; i++) {
        const s = others[i];
        prog.set((i + 1) / (others.length + 1), s.name);
        const bytes = await getBlob(s.hash);
        if (!bytes) throw new Error(`The recovery copy of “${s.name}” is missing.`);
        const src = await app.loadSource({ name: s.name, bytes });
        if (!src) throw new Error(`“${s.name}” could not be loaded.`);
        store.addSource(src);
        ids.set(s.id, src.id);
      }
      const state = JSON.parse(snap.state) as DocState;
      for (const p of state.pages) {
        const id = ids.get(p.src);
        if (!id) throw new Error('The recovery copy is incomplete.');
        p.src = id;
      }
      for (const a of snap.assets || []) if (!store.asset(a.id)) store.addAsset(a);
      store.transact(
        'Restore unsaved changes',
        (s) => {
          s.pages = state.pages;
          s.meta = state.meta || {};
          s.extras = state.extras || {};
        },
        { structure: true, pages: 'all', meta: true },
      );
      store.markDirty();
      keyP = Promise.resolve(snap.key);
      acquireLock(snap.key);
      changed = true;
      app.ui.toast('Your unsaved changes are back.', { kind: 'success' });
      return true;
    } catch (err) {
      app.reportError('Could not restore the changes', err);
      return false;
    } finally {
      restoring = false;
      prog.close();
    }
  }

  async function checkForSnapshot(gen: number) {
    const src = primary();
    if (!src || !enabled()) return;
    offering = true;
    try {
      const key = await (keyP = hashOf(src));
      if (gen !== docGen) return;
      const elsewhere = await heldElsewhere(key);
      acquireLock(key);
      if (elsewhere) return; // another window is editing this file right now
      const snap = await getSnapshot(key);
      if (!snap || gen !== docGen) return;
      if (!shouldOffer(snap.savedAt, savedMap()[key])) {
        void deleteSnapshot(key).catch(() => {});
        return;
      }
      const d = app.ui.dialog({
        title: `Restore unsaved changes from ${formatSnapshotTime(snap.savedAt)}?`,
        body: h('p', null, `InkPad kept a copy of changes to “${snap.fileName}” that were not saved. Restore them to continue where you left off, or discard them to keep the file as it is.`),
        actions: [
          { label: 'Discard changes', value: 'discard', danger: true },
          { label: 'Restore', value: 'restore', primary: true },
        ],
        className: 'home-restore',
      });
      const r = await d.result;
      if (gen !== docGen) return;
      offering = false;
      if (r === 'restore') await restore(snap);
      else if (r === 'discard') await deleteSnapshot(key);
    } catch (err) {
      console.warn('[inkpad] recovery check failed', err);
    } finally {
      if (gen === docGen) offering = false;
    }
  }

  // ---------------------------------------------------------------- events

  store.on('doc', () => {
    if (restoring) return;
    const gen = ++docGen;
    const oldKey = keyP;
    keyP = null;
    changed = false;
    discarded = false;
    offering = false;
    lastSaveBytes = null;
    releaseLock();
    if (oldKey) void oldKey.then((k) => deleteSnapshot(k)).catch(() => {});
    if (store.isOpen) void checkForSnapshot(gen);
  });
  store.on('change', (c) => {
    if (c.live) return;
    changed = true;
    discarded = false;
  });
  store.on('dirty', (d) => {
    if (d) changed = true;
  });

  // Remember the exact bytes written by Save, so the key follows the file on disk.
  app.registerExportHook({
    id: 'home-recovery',
    order: 1_000_000,
    postProcess(bytes, opts) {
      if (opts.purpose === 'save') lastSaveBytes = bytes;
      return bytes;
    },
  });

  app.on('saved', () => {
    const bytes = lastSaveBytes;
    lastSaveBytes = null;
    changed = false;
    const oldP = keyP;
    const newP = bytes ? recoveryKey(bytes) : oldP;
    keyP = newP;
    const t = Date.now();
    void (async () => {
      const oldKey = oldP ? await oldP : null;
      const newKey = newP ? await newP : null;
      markSavedKey([oldKey, newKey], t);
      if (newKey) acquireLock(newKey);
      if (oldKey) await deleteSnapshot(oldKey);
      if (newKey && newKey !== oldKey) await deleteSnapshot(newKey);
    })().catch((err) => console.warn('[inkpad] recovery cleanup failed', err));
  });

  // "Don't save" when closing or replacing the document discards the recovery copy too.
  const confirmDiscard = app.confirmDiscard.bind(app);
  app.confirmDiscard = async () => {
    const wasDirty = store.dirty;
    const ok = await confirmDiscard();
    if (ok && wasDirty && store.dirty) {
      discarded = true;
      const p = keyP;
      if (p) await withTimeout(p.then((k) => deleteSnapshot(k)).catch(() => {}), 1500);
    }
    return ok;
  };

  setInterval(() => void writeSnapshot(), INTERVAL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void writeSnapshot();
  });
  window.addEventListener('pagehide', () => void writeSnapshot());
}
