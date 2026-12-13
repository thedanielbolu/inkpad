/**
 * Reading-order reconstruction from positioned text runs (pdf.js text items + OCR).
 * Pure functions (no DOM) so they can be unit-tested.
 *
 * Items are grouped by writing direction, then into lines by baseline (perpendicular position).
 * Lines are cut into segments at wide gaps, and the segments are split into blocks at column
 * gutters (a recursive XY-cut that only accepts gutters between text columns, not table columns),
 * so side-by-side columns are read one after the other instead of line by line. Within a block,
 * lines are sorted top-to-bottom / left-to-right in the text's own frame and joined with spaces
 * where the horizontal gap is wide enough to be a word break (tabs for column-sized gaps).
 * Lines are then grouped into paragraphs using line pitch, indentation, size changes and bullets.
 */
import type { TextItem } from '../../core/types';

export interface TextLine {
  text: string;
  /** Extent in the text's own frame (equal to display coordinates for horizontal text). */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Dominant font size (points). */
  size: number;
  /** Writing direction in degrees (0 = left to right). */
  angle: number;
  /** True when the line contains a column-sized gap (tables, tab stops). */
  tabbed: boolean;
}

export interface TextParagraph {
  text: string;
  size: number;
  angle: number;
  lines: TextLine[];
}

interface Run {
  str: string;
  u: number;
  v: number;
  w: number;
  h: number;
}

interface LineAcc {
  runs: Run[];
  /** Character-weighted centre and height of the line's runs (its "core"). */
  vc: number;
  h: number;
  weight: number;
}

/** Distance (in font sizes) above which a gap becomes a tab instead of a space. */
const TAB_GAP = 2.2;
/** Distance (in font sizes) above which a gap is a word break. */
const SPACE_GAP = 0.18;

