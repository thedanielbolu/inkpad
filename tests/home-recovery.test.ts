import { describe, expect, it } from 'vitest';
import { MAX_BYTES, MAX_SNAPSHOTS, documentKey, formatSnapshotTime, planEviction, recoveryKey, shouldOffer, trimSavedMap, type SnapshotInfo } from '../src/features/home/recovery-model';

const MB = 1024 * 1024;
const snap = (key: string, savedAt: number, blobs: [string, number][], ownSize = 1000): SnapshotInfo => ({ key, savedAt, ownSize, blobs: blobs.map(([hash, size]) => ({ hash, size })) });

describe('home: recovery keys', () => {
  it('separates identical copies by path on desktop and name on the web', async () => {
    const key = await documentKey('abc', 'a.pdf', 'first/a.pdf');
    expect(key).toBe(await documentKey('abc', 'renamed.pdf', 'first/a.pdf'));
    expect(key).not.toBe(await documentKey('abc', 'a.pdf', 'second/a.pdf'));
    expect(key).not.toBe(await documentKey('def', 'a.pdf', 'first/a.pdf'));
    expect(await documentKey('abc', 'a.pdf', null)).not.toBe(await documentKey('abc', 'b.pdf', null));
  });

  it('is the hex SHA-256 of the bytes', async () => {
    const abc = new TextEncoder().encode('abc');
    expect(await recoveryKey(abc)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('is stable, content-based, and works on views into larger buffers', async () => {
    const a = new Uint8Array([1, 2, 3, 4, 5]);
    const big = new Uint8Array([9, 9, 1, 2, 3, 4, 5, 9]);
    const view = big.subarray(2, 7);
    expect(await recoveryKey(a)).toBe(await recoveryKey(view));
    expect(await recoveryKey(a)).not.toBe(await recoveryKey(new Uint8Array([1, 2, 3, 4, 6])));
    expect(await recoveryKey(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('home: snapshot eviction', () => {
  it('keeps everything under the limits', () => {
    const plan = planEviction([snap('a', 1, [['x', 10 * MB]]), snap('b', 2, [['y', 10 * MB]])], { allBlobs: ['x', 'y'] });
    expect(plan.deleteKeys).toEqual([]);
    expect(plan.deleteBlobs).toEqual([]);
  });

  it('keeps at most five snapshots, newest first', () => {
    const snaps = Array.from({ length: 8 }, (_, i) => snap(`k${i}`, 100 + i, [[`b${i}`, MB]]));
    const plan = planEviction(snaps);
    expect(MAX_SNAPSHOTS).toBe(5);
    expect(plan.deleteKeys.sort()).toEqual(['k0', 'k1', 'k2']);
    expect(plan.deleteBlobs.sort()).toEqual(['b0', 'b1', 'b2']);
  });

  it('always keeps the current document, even when it is the oldest', () => {
    const snaps = Array.from({ length: 7 }, (_, i) => snap(`k${i}`, 100 + i, [[`b${i}`, MB]]));
    const plan = planEviction(snaps, { keep: 'k0' });
    expect(plan.deleteKeys).not.toContain('k0');
    expect(plan.deleteKeys.sort()).toEqual(['k1', 'k2']);
  });

  it('stays within about 300 MB, counting shared source bytes once', () => {
    expect(MAX_BYTES).toBe(300 * MB);
    const snaps = [
      snap('new', 5, [['s1', 120 * MB]]),
      snap('mid', 4, [['s1', 120 * MB], ['s2', 100 * MB]]), // shares s1: adds only 100 MB
      snap('old', 3, [['s3', 90 * MB]]), // would reach 310 MB
      snap('tiny', 2, [['s4', 1 * MB]]),
    ];
    const plan = planEviction(snaps);
    expect(plan.deleteKeys).toEqual(['old']);
    expect(plan.deleteBlobs).toEqual(['s3']);
    expect(plan.keptBytes).toBeLessThanOrEqual(MAX_BYTES);
  });

  it('removes orphan blobs and never removes a blob a kept snapshot uses', () => {
    const plan = planEviction([snap('a', 2, [['x', MB], ['shared', MB]]), snap('b', 1, [['shared', MB]])], { maxCount: 1, allBlobs: ['x', 'shared', 'orphan'] });
    expect(plan.deleteKeys).toEqual(['b']);
    expect(plan.deleteBlobs).toEqual(['orphan']);
  });

  it('handles an empty store', () => {
    expect(planEviction([], { allBlobs: ['z'] })).toEqual({ deleteKeys: [], deleteBlobs: ['z'], keptBytes: 0 });
  });
});

describe('home: recovery offers', () => {
  it('offers only snapshots newer than the last save', () => {
    expect(shouldOffer(undefined, undefined)).toBe(false);
    expect(shouldOffer(1000, undefined)).toBe(true);
    expect(shouldOffer(1000, 2000)).toBe(false);
    expect(shouldOffer(3000, 2000)).toBe(true);
  });

  it('bounds the last-saved map, keeping the newest', () => {
    const m: Record<string, number> = {};
    for (let i = 0; i < 40; i++) m[`k${i}`] = i;
    const t = trimSavedMap(m, 30);
    expect(Object.keys(t)).toHaveLength(30);
    expect(t.k39).toBe(39);
    expect(t.k0).toBeUndefined();
  });

  it('formats the snapshot time (time only today)', () => {
    const now = new Date(2026, 11, 14, 18, 0).getTime();
    const today = formatSnapshotTime(new Date(2026, 11, 14, 15, 42).getTime(), now);
    const earlier = formatSnapshotTime(new Date(2026, 11, 2, 9, 5).getTime(), now);
    expect(today).toMatch(/42/);
    expect(earlier.length).toBeGreaterThan(today.length);
    expect(earlier).toMatch(/2/);
  });
});
