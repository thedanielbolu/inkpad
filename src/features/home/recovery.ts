/**
 * Autosave & recovery.
 *
 * While a document has unsaved changes, every 20 s (and when the window is hidden or closed) a
 * snapshot goes to IndexedDB: the DocState JSON, assets, file name/path and time, plus the bytes of
 * every source it uses (stored once per source, by SHA-256, in a separate object store). A draft
 * belongs to a path (file name on the web) and a hash of the opened or last saved bytes.
 * Opening the same file offers to restore it. Save and explicit discard remove the draft. At most 5 are kept,
 * about 300 MB in total.
 *
 * Pure helpers (key, eviction plan) live in recovery-model.ts.
 */
import type { App } from '../../core/app';
import type { Asset, DocState, FieldValue, Source } from '../../core/types';
import { h } from '../../core/ui';
import { K } from './kit';
import { MAX_BYTES, documentKey, formatSnapshotTime, planEviction, recoveryKey, shouldOffer, trimSavedMap, type SnapshotInfo } from './recovery-model';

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
  sources: { id: string; name: string; hash: string; size: number; fields?: FieldValue[] }[];
  state: string;
  assets: Asset[];
  ownSize: number;
  session: string;
  pendingSecurity?: boolean;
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

async function getSnapshot(key: string, hash: string, name: string, path: string | null): Promise<SnapshotRecord | null> {
  const db = await openDb();
  const tx = db.transaction(SNAPS, 'readwrite');
  const snaps = tx.objectStore(SNAPS);
  const current = await reqP<SnapshotRecord | undefined>(snaps.get(key));
  if (current) return current;
  // Migrate a draft from the content-only schema only for its original file.
  const old = await reqP<SnapshotRecord | undefined>(snaps.get(hash));
  if (!old || old.filePath !== path || (!path && old.fileName !== name)) return null;
  snaps.delete(hash);
  snaps.put({ ...old, key });
  await txDone(tx);
  return { ...old, key };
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
  // Decide and delete in the same transaction, so a different window cannot adopt an orphan in between.
  const tx = db.transaction([SNAPS, BLOBS], 'readwrite');
  const [snaps, blobKeys] = await Promise.all([reqP(tx.objectStore(SNAPS).getAll()), reqP(tx.objectStore(BLOBS).getAllKeys())]);
  const plan = planEviction((snaps as SnapshotRecord[]).map(info), { keep, allBlobs: blobKeys.map(String) });
  if (!plan.deleteKeys.length && !plan.deleteBlobs.length) return;
  plan.deleteKeys.forEach((k) => tx.objectStore(SNAPS).delete(k));
  plan.deleteBlobs.forEach((b) => tx.objectStore(BLOBS).delete(b));
  await txDone(tx);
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
  let blocked = false;
  let pendingSecurity = false;
  let lockRelease: (() => void) | null = null;
  let lockedKey: string | null = null;
  let reviewedKey: string | null = null;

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
    reviewedKey = null;
  };
  const acquireLock = async (key: string, gen: number): Promise<boolean> => {
    if (gen !== docGen) return false;
    if (lockedKey === key || !navigator.locks?.request) return true;
    releaseLock();
    // Request atomically. Querying first lets two windows both believe they own the draft.
    return new Promise(resolve => {
      navigator.locks.request(lockName(key), { ifAvailable: true }, lock => {
        if (!lock || gen !== docGen) return resolve(false);
        lockedKey = key;
        resolve(true);
        return new Promise<void>(release => { lockRelease = release; });
      }).catch(() => resolve(false));
    });
  };

  function protectExistingDraft() {
    blocked = true;
    app.ui.toast('A recovery copy already exists. Save your edits to a separate file, then reopen this PDF to review the copy.', { kind: 'warn', ms: 9000 });
  }

  // A second window can gain the lock after the first one crashes. It never saw the
  // restore prompt, so it must check for a draft before writing or clearing this key.
  async function canStartDraft(key: string, gen: number) {
    if (gen !== docGen) return false;
    if (reviewedKey === key) return true;
    const db = await openDb();
    const found = await reqP(db.transaction(SNAPS).objectStore(SNAPS).getKey(key));
    if (gen !== docGen) return false;
    if (found !== undefined) {
      protectExistingDraft();
      return false;
    }
    reviewedKey = key;
    return true;
  }

  // ---------------------------------------------------------------- writing

  async function writeSnapshot() {
    if (!enabled() || blocked || !store.isOpen || !store.dirty || !changed || writing || restoring || offering || discarded || app.busy) return;
    if (!keyP) {
      const p = primary();
      if (!p) return;
      const { fileName, filePath } = store;
      keyP = hashOf(p).then(hash => documentKey(hash, fileName, filePath));
    }
    writing = true;
    changed = false;
    const gen = docGen;
    try {
      const key = await keyP;
      if (!(await acquireLock(key, gen))) {
        if (gen === docGen) changed = true;
        return;
      }
      if (!(await canStartDraft(key, gen))) return;
      // Hash every source first (cached), then capture the state synchronously so they agree.
      const all = [...store.sources.values()];
      const hashed = new Map<string, string>();
      for (const s of all) hashed.set(s.id, await hashOf(s));
      if (gen !== docGen || !store.isOpen || !store.dirty || discarded || !enabled()) return;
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
        const fields = app.formRecovery?.capture(src);
        sources.push({ id, name: src.name, hash, size: src.bytes.byteLength, fields });
      }
      // The clipboard and undo history can keep assets from deleted objects and other files.
      const assets = [...store.assets.values()].filter(a => state.includes(JSON.stringify(a.id)));
      const ownSize = state.length + JSON.stringify(sources).length + assets.reduce((n, a) => n + (a.url?.length || 0), 0);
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
        pendingSecurity,
      };
      const db = await openDb();
      if (gen !== docGen || !enabled() || !store.dirty || discarded) return;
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
      // Replacing a draft can also orphan sources (e.g. an inserted file was removed).
      await evict(key);
    } catch (err) {
      changed = true;
      console.warn('[inkpad] could not write a recovery copy', err);
    } finally {
      writing = false;
    }
  }

  // ---------------------------------------------------------------- restoring

  async function restore(snap: SnapshotRecord, gen: number): Promise<boolean> {
    const prog = app.ui.progress('Restoring changes');
    restoring = true;
    const staged: Source[] = [];
    try {
      const cur = primary();
      if (!cur) return false;
      const curHash = await hashOf(cur);
      const ids = new Map<string, string>();
      const state = JSON.parse(snap.state) as DocState;
      // Stage every source before touching the open file. A missing insert, a cancelled password
      // prompt or a different document opening during recovery must leave it intact.
      for (const s of snap.sources) {
        if (gen !== docGen || store.dirty) return false;
        if (s.id === snap.primary && s.hash === curHash) {
          ids.set(s.id, cur.id);
          continue;
        }
        prog.set(ids.size / snap.sources.length, s.name);
        const bytes = await getBlob(s.hash);
        if (!bytes) throw new Error(`The recovery copy of “${s.name}” is missing.`);
        const src = await app.loadSource({ name: s.name, bytes });
        if (!src) throw new Error(`“${s.name}” could not be loaded.`);
        staged.push(src);
        ids.set(s.id, src.id);
      }
      const primaryId = ids.get(snap.primary);
      if (!primaryId || !state.pages.length) throw new Error('The recovery copy is incomplete.');
      for (const p of state.pages) {
        const id = ids.get(p.src);
        if (!id) throw new Error('The recovery copy is incomplete.');
        p.src = id;
      }
      if (gen !== docGen || store.dirty || !enabled()) return false;
      for (const src of staged) store.addSource(src);
      staged.length = 0;
      if (primaryId !== cur.id) {
        // After Save As the editing model still refers to the original bytes. Keep the
        // current file for its password protection, signature checks and undo.
        store.recoveryBaseId = cur.id;
        store.primarySourceId = primaryId;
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
      for (const src of snap.sources) {
        if (src.fields?.length) app.formRecovery?.restore(store.source(ids.get(src.id)!), src.fields);
      }
      store.markDirty();
      changed = true;
      app.ui.toast('Your unsaved changes are back.', { kind: 'success' });
      return true;
    } catch (err) {
      app.reportError('Could not restore the changes', err);
      return false;
    } finally {
      for (const src of staged) void src.pdf.loadingTask.destroy().catch(() => {});
      restoring = false;
      prog.close();
    }
  }

  async function checkForSnapshot(gen: number) {
    const src = primary();
    if (!src || !enabled()) return;
    offering = true;
    try {
      const { fileName, filePath } = store;
      const hash = await hashOf(src);
      if (gen !== docGen) return;
      const key = await (keyP = documentKey(hash, fileName, filePath));
      if (!(await acquireLock(key, gen)) || gen !== docGen) return;
      const snap = await getSnapshot(key, hash, fileName, filePath);
      if (gen !== docGen) return;
      if (!snap) {
        reviewedKey = key;
        return;
      }
      if (store.dirty) {
        protectExistingDraft();
        return;
      }
      if (!shouldOffer(snap.savedAt, savedMap()[key])) {
        await deleteSnapshot(key);
        if (gen === docGen) reviewedKey = key;
        return;
      }
      const d = app.ui.dialog({
        title: `Restore unsaved changes from ${formatSnapshotTime(snap.savedAt)}?`,
        body: h('div', null,
          h('p', null, `InkPad kept a copy of changes to “${snap.fileName}” that were not saved. Restore them to continue where you left off, or discard them to keep the file as it is.`),
          snap.pendingSecurity ? h('p', null, 'Recovery keeps the protection of the file on disk. Reapply any unsaved password or permission changes before saving.') : null,
        ),
        actions: [
          { label: 'Discard changes', value: 'discard', danger: true },
          { label: 'Restore', value: 'restore', primary: true },
        ],
        className: 'home-restore',
      });
      const r = await d.result;
      if (gen !== docGen) return;
      offering = false;
      if (r === 'restore') {
        const ok = await restore(snap, gen);
        if (gen === docGen) blocked = !ok;
      } else if (r === 'discard') await deleteSnapshot(key);
      else blocked = true; // Esc or closing the prompt is not permission to overwrite the draft.
      if (gen === docGen && !blocked) reviewedKey = key;
    } catch (err) {
      console.warn('[inkpad] recovery check failed', err);
    } finally {
      if (gen === docGen) offering = false;
    }
  }

  // ---------------------------------------------------------------- events

  store.on('doc', () => {
    const gen = ++docGen;
    keyP = null;
    pendingSecurity = false;
    changed = false;
    discarded = false;
    offering = false;
    blocked = false;
    warnedSize = false;
    releaseLock();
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

  app.on('externalChange', kind => {
    if (kind === 'security') pendingSecurity = true;
    changed = true;
  });
  app.on('settings', ({ key, value }) => {
    if (key !== K.recovery) return;
    ++docGen;
    offering = blocked = false;
    releaseLock();
    changed = !!value && store.dirty;
  });

  // Take only the bytes actually written, never a cancelled export or a parallel save-copy.
  app.on('saved', ({ bytes }) => {
    const gen = ++docGen;
    changed = offering = false;
    pendingSecurity = false;
    const oldKey = reviewedKey;
    reviewedKey = null;
    const { fileName, filePath } = store;
    const newP = recoveryKey(bytes).then(hash => documentKey(hash, fileName, filePath));
    keyP = newP;
    blocked = false;
    const t = Date.now();
    void (async () => {
      if (oldKey) await deleteSnapshot(oldKey);
      const newKey = await newP;
      if (!enabled() || !(await acquireLock(newKey, gen))) return;
      if (!(await canStartDraft(newKey, gen))) return;
      markSavedKey([oldKey, newKey], t);
    })().catch((err) => console.warn('[inkpad] recovery cleanup failed', err));
  });

  // "Don't save" when closing or replacing the document discards the recovery copy too.
  const confirmDiscard = app.confirmDiscard.bind(app);
  app.confirmDiscard = async () => {
    const wasDirty = store.dirty;
    const ok = await confirmDiscard();
    if (ok && wasDirty && store.dirty && reviewedKey) {
      discarded = true;
      await withTimeout(deleteSnapshot(reviewedKey).catch(() => {}), 1500);
    }
    return ok;
  };

  setInterval(() => void writeSnapshot(), INTERVAL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void writeSnapshot();
  });
  window.addEventListener('pagehide', () => void writeSnapshot());
}
