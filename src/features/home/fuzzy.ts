/**
 * Fuzzy matching for the command palette. Pure functions (no DOM), unit tested in tests/home-fuzzy.test.ts.
 *
 * A query matches a text when its characters appear in order. Matches score higher when they are
 * contiguous, start words, start the text, and when the text is short. Multi-word queries match
 * each word separately against the item's label, keywords and group.
 */

/** Something the palette can list. */
export interface PaletteEntry {
  /** Stable id (used for "recently used"). */
  id: string;
  label: string;
  /** Extra words to match (command keywords, tool mode...). */
  keywords?: string;
  /** Group shown on the right (menu or mode name). Also matched, weakly. */
  group?: string;
}

const SEP = /[\s\-_/.,:;()&›…'’"]/;

function isWordStart(text: string, i: number) {
  if (i === 0) return true;
  const prev = text[i - 1];
  if (SEP.test(prev)) return true;
  // camelCase boundary
  return prev === prev.toLowerCase() && text[i] !== text[i].toLowerCase();
}

/**
 * Score `query` against `text`. Returns null when it does not match, otherwise a number where
 * higher is better. An empty query matches everything with 0.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  if (!t) return null;

  // Whole substring: the strongest kind of match.
  const at = t.indexOf(q);
  if (at >= 0) {
    let s = 100 + q.length * 4;
    if (at === 0) s += 60;
    else if (isWordStart(text, at)) s += 35;
    s -= at * 0.5;
    s -= (t.length - q.length) * 0.3;
    if (t.length === q.length) s += 40;
    return s;
  }

  // In-order subsequence, preferring word starts and runs.
  let s = 0;
  let ti = 0;
  let prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const c = q[qi];
    if (c === ' ') continue;
    // Prefer the next occurrence at a word start, if one exists before the plain next occurrence's word ends.
    let found = -1;
    let firstAny = -1;
    for (let k = ti; k < t.length; k++) {
      if (t[k] !== c) continue;
      if (firstAny < 0) firstAny = k;
      if (k === prev + 1) {
        found = k;
        break;
      }
      if (isWordStart(text, k)) {
        found = k;
        break;
      }
    }
    if (found < 0) found = firstAny;
    if (found < 0) return null;
    // Only accept letters that continue a run or start a word ("zoin" → "Zoom In"), so scattered
    // letters across unrelated words ("water" → "Certificate") don't match.
    if (found !== prev + 1 && !isWordStart(text, found)) return null;
    s += 1;
    if (found === prev + 1) s += 6;
    if (isWordStart(text, found)) s += 9;
    if (found === 0) s += 6;
    s -= Math.min(found - ti, 12) * 0.35;
    prev = found;
    ti = found + 1;
  }
  s -= (t.length - q.length) * 0.15;
  return s;
}

/** Best score of a (possibly multi-word) query against an entry, or null. */
export function scoreEntry(query: string, e: PaletteEntry): number | null {
  const q = query.trim();
  if (!q) return 0;
  const label = fuzzyScore(q, e.label);
  const words = q.split(/\s+/).filter(Boolean);
  // Whole query against the label first (handles "zoom in", "save as").
  let best: number | null = label === null ? null : label + 20;
  if (words.length > 1 || best === null) {
    let sum = 0;
    for (const w of words) {
      const l = fuzzyScore(w, e.label);
      const k = e.keywords ? fuzzyScore(w, e.keywords) : null;
      const g = e.group ? fuzzyScore(w, e.group) : null;
      const cands = [l, k === null ? null : k * 0.6, g === null ? null : g * 0.4].filter((x): x is number => x !== null);
      if (!cands.length) {
        sum = Number.NaN;
        break;
      }
      sum += Math.max(...cands);
    }
    if (!Number.isNaN(sum)) best = best === null ? sum : Math.max(best, sum);
  }
  return best;
}

/**
 * Filter and sort entries for a query. Recently used ids (most recent first) get a bonus, and with an
 * empty query they come first in that order, followed by the rest in their original order.
 */
export function rankEntries<T extends PaletteEntry>(entries: T[], query: string, recent: string[] = [], limit = 50): T[] {
  const rIndex = new Map(recent.map((id, i) => [id, i]));
  const q = query.trim();
  if (!q) {
    const rec = entries.filter((e) => rIndex.has(e.id)).sort((a, b) => rIndex.get(a.id)! - rIndex.get(b.id)!);
    const rest = entries.filter((e) => !rIndex.has(e.id));
    return [...rec, ...rest].slice(0, limit);
  }
  const scored: { e: T; s: number; i: number }[] = [];
  entries.forEach((e, i) => {
    const s = scoreEntry(q, e);
    if (s === null) return;
    const r = rIndex.get(e.id);
    const bonus = r === undefined ? 0 : 25 - Math.min(r, 10) * 2;
    scored.push({ e, s: s + bonus, i });
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  return scored.slice(0, limit).map((x) => x.e);
}

/** Put `id` first in a most-recently-used list (deduplicated, capped). */
export function pushRecent(list: string[], id: string, max = 8): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

/** "12", "p12", "page 12", "go to 12" → 12. Otherwise null. */
export function parsePageQuery(query: string): number | null {
  const m = query.trim().toLowerCase().match(/^(?:(?:go\s*to\s*)?(?:page|p\.?)?\s*)(\d{1,6})$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1 ? n : null;
}
