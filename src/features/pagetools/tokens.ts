/** Token substitution, Bates formatting and page selection (pure, no DOM). */
import { parsePageRanges } from '../../core/util';

export interface TokenValues {
  page: number | string;
  pages: number | string;
  date: string;
  file: string;
  title: string;
  author: string;
}

export const TOKENS: { token: string; label: string }[] = [
  { token: '{page}', label: 'Page number' },
  { token: '{pages}', label: 'Page count' },
  { token: '{date}', label: 'Date' },
  { token: '{file}', label: 'File name' },
  { token: '{title}', label: 'Title' },
  { token: '{author}', label: 'Author' },
];

/** Replace {page} {pages} {date} {file} {title} {author} (case-insensitive). Unknown tokens stay as typed. */
export function substituteTokens(template: string, v: TokenValues): string {
  return template.replace(/\{(page|pages|date|file|title|author)\}/gi, (_m, key: string) => String(v[key.toLowerCase() as keyof TokenValues] ?? ''));
}

export interface BatesFormat {
  prefix: string;
  suffix: string;
  /** Minimum number of digits (zero padded). */
  digits: number;
}

/** e.g. formatBates(42, {prefix:'ABC', suffix:'-X', digits:6}) -> 'ABC000042-X'. */
export function formatBates(n: number, f: BatesFormat): string {
  const digits = Math.max(1, Math.min(15, Math.round(f.digits || 1)));
  const num = Math.max(0, Math.floor(n));
  return `${f.prefix || ''}${String(num).padStart(digits, '0')}${f.suffix || ''}`;
}

export type PageWhich = 'all' | 'odd' | 'even' | 'range';
export interface PageSel {
  which: PageWhich;
  /** Page range text such as "1-3, 8" (used when which = 'range'). */
  range: string;
}

export const PAGE_WHICH: { value: PageWhich; label: string }[] = [
  { value: 'all', label: 'All pages' },
  { value: 'odd', label: 'Odd pages' },
  { value: 'even', label: 'Even pages' },
  { value: 'range', label: 'Page range' },
];

/** 0-based page positions selected out of `total`, ascending. Null when the range text is invalid. */
export function selectPages(sel: PageSel | undefined, total: number): number[] | null {
  const which = sel?.which || 'all';
  if (which === 'range') {
    if (!sel?.range.trim()) return null;
    const r = parsePageRanges(sel.range, total);
    return r && r.length ? r : null;
  }
  const out: number[] = [];
  for (let i = 0; i < total; i++) {
    if (which === 'odd' && i % 2 !== 0) continue;
    if (which === 'even' && i % 2 !== 1) continue;
    out.push(i);
  }
  return out;
}

/**
 * Number shown on the page at output position `index` for a numbering that starts at `start`
 * on the first selected page. Null when the page is not selected.
 */
export function numberAt(selected: number[], index: number, start: number): { n: number; last: number } | null {
  const k = binaryIndex(selected, index);
  if (k < 0) return null;
  return { n: start + k, last: start + selected.length - 1 };
}

function binaryIndex(a: number[], v: number) {
  let lo = 0, hi = a.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] === v) return mid;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Short human description of a selection, e.g. "Odd pages" or "Pages 2-5". */
export function describeSel(sel: PageSel): string {
  if (sel.which === 'range') return `Pages ${sel.range.trim() || 'all'}`;
  return PAGE_WHICH.find((p) => p.value === sel.which)?.label || 'All pages';
}

/** For previews: does a selection include page `index`? An unfinished range shows everywhere. */
export function previewApplies(sel: PageSel, total: number, index: number) {
  const list = selectPages(sel, total);
  return !list || list.includes(index);
}
