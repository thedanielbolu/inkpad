import { describe, expect, it } from 'vitest';
import {
  boxMatrix,
  clampBox,
  imageStampSize,
  mapPath,
  parsePath,
  pathToPdfOps,
  popupBox,
  stampDefaultSize,
  stampLayout,
  boldTextWidth,
} from '../src/features/comments/geometry';
import {
  darken,
  distinct,
  entriesFromAnnots,
  filterEntries,
  groupByPage,
  isCommentObj,
  luminance,
  makeHaystack,
  parsePdfDate,
  relTime,
  sortEntries,
  stampNameFor,
  summaryText,
  type CommentEntry,
} from '../src/features/comments/model';

describe('comments geometry', () => {
  it('parses and flips paths', () => {
    expect(parsePath('M 1 2 L 3 4 5 6 Z').map((c) => c.op)).toEqual(['M', 'L', 'L', 'Z']);
    expect(parsePath('M 1 2 3 4').map((c) => c.op)).toEqual(['M', 'L']);
    expect(pathToPdfOps('M 0 0 L 10 5 C 1 2 3 4 5 6 Z', 20)).toBe('0 20 m\n10 15 l\n1 18 3 16 5 14 c\nh');
    expect(mapPath('M 1 1 L 2 2', (x, y) => [x * 2, y + 1])).toBe('M 2 2 L 4 3');
    expect(() => parsePath('M 0 0 A 1 1 0 0 0 2 2')).toThrow();
  });

  it('computes box matrices for rotated and unrotated pages', () => {
    expect(boxMatrix((x, y) => ({ x, y: 792 - y }), 10, 20, 30, 40)).toEqual([1, 0, 0, 1, 10, 732]);
    expect(boxMatrix((x, y) => ({ x: y, y: x }), 10, 20, 30, 40)).toEqual([0, 1, -1, 0, 60, 10]);
  });

  it('lays out stamps inside their box', () => {
    const { w, h } = stampDefaultSize('CONFIDENTIAL');
    const L = stampLayout('CONFIDENTIAL', undefined, w, h);
    expect(L.lines).toHaveLength(1);
    const ln = L.lines[0];
    expect(ln.scaleX).toBeCloseTo(0.86, 2);
    expect(ln.x).toBeGreaterThan(L.border.x);
    expect(ln.x + ln.width).toBeLessThan(L.border.x + L.border.w);
    expect(ln.baseline).toBeLessThan(L.border.y + L.border.h);
    expect(ln.baseline - ln.size * 0.718).toBeGreaterThan(L.border.y);
    // Scales proportionally.
    const L2 = stampLayout('CONFIDENTIAL', undefined, w * 2, h * 2);
    expect(L2.lines[0].size).toBeCloseTo(ln.size * 2, 5);
    expect(L2.lines[0].scaleX).toBeCloseTo(ln.scaleX, 5);
    // Two lines.
    const sub = 'By Ann at 3:42 PM, Dec 9, 2026';
    const s2 = stampDefaultSize('RECEIVED', sub);
    const L3 = stampLayout('RECEIVED', sub, s2.w, s2.h);
    expect(L3.lines).toHaveLength(2);
    expect(L3.lines[1].baseline).toBeGreaterThan(L3.lines[0].baseline);
    expect(L3.lines[1].scaleX).toBeLessThanOrEqual(1);
    expect(L3.lines[1].width).toBeLessThanOrEqual(s2.w);
    expect(boldTextWidth('承認', 10)).toBeCloseTo(12, 5);
  });

  it('sizes and places things', () => {
    expect(imageStampSize(800, 400)).toEqual({ w: 160, h: 80 });
    const tiny = imageStampSize(10, 20);
    expect(Math.max(tiny.w, tiny.h)).toBeCloseTo(40);
    expect(clampBox(600, -5, 20, 20, 612, 792)).toEqual({ x: 592, y: 0 });
    expect(popupBox({ x: 590, y: 780, w: 20, h: 20 }, 612, 792)).toEqual({ x: 364, y: 652, w: 220, h: 140 });
  });
});

// ------------------------------------------------------------------ model