/** Group text items into reading-order lines. */
export function buildLines(items: TextItem[]): TextLine[] {
  const groups = new Map<number, Run[]>();
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    if (!(it.h > 0) || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
    let deg = Math.round(((it.angle || 0) * 180) / Math.PI);
    if (Math.abs(deg) <= 1) deg = 0;
    deg = ((deg % 360) + 360) % 360;
    const a = (deg * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const run: Run = { str: it.str, u: it.x * cos + it.y * sin, v: -it.x * sin + it.y * cos, w: Math.max(0, it.w || 0), h: it.h };
    const list = groups.get(deg) || [];
    list.push(run);
    groups.set(deg, list);
  }
  // Horizontal text first, then other directions by amount of text.
  const order = [...groups.entries()].sort((a, b) => (a[0] === 0 ? -1 : b[0] === 0 ? 1 : b[1].length - a[1].length));
  const out: TextLine[] = [];
  for (const [deg, runs] of order) out.push(...linesForGroup(runs, deg));
  return out;
}

function linesForGroup(runs: Run[], angle: number): TextLine[] {
  const lines = groupRuns(runs);
  const segs: Segment[] = [];
  lines.forEach((l, i) => segs.push(...segmentsOf(l, i)));
  const out: TextLine[] = [];
  for (const block of orderBlocks(segs, 0)) {
    // Rebuild each line from its segments in this block (a line split only at a wide gap, such as
    // a table row, stays whole).
    const byLine = new Map<number, Run[]>();
    for (const sg of block) {
      const list = byLine.get(sg.line);
      if (list) list.push(...sg.runs);
      else byLine.set(sg.line, [...sg.runs]);
    }
    const blockLines = [...byLine].map(([i, rs]) => finishLine({ ...lines[i], runs: rs }, angle));
    blockLines.sort((a, b) => (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2 || a.left - b.left);
    out.push(...blockLines);
  }
  return out;
}

/** Cluster runs into lines by baseline. */
function groupRuns(runs: Run[]): LineAcc[] {
  runs.sort((a, b) => a.v + a.h / 2 - (b.v + b.h / 2) || a.u - b.u);
  const lines: LineAcc[] = [];
  for (const r of runs) {
    const vc = r.v + r.h / 2;
    let best: LineAcc | null = null;
    let bestD = Infinity;
    // Runs are sorted by centre, so only the most recent lines can match.
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 8; i--) {
      const l = lines[i];
      const d = Math.abs(l.vc - vc);
      const small = Math.min(l.h, r.h);
      // Same baseline, or a super/subscript overlapping the line's core by half its height.
      const overlap = Math.min(l.vc + l.h / 2, r.v + r.h) - Math.max(l.vc - l.h / 2, r.v);
      const match = d <= 0.5 * small || (overlap >= 0.5 * small && d <= 0.5 * Math.max(l.h, r.h));
      if (match && d < bestD) {
        best = l;
        bestD = d;
      }
    }
    if (best) {
      // Skip exact duplicates (fake bold drawn twice).
      if (best.runs.some((o) => o.str === r.str && Math.abs(o.u - r.u) < r.h * 0.2 && Math.abs(o.v - r.v) < r.h * 0.2)) continue;
      const wt = Math.max(1, r.str.trim().length);
      best.runs.push(r);
      best.vc = (best.vc * best.weight + vc * wt) / (best.weight + wt);
      best.h = (best.h * best.weight + r.h * wt) / (best.weight + wt);
      best.weight += wt;
    } else lines.push({ runs: [r], vc, h: r.h, weight: Math.max(1, r.str.trim().length) });
  }
  return lines;
}

// ------------------------------------------------------------------ columns

/** A piece of a line between wide gaps. */
interface Segment {
  line: number;
  runs: Run[];
  left: number;
  right: number;
  top: number;
  bottom: number;
  size: number;
}

/** Gap (in font sizes) that can separate two text columns; lines are cut into segments there. */
const GUTTER_GAP = 1;
/** Median segment width (in font sizes) both sides of a gutter need to count as text columns. */
const COLUMN_WIDTH = 6;
const MAX_SEGMENTS = 4000;
const EPS = 0.5;

function segmentsOf(l: LineAcc, line: number): Segment[] {
  const runs = [...l.runs].sort((a, b) => a.u - b.u);
  const out: Segment[] = [];
  let cur: Run[] = [];
  let end = -Infinity;
  const push = () => {
    if (!cur.length) return;
    out.push({
      line,
      runs: cur,
      left: Math.min(...cur.map((r) => r.u)),
      right: Math.max(...cur.map((r) => r.u + r.w)),
      top: Math.min(...cur.map((r) => r.v)),
      bottom: Math.max(...cur.map((r) => r.v + r.h)),
      size: l.h,
    });
  };
  for (const r of runs) {
    if (cur.length && r.u - end >= GUTTER_GAP * l.h) {
      push();
      cur = [];
    }
    cur.push(r);
    end = Math.max(end, r.u + r.w);
  }
  push();
  return out;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** First index in sorted `xs` whose value is >= v. */
function lowerBound(xs: number[], v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (xs[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

interface Gutter {
  a: number;
  b: number;
  left: Segment[];
  right: Segment[];
  span: Segment[];
}

/**
 * The best vertical gutter between two text columns: a band at least GUTTER_GAP wide with column
 * text on both sides. Segments crossing it (titles, full-width lines, figure captions) are allowed
 * and returned as `span`.
 */
function findGutter(segs: Segment[], size: number): Gutter | null {
  const n = segs.length;
  const rights = segs.map((s) => s.right).sort((x, y) => x - y);
  const lefts = segs.map((s) => s.left).sort((x, y) => x - y);
  const cands: { a: number; b: number; score: number }[] = [];
  let prevA = NaN;
  for (const a of rights) {
    if (a === prevA) continue;
    prevA = a;
    const bi = lowerBound(lefts, a + GUTTER_GAP * size);
    if (bi >= n) break;
    const b = lefts[bi];
    const nLeft = lowerBound(rights, a + EPS);
    const nRight = n - lowerBound(lefts, b - EPS);
    if (nLeft < 2 || nRight < 2) continue;
    cands.push({ a, b, score: nLeft + nRight + Math.min(1, (b - a) / (100 * size)) });
  }
  cands.sort((x, y) => y.score - x.score);
  for (const c of cands.slice(0, 6)) {
    const left = segs.filter((s) => s.right <= c.a + EPS);
    const right = segs.filter((s) => s.left >= c.b - EPS);
    const textLike = (side: Segment[]) => median(side.map((s) => s.right - s.left)) >= COLUMN_WIDTH * size;
    if (!textLike(left) || !textLike(right)) continue;
    const span = segs.filter((s) => s.right > c.a + EPS && s.left < c.b - EPS);
    return { a: c.a, b: c.b, left, right, span };
  }
  return null;
}

const vOverlap = (p: Segment, q: Segment) => Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) >= 0.5 * Math.min(p.bottom - p.top, q.bottom - q.top);

/** Split segments into blocks in reading order: columns left to right, full-width parts in between. */
function orderBlocks(segs: Segment[], depth: number): Segment[][] {
  if (segs.length < 4 || segs.length > MAX_SEGMENTS || depth > 8) return [segs];
  const size = median(segs.map((s) => s.size)) || 1;
  const g = findGutter(segs, size);
  if (!g) return [segs];
  const side = new Map<Segment, 'l' | 'r' | 's'>();
  for (const s of g.left) side.set(s, 'l');
  for (const s of g.right) side.set(s, 'r');
  for (const s of g.span) side.set(s, 's');
  // Small items inside the gutter beside column text (e.g. a marker) belong to the nearer column.
  const cols = [...g.left, ...g.right];
  for (const s of g.span) {
    if (s.left >= g.a - EPS && s.right <= g.b + EPS && cols.some((c) => vOverlap(c, s))) side.set(s, (s.left + s.right) / 2 < (g.a + g.b) / 2 ? 'l' : 'r');
  }
  // Column text on the same row as a full-width segment stays with that row.
  const spans = segs.filter((s) => side.get(s) === 's');
  if (spans.length) for (const s of cols) if (side.get(s) !== 's' && spans.some((p) => vOverlap(p, s))) side.set(s, 's');
  // Zones from top to bottom: runs of full-width segments, and column parts between them.
  const sorted = [...segs].sort((p, q) => p.top - q.top || p.left - q.left);
  const zones: { span: boolean; segs: Segment[] }[] = [];
  for (const s of sorted) {
    const span = side.get(s) === 's';
    const z = zones[zones.length - 1];
    if (z && z.span === span) z.segs.push(s);
    else zones.push({ span, segs: [s] });
  }
  const out: Segment[][] = [];
  for (const z of zones) {
    if (z.span) {
      out.push(z.segs);
      continue;
    }
    const l = z.segs.filter((s) => side.get(s) === 'l');
    const r = z.segs.filter((s) => side.get(s) === 'r');
    if (l.length && r.length && (l.length > 1 || r.length > 1)) out.push(...orderBlocks(l, depth + 1), ...orderBlocks(r, depth + 1));
    else if (l.length && r.length) out.push(z.segs); // one row: keep it as one line
    else out.push(...(z.segs.length < segs.length ? orderBlocks(z.segs, depth + 1) : [z.segs]));
  }
  return out;
}

function finishLine(l: LineAcc, angle: number): TextLine {
  const runs = l.runs.sort((a, b) => a.u - b.u);
  let text = '';
  let tabbed = false;
  let prev: Run | null = null;
  for (const r of runs) {
    if (prev) {
      const size = Math.min(prev.h, r.h);
      const gap = r.u - (prev.u + prev.w);
      const hasSpace = /\s$/.test(text) || /^\s/.test(r.str);
      if (gap > TAB_GAP * size) {
        text = text.replace(/\s+$/, '') + '\t';
        tabbed = true;
      } else if (!hasSpace && gap > SPACE_GAP * size) text += ' ';
    }
    text += r.str;
    prev = r;
  }
  const sizes = runs.map((r) => ({ h: r.h, n: r.str.length }));
  return {
    text: text.replace(/[  ]+\t/g, '\t').replace(/\t[ \u00a0]+/g, '\t').replace(/[  ]{2,}/g, ' ').trim(),
    left: Math.min(...runs.map((r) => r.u)),
    right: Math.max(...runs.map((r) => r.u + r.w)),
    top: Math.min(...runs.map((r) => r.v)),
    bottom: Math.max(...runs.map((r) => r.v + r.h)),
    size: dominantSize(sizes),
    angle,
    tabbed,
  };
}

/** Most common size weighted by character count (rounded to 0.5 pt). */
export function dominantSize(list: { h: number; n: number }[]): number {
  const m = new Map<number, number>();
  for (const s of list) {
    const k = Math.round(s.h * 2) / 2;
    m.set(k, (m.get(k) || 0) + Math.max(1, s.n));
  }
  let best = 0;
  let bestN = -1;
  for (const [k, n] of m) if (n > bestN || (n === bestN && k > best)) (best = k), (bestN = n);
  return best;
}

const BULLET = /^([•◦▪▫‣∙·●○■□–—*-]\s|\(?\d{1,3}[.)]\s|\(?[a-zA-Z][.)]\s|[ivxIVX]{1,4}[.)]\s)/;

/** Group reading-order lines into paragraphs. */
export function buildParagraphs(lines: TextLine[]): TextParagraph[] {
  const out: TextParagraph[] = [];
  // Typical baseline-to-baseline distance relative to font size, from consecutive lines of equal size.
  const ratios: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1];
    const b = lines[i];
    if (a.angle !== b.angle || Math.abs(a.size - b.size) > 0.15 * a.size) continue;
    const pitch = b.top - a.top;
    if (pitch > 0) ratios.push(pitch / a.size);
  }
  ratios.sort((x, y) => x - y);
  const typical = ratios.length ? ratios[Math.floor(ratios.length * 0.35)] : 1.2;
  const pitchLimit = Math.max(1.05, Math.min(2.6, typical)) * 1.3;

  let cur = null as TextParagraph | null;
  let blockLeft = 0;
  let blockRight = 0;
  for (const line of lines) {
    const prev: TextLine | null = cur ? cur.lines[cur.lines.length - 1] : null;
    let split = !prev;
    if (prev && cur) {
      const size = Math.max(prev.size, line.size);
      const pitch = line.top - prev.top;
      if (line.angle !== prev.angle) split = true;
      else if (Math.abs(line.size - prev.size) > 0.15 * Math.min(line.size, prev.size)) split = true;
      else if (pitch <= 0 || pitch > pitchLimit * prev.size) split = true;
      else if (line.right < blockLeft || line.left > blockRight) split = true; // another column
      else if (line.tabbed || prev.tabbed) split = true;
      else if (BULLET.test(line.text)) split = true;
      else if (line.left > blockLeft + 1.2 * size && cur.lines.length > 0 && prev.left <= blockLeft + 0.5 * size) split = true; // first-line indent
      else if (/[.!?:]["”’)]?$/.test(prev.text) && prev.right < blockRight - 4 * size) split = true; // short last line
    }
    if (split) {
      cur = { text: line.text, size: line.size, angle: line.angle, lines: [line] };
      out.push(cur);
      blockLeft = line.left;
      blockRight = line.right;
    } else if (cur) {
      cur.text = joinLines(cur.text, line.text);
      cur.lines.push(line);
      blockLeft = Math.min(blockLeft, line.left);
      blockRight = Math.max(blockRight, line.right);
    }
  }
  for (const p of out) p.size = dominantSize(p.lines.map((l) => ({ h: l.size, n: l.text.length })));
  return out;
}

/** Join two lines of a paragraph, removing end-of-line hyphenation. */
export function joinLines(a: string, b: string): string {
  if (/\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b;
  return `${a} ${b}`;
}

/** Plain text for one page: lines in reading order, a blank line between paragraphs. */
export function pageText(items: TextItem[]): string {
  const paras = buildParagraphs(buildLines(items));
  return paras.map((p) => p.lines.map((l) => l.text).join('\n')).join('\n\n');
}

/** Whole-document text with page separators. */
export function documentText(pages: TextItem[][]): string {
  return pages.map((items, i) => `--- Page ${i + 1} ---\n${pageText(items)}`.trimEnd()).join('\n\n') + '\n';
}

/** Body font size of a document: most common size weighted by characters. */
export function bodySize(paragraphs: TextParagraph[]): number {
  const s = dominantSize(paragraphs.flatMap((p) => p.lines.map((l) => ({ h: l.size, n: l.text.length }))));
  return s || 11;
}

/** Heading level for a paragraph (0 = body text). */
export function headingLevel(p: { text: string; size: number }, body: number): 0 | 1 | 2 | 3 {
  const len = p.text.length;
  if (!len || len > 200 || /\t/.test(p.text)) return 0;
  const r = p.size / body;
  if (r >= 1.6) return 1;
  if (r >= 1.3) return 2;
  if (r >= 1.12 && len <= 120 && !/[.,;]$/.test(p.text)) return 3;
  return 0;
}
