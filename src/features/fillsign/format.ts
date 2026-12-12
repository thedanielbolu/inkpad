/** Pure text helpers for Fill & Sign: date formats, initials, colours, editable-text normalisation. */

export type DateFormat = 'short' | 'medium' | 'long' | 'iso' | 'us' | 'eu' | 'eu-dot';

export const DATE_FORMAT_IDS: DateFormat[] = ['medium', 'short', 'long', 'us', 'eu', 'eu-dot', 'iso'];

const DATE_LABELS: Record<DateFormat, string> = {
  short: 'Short (your region)',
  medium: 'Medium (your region)',
  long: 'Long (your region)',
  iso: 'ISO 8601',
  us: 'US (MM/DD/YYYY)',
  eu: 'European (DD/MM/YYYY)',
  'eu-dot': 'European (DD.MM.YYYY)',
};

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Format a date. `locale` (e.g. 'en-US') only affects the short/medium/long styles; default = the user's. */
export function formatDate(d: Date, fmt: DateFormat | string, locale?: string): string {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
  const Y = String(d.getFullYear()).padStart(4, '0');
  const M = pad2(d.getMonth() + 1);
  const D = pad2(d.getDate());
  switch (fmt) {
    case 'iso':
      return `${Y}-${M}-${D}`;
    case 'us':
      return `${M}/${D}/${Y}`;
    case 'eu':
      return `${D}/${M}/${Y}`;
    case 'eu-dot':
      return `${D}.${M}.${Y}`;
    case 'short':
    case 'long':
    case 'medium':
    default: {
      const style = fmt === 'short' || fmt === 'long' ? fmt : 'medium';
      try {
        return new Intl.DateTimeFormat(locale, { dateStyle: style }).format(d);
      } catch {
        return new Intl.DateTimeFormat(undefined, { dateStyle: style }).format(d);
      }
    }
  }
}

/** Options for a select field, each with an example rendering of `sample`. */
export function dateFormatOptions(sample = new Date()): { value: DateFormat; label: string }[] {
  return DATE_FORMAT_IDS.map((value) => ({ value, label: `${formatDate(sample, value)} — ${DATE_LABELS[value]}` }));
}

/**
 * Initials of a name: first letter of each word (hyphenated parts count as words), up to 3 letters.
 * "Daniel Bolu" → "DB", "jean-luc picard" → "JLP", "  " → "".
 */
export function initialsOf(name: string, max = 3): string {
  const words = String(name || '')
    .trim()
    .split(/[\s\-‐‑–—_.]+/u)
    .filter(Boolean);
  const letters: string[] = [];
  for (const w of words) {
    const ch = Array.from(w).find((c) => /\p{L}|\p{N}/u.test(c));
    if (ch) letters.push(ch.toLocaleUpperCase());
    if (letters.length >= max) break;
  }
  return letters.join('');
}

/** Accept only plain hex colours (#rgb, #rrggbb, #rrggbbaa); anything else becomes the fallback. */
export function safeColor(c: unknown, fallback = '#000000'): string {
  return typeof c === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c.trim()) ? c.trim() : fallback;
}

/** '#rgb' / '#rrggbb' → [r,g,b] 0..255. */
export function hexToRgb255(hex: string): [number, number, number] {
  let h = safeColor(hex).slice(1);
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Clean text read from an in-place editor: CRLF → LF, non-breaking and zero-width spaces normalised,
 * trailing empty lines removed (a trailing newline is usually a caret placeholder).
 */
export function normalizeEditedText(s: string): string {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .replace(/[​⁠﻿]/g, '')
    .replace(/\n+$/, '');
}

/**
 * Plain text of a contenteditable element, tolerant of the markup browsers create:
 * text nodes, <br> line breaks and block elements (div/p) as lines.
 */
export function readEditableText(root: Node): string {
  let out = '';
  const walk = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) out += (c as Text).data;
      else if (c.nodeName === 'BR') out += '\n';
      else if (c.nodeType === 1) {
        const block = /^(DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE)$/.test(c.nodeName);
        if (block && out && !out.endsWith('\n')) out += '\n';
        walk(c);
      }
    }
  };
  walk(root);
  return out;
}
