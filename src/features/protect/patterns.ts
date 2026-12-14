/**
 * Redaction search patterns. Pure (no DOM, no pdf.js) so they can be unit tested.
 *
 * A search is a RegExp plus an optional validator (card numbers must pass the Luhn check, phone
 * numbers need a plausible digit count). Matching runs over page text assembled by the navigate
 * feature's `buildPageText`, so search hits and redaction marks use the same geometry.
 */
import { buildPageText, buildQueryRegex, spanRects, type PageText, type TextMatch } from '../navigate/match';
import type { TextItem } from '../../core/types';

export type PresetId = 'email' | 'phone' | 'ssn' | 'card' | 'date' | 'url';
export type SearchMode = 'text' | 'regex' | PresetId;

export interface Preset {
  id: PresetId;
  label: string;
  /** Example shown as a hint in the dialog. */
  example: string;
  source: string;
  flags: string;
  validate?: (match: string) => boolean;
  /**
   * Shorter candidates (prefixes of the match) to validate when the whole match fails. A regex match
   * never backtracks once it succeeded, so without this a valid number followed by more digits would
   * be dropped altogether.
   */
  candidates?: (match: string) => string[];
}

/** Luhn (mod 10) check used by payment card numbers. Ignores spaces and dashes. */
export function luhnValid(text: string): boolean {
  const d = text.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(d) || /^0+$/.test(d)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const digitCount = (s: string) => s.replace(/\D/g, '').length;

const MONTHS = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const MON = '(?:0?[1-9]|1[0-2])';

export const PRESETS: Preset[] = [
  {
    id: 'email',
    label: 'Email addresses',
    example: 'name@example.com',
    source: "(?<![\\w.%+'-])[A-Za-z0-9._%+'-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\\.[A-Za-z]{2,}(?![\\w-])",
    flags: 'gu',
  },
  {
    id: 'phone',
    label: 'Phone numbers',
    example: '(555) 123-4567, +44 20 7946 0958',
    source: [
      // North American: (555) 123-4567, 555-123-4567, 555.123.4567, +1 555 123 4567
      '(?<![\\w+])(?:\\+?1[\\s.-]?)?(?:\\(\\d{3}\\)\\s?|\\d{3}[\\s.-])\\d{3}[\\s.-]\\d{4}(?![\\w-])',
      // International with a leading +: +44 20 7946 0958, +49-30-123456
      '(?<![\\w+])\\+\\d{1,3}(?:[\\s.-]?(?:\\(\\d{1,4}\\)|\\d{1,5})){2,5}(?![\\w-])',
    ].join('|'),
    flags: 'gu',
    validate: (m) => digitCount(m) >= 8 && digitCount(m) <= 15,
  },
  {
    id: 'ssn',
    label: 'US Social Security numbers',
    example: '123-45-6789',
    source: '(?<![\\d-])(?!000|666|9\\d\\d)\\d{3}([- ])(?!00)\\d{2}\\1(?!0000)\\d{4}(?![\\d-])',
    flags: 'gu',
  },
  {
    id: 'card',
    label: 'Credit card numbers',
    example: '4111 1111 1111 1111',
    source: '(?<![\\d-])(?:\\d{4}([ -]?)\\d{4}\\1\\d{4}\\1\\d{4}(?:\\1\\d{1,3})?|\\d{4}([ -]?)\\d{6}\\2\\d{4,5}|\\d{13,19})(?![\\d-])',
    flags: 'gu',
    validate: luhnValid,
    // "5500 0000 0000 0004 12 2027": the optional 17-19 digit group swallowed a following number.
    candidates: (m) => {
      const r = /^(\d{4}([ -])\d{4}\2\d{4}\2\d{4})\2\d{1,3}$/.exec(m);
      return r ? [r[1]] : [];
    },
  },
  {
    id: 'date',
    label: 'Dates',
    example: '03/14/2024, 2024-03-14, March 14, 2024',
    source: [
      `(?<![\\d/.-])(?:${MON}[/.-]${DAY}|${DAY}[/.-]${MON})[/.-](?:\\d{4}|\\d{2})(?![\\d/-])`,
      `(?<![\\d-])\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])(?![\\d-])`,
      `\\b(?:${MONTHS})\\.?\\s+${DAY}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`,
      `\\b${DAY}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?,?\\s+\\d{4}\\b`,
    ].join('|'),
    flags: 'giu',
  },
  {
    id: 'url',
    label: 'Web addresses (URLs)',
    example: 'https://example.com/page',
    source: "(?:\\bhttps?:\\/\\/|\\bwww\\.)[^\\s<>\"'()]*[^\\s<>\"'().,;:!?]",
    flags: 'giu',
  },
];

export function preset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}