describe('comments model', () => {
  it('formats relative times', () => {
    const now = new Date(2026, 11, 9, 15, 0, 0).getTime();
    expect(relTime(now - 10_000, now)).toBe('Just now');
    expect(relTime(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(relTime(now - 3 * 3600_000, now)).toBe('3 hr ago');
    expect(relTime(new Date(2026, 11, 8, 9).getTime(), now)).toBe('Yesterday');
    expect(relTime(new Date(2026, 11, 5, 9).getTime(), now)).toBe('4 days ago');
    expect(relTime(undefined, now)).toBe('');
  });

  it('parses PDF dates', () => {
    expect(parsePdfDate("D:20261209154200+01'00'")).toBe(Date.UTC(2026, 11, 9, 14, 42, 0));
    expect(parsePdfDate('D:20261209154200Z')).toBe(Date.UTC(2026, 11, 9, 15, 42, 0));
    expect(parsePdfDate("D:20261209154200-05'30")).toBe(Date.UTC(2026, 11, 9, 21, 12, 0));
    expect(parsePdfDate('D:2026')).toBe(new Date(2026, 0, 1).getTime());
    expect(parsePdfDate('garbage')).toBeNull();
    expect(parsePdfDate(undefined)).toBeNull();
  });

  it('derives colours and names', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1);
    expect(luminance('#000000')).toBeCloseTo(0);
    expect(darken('#ffffff', 0.5)).toBe('#808080');
    expect(stampNameFor('Paid in full!')).toBe('CustomPaidInFull');
    expect(stampNameFor('***')).toBe('Custom');
  });

  it('detects comment objects', () => {
    expect(isCommentObj({ id: 'a', type: 'x', x: 0, y: 0, w: 1, h: 1 }, false)).toBe(false);
    expect(isCommentObj({ id: 'a', type: 'x', x: 0, y: 0, w: 1, h: 1 }, true)).toBe(true);
    expect(isCommentObj({ id: 'a', type: 'x', x: 0, y: 0, w: 1, h: 1, comment: ' hi ' }, false)).toBe(true);
    expect(isCommentObj({ id: 'a', type: 'x', x: 0, y: 0, w: 1, h: 1, comment: '  ' }, false)).toBe(false);
  });

  const entry = (p: Partial<CommentEntry>): CommentEntry => {
    const e: CommentEntry = { key: p.key || Math.random().toString(36), source: 'obj', pageId: 'p1', pageIndex: 0, type: 'note', typeLabel: 'Sticky note', title: 'Sticky note', text: '', author: 'Ann', date: 0, created: 0, replies: [], status: 'open', rect: { x: 0, y: 0, w: 10, h: 10 }, haystack: '', ...p };
    e.haystack = makeHaystack(e);
    return e;
  };

  it('filters, sorts and groups entries', () => {
    const list = [
      entry({ key: 'a', pageId: 'p2', pageIndex: 1, text: 'Budget is wrong', author: 'Bob', date: 300 }),
      entry({ key: 'b', pageId: 'p1', pageIndex: 0, text: 'Typo here', date: 100, rect: { x: 0, y: 200, w: 1, h: 1 } }),
      entry({ key: 'c', pageId: 'p1', pageIndex: 0, text: 'Nice', date: 200, status: 'resolved', rect: { x: 0, y: 100, w: 1, h: 1 } }),
      entry({ key: 'd', pageId: 'p1', pageIndex: 0, source: 'doc', type: 'Highlight', typeLabel: 'Highlight', title: 'Highlight', author: 'Zed', date: null, replies: [{ author: 'Q', text: 'budget too', date: 1 }] }),
    ];
    expect(sortEntries(list, 'page').map((e) => e.key)).toEqual(['d', 'c', 'b', 'a']);
    expect(sortEntries(list, 'newest').map((e) => e.key)).toEqual(['a', 'c', 'b', 'd']);
    expect(sortEntries(list, 'oldest').map((e) => e.key)).toEqual(['b', 'c', 'a', 'd']);
    expect(sortEntries(list, 'author').map((e) => e.key)).toEqual(['c', 'b', 'a', 'd']);
    expect(filterEntries(list, { q: 'budget' }).map((e) => e.key).sort()).toEqual(['a', 'd']);
    expect(filterEntries(list, { status: 'resolved' }).map((e) => e.key)).toEqual(['c']);
    expect(filterEntries(list, { author: 'Bob' }).map((e) => e.key)).toEqual(['a']);
    expect(filterEntries(list, { includeDoc: false }).map((e) => e.key)).not.toContain('d');
    expect(filterEntries(list, { type: 'Highlight' }).map((e) => e.key)).toEqual(['d']);
    const groups = groupByPage(sortEntries(list, 'page'));
    expect(groups.map((g) => [g.pageId, g.items.length])).toEqual([['p1', 3], ['p2', 1]]);
    expect(distinct(list, 'author')).toEqual(['Ann', 'Bob', 'Zed']);
    const text = summaryText('a.pdf', list, 2, new Date(2026, 0, 1));
    expect(text).toContain('Page 1');
    expect(text).toContain('Budget is wrong');
    expect(text).toContain('↳ Q');
  });

  it('reads comments already in the file, with replies and review state', () => {
    const annots = [
      { id: '10R', subtype: 'Text', rect: [100, 700, 120, 720], contentsObj: { str: 'Original note' }, titleObj: { str: 'Ann' }, modificationDate: 'D:20260101120000Z', color: new Uint8ClampedArray([255, 212, 59]) },
      { id: '11R', subtype: 'Popup', rect: [0, 0, 1, 1] },
      { id: '12R', subtype: 'Text', inReplyTo: '10R', replyType: 'R', contentsObj: { str: 'A reply' }, titleObj: { str: 'Bob' }, modificationDate: 'D:20260102120000Z' },
      { id: '13R', subtype: 'Text', inReplyTo: '10R', replyType: 'R', state: 'Completed', stateModel: 'Review', titleObj: { str: 'Bob' } },
      { id: '14R', subtype: 'Highlight', rect: [50, 500, 200, 512], titleObj: { str: 'Cy' } },
      { id: '15R', subtype: 'Link', rect: [0, 0, 1, 1] },
      { id: '16R', subtype: 'Widget', rect: [0, 0, 1, 1] },
    ];
    const toDisplay = (r: number[]) => ({ x: Math.min(r[0], r[2]), y: 792 - Math.max(r[1], r[3]), w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]) });
    const out = entriesFromAnnots(annots as any, { id: 'pA', index: 3 }, toDisplay);
    expect(out).toHaveLength(2);
    const [n, hl] = out;
    expect(n.source).toBe('doc');
    expect(n.text).toBe('Original note');
    expect(n.author).toBe('Ann');
    expect(n.replies).toEqual([{ author: 'Bob', text: 'A reply', date: Date.UTC(2026, 0, 2, 12) }]);
    expect(n.status).toBe('resolved');
    expect(n.stateLabel).toBe('Completed');
    expect(n.rect).toEqual({ x: 100, y: 72, w: 20, h: 20 });
    expect(n.color).toBe('#ffd43b');
    expect(n.pageIndex).toBe(3);
    expect(hl.typeLabel).toBe('Highlight');
    expect(hl.haystack).toContain('cy');
  });
});
