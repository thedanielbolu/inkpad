/**
 * Comments feature: data model and pure helpers (no DOM, no pdf.js). Unit-tested.
 *
 * Object types owned by this feature:
 *  - 'note'  sticky note: 20×20 pt icon; the note text lives in `text`.
 *  - 'stamp' rubber stamp: rounded border + uppercase label (or an image).
 * Any other object may carry `comment` / `replies` (see ObjBase); the Comments panel lists those too.
 */
import type { Obj, Rect } from '../../core/types';

export const FEATURE_ID = 'comments';
export const NOTE_TOOL = 'comments-note';
export const STAMP_TOOL = 'comments-stamp';
export const PANEL_ID = 'comments';

export type NoteIcon = 'Comment' | 'Note' | 'Key' | 'Help' | 'Insert' | 'Paragraph';
export const NOTE_ICONS: { value: NoteIcon; label: string }[] = [
  { value: 'Comment', label: 'Comment' },
  { value: 'Note', label: 'Note' },
  { value: 'Key', label: 'Key' },
  { value: 'Help', label: 'Help' },
  { value: 'Insert', label: 'Insert' },
  { value: 'Paragraph', label: 'Paragraph' },
];

export const NOTE_COLORS = ['#ffd43b', '#ff922b', '#ff6b6b', '#f783ac', '#b197fc', '#74c0fc', '#63e6be', '#8ce99a', '#ced4da'];
export const NOTE_SIZE = 20;

export interface Reply {
  id: string;
  author: string;
  text: string;
  created: number;
}

export type Status = 'open' | 'resolved';

export interface NoteObj extends Obj {
  type: 'note';
  color: string;
  icon: NoteIcon;
  text: string;
  status?: Status;
  statusBy?: string;
  statusAt?: number;
}

export type StampKind = 'standard' | 'dynamic' | 'custom' | 'image';

export interface StampObj extends Obj {
  type: 'stamp';
  kind: StampKind;
  /** Main line (upper-case for text stamps). */
  label: string;
  /** Second line of dynamic stamps ("By … at …"). */
  sub?: string;
  color: string;
  /** PDF /Name of the stamp annotation. */
  stampName: string;
  /** Image stamps: asset id. */
  asset?: string;
  status?: Status;
  statusBy?: string;
  statusAt?: number;
}

/** A stamp the user can pick. */
export interface StampDef {
  id: string;
  kind: StampKind;
  label: string;
  color: string;
  stampName: string;
  /** Image stamps. */
  asset?: string;
  /** Image natural size in px (image stamps). */
  iw?: number;
  ih?: number;
}

export const STAMP_GREEN = '#1f8a4c';
export const STAMP_RED = '#d1242f';
export const STAMP_BLUE = '#2a4dff';
export const STAMP_PURPLE = '#8e4ec6';

export const STANDARD_STAMPS: StampDef[] = [
  { id: 'std-approved', kind: 'standard', label: 'APPROVED', color: STAMP_GREEN, stampName: 'Approved' },
  { id: 'std-rejected', kind: 'standard', label: 'REJECTED', color: STAMP_RED, stampName: 'Rejected' },
  { id: 'std-draft', kind: 'standard', label: 'DRAFT', color: STAMP_BLUE, stampName: 'Draft' },
  { id: 'std-final', kind: 'standard', label: 'FINAL', color: STAMP_GREEN, stampName: 'Final' },
  { id: 'std-confidential', kind: 'standard', label: 'CONFIDENTIAL', color: STAMP_RED, stampName: 'Confidential' },
  { id: 'std-forcomment', kind: 'standard', label: 'FOR COMMENT', color: STAMP_BLUE, stampName: 'ForComment' },
  { id: 'std-notapproved', kind: 'standard', label: 'NOT APPROVED', color: STAMP_RED, stampName: 'NotApproved' },
  { id: 'std-received', kind: 'standard', label: 'RECEIVED', color: STAMP_PURPLE, stampName: 'Received' },
];

export const DYNAMIC_STAMPS: StampDef[] = [
  { id: 'dyn-received', kind: 'dynamic', label: 'RECEIVED', color: STAMP_PURPLE, stampName: 'DReceived' },
  { id: 'dyn-approved', kind: 'dynamic', label: 'APPROVED', color: STAMP_GREEN, stampName: 'DApproved' },
  { id: 'dyn-reviewed', kind: 'dynamic', label: 'REVIEWED', color: STAMP_BLUE, stampName: 'DReviewed' },
  { id: 'dyn-revised', kind: 'dynamic', label: 'REVISED', color: STAMP_BLUE, stampName: 'DRevised' },
];

