/**
 * Pure parts of autosave & recovery: snapshot keys and the eviction plan.
 * Unit tested in tests/home-recovery.test.ts. The IndexedDB side lives in recovery.ts.
 */

/** Keep at most this many snapshots... */
export const MAX_SNAPSHOTS = 5;
/** ...and about this many bytes in total (source bytes counted once). */
export const MAX_BYTES = 300 * 1024 * 1024;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** FNV-1a fallback when Web Crypto is unavailable (insecure context). Prefixed so it never collides with SHA-256 keys. */
function fnvKey(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes[bytes.length - 1 - i], 0x811c9dc5) >>> 0;
  }
  return `fnv-${bytes.length.toString(16)}-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Snapshot key / blob id for some bytes: lowercase hex SHA-256. */
export async function recoveryKey(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      // Copy into a plain ArrayBuffer view (digest rejects SharedArrayBuffer-backed views).
      const view = bytes.buffer instanceof ArrayBuffer ? bytes : new Uint8Array(bytes);
      return hex(await subtle.digest('SHA-256', view as Uint8Array<ArrayBuffer>));
    } catch {
      /* fall through */
    }
  }
  return fnvKey(bytes);
}

/** Identical PDFs can be separate documents. The desktop path is authoritative, with a name fallback on the web. */
export async function documentKey(hash: string, name: string, path: string | null): Promise<string> {
  const identity = path ? `path:${path}` : `name:${name}`;
  return `${hash}:${await recoveryKey(new TextEncoder().encode(identity))}`;
}

/** What eviction needs to know about a stored snapshot. */
export interface SnapshotInfo {
  key: string;
  /** Epoch ms of the snapshot. */
  savedAt: number;
  /** Bytes of the snapshot record itself (state JSON + assets). */
  ownSize: number;
  /** Source blobs it references, by hash, with their sizes. */
  blobs: { hash: string; size: number }[];
}

export interface EvictionPlan {
  /** Snapshot keys to delete. */
  deleteKeys: string[];
  /** Blob hashes no kept snapshot references any more. */
  deleteBlobs: string[];
  /** Bytes kept after the plan runs (blobs counted once). */
  keptBytes: number;
}

/**
 * Decide which snapshots to drop: newest first (the `keep` key always survives), at most `maxCount`,
 * and stop adding once the running total would pass `maxBytes`. Blobs shared by several snapshots
 * count once. `allBlobs` lists every stored blob so orphans are cleaned up too.
 */
export function planEviction(
  snaps: SnapshotInfo[],
  o: { maxCount?: number; maxBytes?: number; keep?: string | null; allBlobs?: string[] } = {},
): EvictionPlan {
  const maxCount = o.maxCount ?? MAX_SNAPSHOTS;
  const maxBytes = o.maxBytes ?? MAX_BYTES;
  const sorted = [...snaps].sort((a, b) => (a.key === o.keep ? -1 : b.key === o.keep ? 1 : b.savedAt - a.savedAt));
  const counted = new Set<string>();
  const kept: SnapshotInfo[] = [];
  const deleteKeys: string[] = [];
  let total = 0;
  for (const s of sorted) {
    const extra = s.ownSize + s.blobs.filter((b) => !counted.has(b.hash)).reduce((n, b) => n + b.size, 0);
    const forced = s.key === o.keep;
    if (!forced && (kept.length >= maxCount || total + extra > maxBytes)) {
      deleteKeys.push(s.key);
      continue;
    }
    kept.push(s);
    total += extra;
    s.blobs.forEach((b) => counted.add(b.hash));
  }
  const all = new Set([...(o.allBlobs || []), ...snaps.flatMap((s) => s.blobs.map((b) => b.hash))]);
  const deleteBlobs = [...all].filter((h) => !counted.has(h));
  return { deleteKeys, deleteBlobs, keptBytes: total };
}

/** True when a snapshot should be offered: it exists and is newer than the last save of that file. */
export function shouldOffer(snapSavedAt: number | undefined, lastSavedAt: number | undefined): boolean {
  if (!snapSavedAt) return false;
  return snapSavedAt > (lastSavedAt ?? 0);
}

/** Keep a small "last saved" map bounded (newest entries win). */
export function trimSavedMap(map: Record<string, number>, max = 30): Record<string, number> {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, max);
  return Object.fromEntries(entries);
}

/** "3:42 PM" today, otherwise "12 Dec, 3:42 PM" (locale formatting). */
export function formatSnapshotTime(t: number, now = Date.now()): string {
  const d = new Date(t);
  const n = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === n.toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' })}, ${time}`;
}