export interface RedactQuery {
  mode: SearchMode;
  text?: string;
  matchCase?: boolean;
  wholeWords?: boolean;
}

export interface CompiledQuery {
  re: RegExp;
  validate?: (match: string) => boolean;
  candidates?: (match: string) => string[];
  /** A pattern the user typed: may backtrack catastrophically, so it is run where it can be stopped. */
  untrusted?: boolean;
}

/** Build the search for a query. Returns an error message for an invalid regular expression, null for an empty query. */
export function compileQuery(q: RedactQuery): CompiledQuery | { error: string } | null {
  const p = preset(q.mode);
  if (p) return { re: new RegExp(p.source, p.flags), validate: p.validate, candidates: p.candidates };
  const text = (q.text || '').trim();
  if (!text) return null;
  if (q.mode === 'text') {
    const re = buildQueryRegex(text, { matchCase: q.matchCase, wholeWords: q.wholeWords });
    return re ? { re } : null;
  }
  // Regular expression: prefer Unicode mode; fall back to legacy syntax for patterns it rejects.
  const flags = q.matchCase ? 'g' : 'gi';
  try {
    const src = q.wholeWords ? `(?<![\\p{L}\\p{N}_])(?:${text})(?![\\p{L}\\p{N}_])` : text;
    return { re: new RegExp(src, flags + 'u'), untrusted: true };
  } catch {
    try {
      const src = q.wholeWords ? `(?<!\\w)(?:${text})(?!\\w)` : text;
      return { re: new RegExp(src, flags), untrusted: true };
    } catch (err) {
      return { error: `That regular expression is not valid${err instanceof Error ? `: ${err.message.replace(/^Invalid regular expression: /, '')}` : '.'}` };
    }
  }
}

/** Length of the part of a match that passes validation (0 = none). */
function acceptedLength(m: string, q: Pick<CompiledQuery, 'validate' | 'candidates'>): number {
  if (!q.validate || q.validate(m)) return m.length;
  for (const c of q.candidates?.(m) ?? []) if (c && m.startsWith(c) && q.validate(c)) return c.length;
  return 0;
}

/** Validated [start, end) spans of a compiled query in `text`. */
export function* execAll(q: CompiledQuery, text: string): Generator<[number, number]> {
  const re = q.re;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (!m[0].length) {
      re.lastIndex++;
      continue;
    }
    const len = acceptedLength(m[0], q);
    if (!len) continue;
    // A shorter candidate matched: continue right after it.
    if (len < m[0].length) re.lastIndex = m.index + len;
    yield [m.index, m.index + len];
  }
}

export interface PageMatches {
  matches: TextMatch[];
  /** True when the page has more matches than `limit` (the list is incomplete). */
  capped: boolean;
}

export interface CollectOptions {
  /** Most matches to return (counted after `keep`). */
  limit?: number;
  /** Skip a match without counting it (e.g. text already under a redaction mark). */
  keep?: (m: TextMatch) => boolean;
}

/** Page matches (with rects) from [start, end) spans. */
export function collectMatches(pt: PageText, spans: Iterable<[number, number]>, o: CollectOptions = {}): PageMatches {
  const limit = o.limit ?? Infinity;
  const matches: TextMatch[] = [];
  for (const [start, end] of spans) {
    const rects = spanRects(pt, start, end);
    if (!rects.length) continue;
    const m = { start, end, rects };
    if (o.keep && !o.keep(m)) continue;
    if (matches.length >= limit) return { matches, capped: true };
    matches.push(m);
  }
  return { matches, capped: false };
}

/** Matches of a compiled query in a page's text (validated), and whether `limit` cut them off. */
export function scanPage(pt: PageText, q: CompiledQuery, o: CollectOptions = {}): PageMatches {
  return collectMatches(pt, execAll(q, pt.text), o);
}

/** Matches of a compiled query in a page's text (validated). */
export function matchPageText(pt: PageText, q: CompiledQuery, limit = Infinity): TextMatch[] {
  return scanPage(pt, q, { limit }).matches;
}

/** Convenience for tests and callers holding raw text items. */
export function matchItems(items: TextItem[], q: CompiledQuery): { text: string; match: TextMatch }[] {
  const pt = buildPageText(items);
  return matchPageText(pt, q).map((m) => ({ text: pt.text.slice(m.start, m.end), match: m }));
}

/** All matches of a compiled query in a plain string (used by tests and previews). */
export function matchString(text: string, q: CompiledQuery): string[] {
  return [...execAll(q, text)].map(([a, b]) => text.slice(a, b));
}
