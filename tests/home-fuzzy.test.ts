import { describe, expect, it } from 'vitest';
import { fuzzyScore, parsePageQuery, pushRecent, rankEntries, scoreEntry, type PaletteEntry } from '../src/features/home/fuzzy';

const E = (id: string, label: string, extra: Partial<PaletteEntry> = {}): PaletteEntry => ({ id, label, ...extra });
const ids = (list: PaletteEntry[]) => list.map((e) => e.id);

const entries: PaletteEntry[] = [
  E('save', 'Save', { group: 'File' }),
  E('save-as', 'Save As', { group: 'File' }),
  E('zoom-in', 'Zoom In', { group: 'View' }),
  E('zoom-out', 'Zoom Out', { group: 'View' }),
  E('fit-width', 'Fit Width', { group: 'View' }),
  E('sidebar', 'Show/Hide Sidebar', { group: 'View' }),
  E('rotate', 'Rotate Page Right', { group: 'Document', keywords: 'turn clockwise' }),
  E('ocr', 'Recognize Text', { group: 'Tools', keywords: 'ocr scan' }),
  E('prefs', 'Settings', { group: 'File', keywords: 'preferences options' }),
  E('highlight', 'Highlight', { group: 'Comment' }),
];

describe('home: fuzzy matching', () => {
  it('rejects text that does not contain the query in order', () => {
    expect(fuzzyScore('xyz', 'Save')).toBeNull();
    expect(fuzzyScore('evas', 'Save')).toBeNull();
    expect(fuzzyScore('', 'Save')).toBe(0);
  });

  it('prefers exact, prefix and word-start matches', () => {
    const exact = fuzzyScore('save', 'Save')!;
    const prefix = fuzzyScore('save', 'Save As')!;
    const inner = fuzzyScore('ave', 'Save')!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(inner);
    expect(fuzzyScore('width', 'Fit Width')!).toBeGreaterThan(fuzzyScore('idth', 'Fit Width')!);
  });

  it('matches initials and word prefixes but not scattered letters', () => {
    expect(fuzzyScore('fw', 'Fit Width')).not.toBeNull();
    expect(fuzzyScore('zoin', 'Zoom In')).not.toBeNull();
    expect(fuzzyScore('fw', 'Overflow')).toBeNull();
    expect(fuzzyScore('water', 'Certificate')).toBeNull();
  });

  it('ranks the obvious command first', () => {
    expect(ids(rankEntries(entries, 'zoom in'))[0]).toBe('zoom-in');
    expect(ids(rankEntries(entries, 'zoom out'))[0]).toBe('zoom-out');
    expect(ids(rankEntries(entries, 'save'))).toEqual(['save', 'save-as']);
    expect(ids(rankEntries(entries, 'fw'))[0]).toBe('fit-width');
    expect(ids(rankEntries(entries, 'hl'))[0]).toBe('highlight');
  });

  it('matches keywords and groups, but weaker than labels', () => {
    expect(ids(rankEntries(entries, 'preferences'))).toEqual(['prefs']);
    expect(ids(rankEntries(entries, 'ocr'))[0]).toBe('ocr');
    expect(ids(rankEntries(entries, 'turn page'))[0]).toBe('rotate');
    // "view" is only a group: every View entry matches, none of the others.
    const view = ids(rankEntries(entries, 'view'));
    expect(view.sort()).toEqual(['fit-width', 'sidebar', 'zoom-in', 'zoom-out']);
  });

  it('needs every word of a multi-word query to match', () => {
    expect(scoreEntry('zoom banana', entries[2])).toBeNull();
    expect(scoreEntry('page right', entries[6])).not.toBeNull();
  });

  it('puts recently used entries first, and boosts them while searching', () => {
    const empty = ids(rankEntries(entries, '', ['ocr', 'zoom-out']));
    expect(empty.slice(0, 2)).toEqual(['ocr', 'zoom-out']);
    expect(empty).toHaveLength(entries.length);
    // Equal matches: the recent one wins.
    const zoom = ids(rankEntries(entries, 'zoom', ['zoom-out']));
    expect(zoom[0]).toBe('zoom-out');
    // A recent entry that does not match is still filtered out.
    expect(ids(rankEntries(entries, 'zoom', ['ocr']))).not.toContain('ocr');
  });

  it('keeps a bounded most-recently-used list', () => {
    let list: string[] = [];
    for (const id of ['a', 'b', 'c', 'a']) list = pushRecent(list, id, 3);
    expect(list).toEqual(['a', 'c', 'b']);
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });

  it('reads page numbers from the query', () => {
    expect(parsePageQuery('12')).toBe(12);
    expect(parsePageQuery(' p 7 ')).toBe(7);
    expect(parsePageQuery('page 3')).toBe(3);
    expect(parsePageQuery('go to 40')).toBe(40);
    expect(parsePageQuery('0')).toBeNull();
    expect(parsePageQuery('12a')).toBeNull();
    expect(parsePageQuery('save')).toBeNull();
  });
});