export const CUSTOM_STAMP_COLORS = [STAMP_GREEN, STAMP_RED, STAMP_BLUE, STAMP_PURPLE, '#f76b15', '#111111'];

/** Turn user text into a PDF name token (letters/digits only). */
export function stampNameFor(label: string): string {
  const s = label.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join('');
  return s ? `Custom${s}`.slice(0, 64) : 'Custom';
}

// ------------------------------------------------------------------ time & dates

/** Short relative time: "Just now", "5 min ago", "3 hr ago", "Yesterday", "4 days ago", else a date. */
export function relTime(ts: number | undefined | null, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = Math.max(0, now - ts);
  const min = 60_000, hr = 60 * min, day = 24 * hr;
  if (d < min) return 'Just now';
  if (d < hr) return `${Math.floor(d / min)} min ago`;
  if (d < day) return `${Math.floor(d / hr)} hr ago`;
  const a = new Date(ts), b = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(b) - startOf(a)) / day);
  if (days <= 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return a.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: a.getFullYear() === b.getFullYear() ? undefined : 'numeric' });
}

/** Full local date and time, e.g. "Dec 9, 2026, 3:42 PM". */
export function fmtDateTime(ts: number | undefined | null): string {
  if (!ts || !Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Second line of a dynamic stamp, like Acrobat: "By Ann at 3:42 PM, Dec 9, 2026". */
export function dynamicSubText(author: string, date = new Date()): string {
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = date.toLocaleDateString(undefined, { dateStyle: 'medium' });
  return `By ${author} at ${time}, ${day}`;
}

/**
 * Parse a PDF date string ("D:YYYYMMDDHHmmSSOHH'mm'") into epoch ms. Accepts partial dates and
 * missing "D:". Returns null when unparseable.
 */
export function parsePdfDate(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+\-])?(\d{2})?'?(\d{2})?'?/.exec(s.trim());
  if (!m) return null;
  const n = (v: string | undefined, d: number) => (v === undefined ? d : parseInt(v, 10));
  const year = n(m[1], 0), month = n(m[2], 1), day = n(m[3], 1), hour = n(m[4], 0), minute = n(m[5], 0), second = n(m[6], 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  let t = Date.UTC(year, month - 1, day, hour, minute, second);
  const sign = m[7];
  if (sign === '+' || sign === '-') {
    const off = (n(m[8], 0) * 60 + n(m[9], 0)) * 60_000;
    t += sign === '+' ? -off : off;
  } else if (!sign) {
    // No zone: local time.
    t = new Date(year, month - 1, day, hour, minute, second).getTime();
  }
  return Number.isFinite(t) ? t : null;
}

// ------------------------------------------------------------------ colours

export function hexToRgb255(hex: string | undefined): [number, number, number] {
  let h = (hex || '#000000').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Relative luminance 0..1 (sRGB). */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb255(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Mix a colour towards black by `amount` (0..1). */
export function darken(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb255(hex);
  const k = 1 - amount;
  return rgbToHex(r * k, g * k, b * k);
}

/** Colours used to draw a note icon in a given note colour. */
export function notePalette(color: string) {
  return { bg: color, edge: darken(color, 0.45), ink: luminance(color) > 0.35 ? '#1f2328' : '#ffffff', paper: '#ffffff' };
}

// ------------------------------------------------------------------ comment entries (panel model)

export interface EntryReply {
  author: string;
  text: string;
  date: number | null;
  /** Reply id (objects only) for deletion. */
  id?: string;
}

export interface CommentEntry {
  key: string;
  /** 'obj' = an editable object in the working document; 'doc' = an annotation already in the opened file. */
  source: 'obj' | 'doc';
  pageId: string;
  pageIndex: number;
  objId?: string;
  /** Object type ('note', 'stamp', 'highlight'...) or PDF subtype for 'doc' entries ('Text', 'Highlight'...). */
  type: string;
  typeLabel: string;
  title: string;
  text: string;
  author: string;
  /** Last modified (or created) time. */
  date: number | null;
  created: number | null;
  replies: EntryReply[];
  status: Status;
  /** Raw review state for 'doc' entries ('Accepted', 'Rejected', 'Completed'...). */
  stateLabel?: string;
  rect: Rect;
  color?: string | null;
  /** Lower-cased text used by search. */
  haystack: string;
}

export interface EntryFilter {
  q?: string;
  /** typeLabel, or '' for all. */
  type?: string;
  /** author, or '' for all. */
  author?: string;
  status?: '' | Status;
  /** Include annotations already in the file. */
  includeDoc?: boolean;
}

export type SortKey = 'page' | 'newest' | 'oldest' | 'author';

export function makeHaystack(e: Pick<CommentEntry, 'title' | 'text' | 'author' | 'replies' | 'typeLabel'>) {
  return [e.title, e.text, e.author, e.typeLabel, ...e.replies.flatMap((r) => [r.author, r.text])].join('\n').toLowerCase();
}

export function filterEntries(list: CommentEntry[], f: EntryFilter): CommentEntry[] {
  const terms = (f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((e) => {
    if (f.includeDoc === false && e.source === 'doc') return false;
    if (f.type && e.typeLabel !== f.type) return false;
    if (f.author && e.author !== f.author) return false;
    if (f.status && e.status !== f.status) return false;
    for (const t of terms) if (!e.haystack.includes(t)) return false;
    return true;
  });
}

const byPos = (a: CommentEntry, b: CommentEntry) => a.pageIndex - b.pageIndex || a.rect.y - b.rect.y || a.rect.x - b.rect.x || a.key.localeCompare(b.key);

export function sortEntries(list: CommentEntry[], sort: SortKey): CommentEntry[] {
  const out = [...list];
  switch (sort) {
    case 'newest':
      return out.sort((a, b) => (b.date ?? 0) - (a.date ?? 0) || byPos(a, b));
    case 'oldest':
      return out.sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity) || byPos(a, b));
    case 'author':
      return out.sort((a, b) => a.author.localeCompare(b.author, undefined, { sensitivity: 'base' }) || byPos(a, b));
    default:
      return out.sort(byPos);
  }
}

/** Group (already sorted) entries by page, keeping order of first appearance. */
export function groupByPage(list: CommentEntry[]): { pageId: string; pageIndex: number; items: CommentEntry[] }[] {
  const groups = new Map<string, { pageId: string; pageIndex: number; items: CommentEntry[] }>();
  for (const e of list) {
    let g = groups.get(e.pageId);
    if (!g) groups.set(e.pageId, (g = { pageId: e.pageId, pageIndex: e.pageIndex, items: [] }));
    g.items.push(e);
  }
  return [...groups.values()];
}

/** Distinct values for filter menus, sorted. */
export function distinct(list: CommentEntry[], key: 'typeLabel' | 'author'): string[] {
  return [...new Set(list.map((e) => e[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/** The comment text of an object: the note body for notes, `comment` for anything else. */
export function objText(o: Obj): string {
  return o.type === 'note' ? String(o.text ?? '') : String(o.comment ?? '');
}

/** True when an object should appear in the Comments panel. */
export function isCommentObj(o: Obj, typeIsComment: boolean | undefined): boolean {
  return !!typeIsComment || !!(o.comment && String(o.comment).trim()) || !!(Array.isArray(o.replies) && o.replies.length);
}

/** Takes the comment off an object that is something else, such as a text box. */
export const NO_THREAD = { comment: undefined, replies: undefined, status: undefined, statusBy: undefined, statusAt: undefined };

/** Objects whose status (resolve/reopen) and replies this feature writes to the PDF. */
export const OWN_TYPES = new Set(['note', 'stamp']);

// ------------------------------------------------------------------ annotations already in the file

/** Subset of a pdf.js annotation data object that we read. */
export interface RawAnnot {
  id: string;
  subtype?: string;
  annotationType?: number;
  rect?: number[];
  contentsObj?: { str?: string } | null;
  titleObj?: { str?: string } | null;
  modificationDate?: string | null;
  creationDate?: string | null;
  color?: ArrayLike<number> | null;
  inReplyTo?: string | null;
  replyType?: string | null;
  state?: unknown;
  stateModel?: unknown;
  name?: string | null;
}

export const DOC_COMMENT_SUBTYPES: Record<string, string> = {
  Text: 'Note',
  FreeText: 'Text box',
  Highlight: 'Highlight',
  Underline: 'Underline',
  StrikeOut: 'Strike-out',
  Squiggly: 'Squiggly',
  Ink: 'Drawing',
  Square: 'Rectangle',
  Circle: 'Ellipse',
  Line: 'Line',
  Polygon: 'Polygon',
  PolyLine: 'Polyline',
  Stamp: 'Stamp',
  Caret: 'Insert text',
  FileAttachment: 'Attachment',
};

const RESOLVED_STATES = new Set(['completed', 'accepted']);

function str(v: unknown): string {
  return typeof v === 'string' ? v : v && typeof v === 'object' && 'name' in (v as any) ? String((v as any).name) : '';
}

/**
 * Turn one page's pdf.js annotations into panel entries: top-level markup annotations become entries;
 * replies (/IRT) attach to their parent; review-state replies (/StateModel Review) set the status.
 * `toDisplay` converts a PDF rect [x1,y1,x2,y2] to display coordinates.
 */
export function entriesFromAnnots(annots: RawAnnot[], page: { id: string; index: number }, toDisplay: (r: number[]) => Rect): CommentEntry[] {
  const top: CommentEntry[] = [];
  const byId = new Map<string, CommentEntry>();
  const pendingReplies: RawAnnot[] = [];
  for (const a of annots) {
    const sub = a.subtype || '';
    if (!(sub in DOC_COMMENT_SUBTYPES)) continue;
    if (a.inReplyTo && a.replyType !== 'Group') {
      pendingReplies.push(a);
      continue;
    }
    if (a.inReplyTo && a.replyType === 'Group') continue; // grouped with its parent; listed once
    const rect = a.rect && a.rect.length >= 4 ? toDisplay(a.rect) : { x: 0, y: 0, w: 0, h: 0 };
    const date = parsePdfDate(a.modificationDate) ?? parsePdfDate(a.creationDate);
    const c = a.color && a.color.length >= 3 ? rgbToHex(a.color[0], a.color[1], a.color[2]) : null;
    const typeLabel = DOC_COMMENT_SUBTYPES[sub];
    const e: CommentEntry = {
      key: `doc:${page.id}:${a.id}`,
      source: 'doc',
      pageId: page.id,
      pageIndex: page.index,
      type: sub,
      typeLabel,
      title: typeLabel,
      text: a.contentsObj?.str || '',
      author: a.titleObj?.str || '',
      date,
      created: parsePdfDate(a.creationDate),
      replies: [],
      status: 'open',
      rect,
      color: c,
      haystack: '',
    };
    top.push(e);
    byId.set(a.id, e);
  }
  for (const r of pendingReplies) {
    const parent = byId.get(r.inReplyTo!);
    if (!parent) continue;
    const model = str(r.stateModel);
    const state = str(r.state);
    if (model && state) {
      if (model.toLowerCase() === 'review') {
        parent.status = RESOLVED_STATES.has(state.toLowerCase()) ? 'resolved' : 'open';
        parent.stateLabel = state === 'None' ? undefined : state;
      }
      continue;
    }
    parent.replies.push({ author: r.titleObj?.str || '', text: r.contentsObj?.str || '', date: parsePdfDate(r.modificationDate) ?? parsePdfDate(r.creationDate) });
  }
  for (const e of top) {
    e.replies.sort((a, b) => (a.date ?? 0) - (b.date ?? 0));
    e.haystack = makeHaystack(e);
  }
  return top;
}

/**
 * A page's annotations without the kinds that were removed. What belonged to one of those stands on its own then, as it
 * does in the saved file.
 */
export function withoutRemoved(annots: RawAnnot[], removed?: (subtype: string) => boolean): RawAnnot[] {
  if (!removed) return annots;
  const gone = new Set(annots.filter((a) => removed(a.subtype || '')).map((a) => a.id));
  return annots.filter((a) => !gone.has(a.id)).map((a) => {
    if (!gone.has(a.inReplyTo ?? '')) return a;
    // Of a grouped one, pdf.js only tells the author, the text and the time of the one that is gone.
    const own = a.replyType === 'Group' ? { titleObj: null, contentsObj: null, modificationDate: null, creationDate: null } : {};
    return { ...a, ...own, inReplyTo: null };
  });
}

/** Plain-text summary of comments (for "Export comment summary"). */
export function summaryText(fileName: string, entries: CommentEntry[], pageCount: number, now = new Date()): string {
  const lines: string[] = [];
  lines.push(`Comments on ${fileName || 'Untitled'}`);
  lines.push(`${entries.length} comment${entries.length === 1 ? '' : 's'} · ${pageCount} page${pageCount === 1 ? '' : 's'} · exported ${now.toLocaleString()}`);
  for (const g of groupByPage(sortEntries(entries, 'page'))) {
    lines.push('', `Page ${g.pageIndex + 1}`);
    for (const e of g.items) {
      const meta = [e.author || 'Unknown author', fmtDateTime(e.date), e.status === 'resolved' ? 'Resolved' : '', e.source === 'doc' ? 'In document' : ''].filter(Boolean).join(' · ');
      lines.push(`  • ${e.title} — ${meta}`);
      if (e.text) for (const t of e.text.split(/\r?\n/)) lines.push(`    ${t}`);
      for (const r of e.replies) {
        lines.push(`    ↳ ${r.author || 'Unknown'}${r.date ? ` (${fmtDateTime(r.date)})` : ''}: ${r.text.replace(/\r?\n/g, ' ')}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}
