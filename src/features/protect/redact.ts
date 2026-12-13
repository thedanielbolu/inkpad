/**
 * Redaction: the 'redact' object type, the Mark for Redaction tool (Shift+R), Apply Redactions and
 * the export hooks that make redaction real.
 *
 * Model: `{type:'redact', rects, color, overlayText?, state:'marked'|'applied', text?, area?}`.
 *  - marked: red outline + light red fill; hovering previews the overlay. Saved as a /Redact
 *    annotation (a proposal other apps understand), never burned in.
 *  - applied: solid overlay (+ auto-fitted overlay text), locked. On export every page holding an
 *    applied redaction is rasterised (pageMode), the overlays are painted into the page image at the
 *    raster scale (rasterPaint), and the protect-clean finalizeDoc hook blanks the replaced original
 *    page objects and drops everything unreachable, so the underlying text, images and vectors are gone
 *    from the file. The object's own export() draws nothing on raster pages unless an object below it
 *    (drawn after the page image) must be covered, so overlays are never drawn twice.
 *  - Editor objects are written as they are on top of the page image, so applying also deals with
 *    the objects under the marks being applied: completely hidden ones are removed, partly hidden
 *    images get the covered pixels painted over, edited text loses its replacement text, and other
 *    partly hidden objects are removed (a box drawn over live text would leave it in the file).
 *    Objects moved or edited under applied redactions afterwards get the same treatment before any
 *    file is written (beforeExport), so a box is never the only thing hiding live content.
 */
import { PDFString } from 'pdf-lib';
import type { App } from '../../core/app';
import { FONT_CSS, type ExportCtx, type ExportOptions } from '../../core/export';
import type { MenuItem, ObjectType, Tool, ToolEvent } from '../../core/registry';
import type { Obj, Page, Rect } from '../../core/types';
import { uid } from '../../core/util';
import { commonEntries, formXObject, localMapper, num, pdfText, rgb01, rgOp } from '../comments/annot';
import { cleanRects, contrastColor, coveredBy, fitOverlay, hitRects, intersects, padTextRect, pixelBox, sanitizeColor, unionOf } from './geom';

export const REDACT = 'redact';
export const MARK_TOOL = 'protect-redact';
export const MARK_RED = '#e5484d';
export const OVERLAY_COLORS = ['#000000', '#3a3a3a', '#7f7f7f', '#ffffff', '#e5484d', '#2a4dff'];

export interface RedactObj extends Obj {
  rects: Rect[];
  color: string;
  overlayText?: string;
  state: 'marked' | 'applied';
  /** Marked text (editor only, for descriptions; dropped when applied and never exported). */
  text?: string;
  area?: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let theApp: App | null = null;

export const isRedact = (o: Obj | undefined | null): o is RedactObj => !!o && o.type === REDACT && Array.isArray(o.rects);
export const isApplied = (o: Obj) => isRedact(o) && o.state === 'applied';
export const isMarked = (o: Obj) => isRedact(o) && o.state !== 'applied';

function rectsOf(o: Obj): Rect[] {
  return cleanRects(Array.isArray(o.rects) ? o.rects : []);
}

/** Every unapplied mark, optionally limited to some pages. */
export function markedObjs(app: App, pageIds?: string[]): { page: Page; obj: RedactObj }[] {
  const only = pageIds ? new Set(pageIds) : null;
  const out: { page: Page; obj: RedactObj }[] = [];
  for (const page of app.store.pages) {
    if (only && !only.has(page.id)) continue;
    for (const o of page.objs) if (isMarked(o)) out.push({ page, obj: o as RedactObj });
  }
  return out;
}

export function pageHasApplied(page: Page) {
  return page.objs.some(isApplied);
}

function markToolActive() {
  return !!theApp && theApp.activeTool === MARK_TOOL;
}

function toolColor(app: App) {
  return sanitizeColor(app.toolProp(MARK_TOOL, 'color'), '#000000');
}
function toolText(app: App) {
  const t = app.toolProp<string>(MARK_TOOL, 'overlayText', '');
  return typeof t === 'string' ? t.slice(0, 200) : '';
}

export interface NewMark {
  pageId: string;
  rects: Rect[];
  text?: string;
  area?: boolean;
}

/** Create marks (one undo step). Returns the new objects. */
export function createMarks(app: App, marks: NewMark[], label = 'Mark for redaction'): RedactObj[] {
  const color = toolColor(app);
  const overlayText = toolText(app);
  const now = Date.now();
  const made: { pageId: string; o: RedactObj }[] = [];
  for (const m of marks) {
    const page = app.store.page(m.pageId);
    const rects = cleanRects(m.rects);
    if (!page || !rects.length) continue;
    const u = unionOf(rects);
    made.push({
      pageId: m.pageId,
      o: {
        id: uid('o'), type: REDACT, ...u, rects, color, overlayText: overlayText || undefined, state: 'marked',
        text: m.text ? m.text.replace(/\s+/g, ' ').trim().slice(0, 300) : undefined, area: m.area || undefined,
        author: app.author(), created: now, modified: now,
      },
    });
  }
  if (!made.length) return [];
  const pages = [...new Set(made.map((m) => m.pageId))];
  app.store.transact(label, (s) => {
    for (const m of made) s.pages.find((p) => p.id === m.pageId)?.objs.push(m.o);
  }, { pages });
  return made.map((m) => m.o);
}

/** Mark the current text selection. Returns how many marks were made. */
export function markSelection(app: App): number {
  const groups = app.viewer?.textSelectionRects() || [];
  const marks: NewMark[] = [];
  for (const g of groups) {
    const page = app.store.page(g.pageId);
    if (!page) continue;
    marks.push({ pageId: g.pageId, rects: g.rects.map((r) => padTextRect(r, page)), text: g.text });
  }
  window.getSelection()?.removeAllRanges();
  return createMarks(app, marks).length;
}

function areaDrag(e: ToolEvent) {
  const { app, pv } = e;
  const s = () => app.viewer.scale;
  const x0 = Math.max(0, Math.min(pv.page.w, e.x)), y0 = Math.max(0, Math.min(pv.page.h, e.y));
  const box = document.createElement('div');
  box.className = 'protect-preview';
  let shown = false;
  const rectTo = (x: number, y: number): Rect => {
    const cx = Math.max(0, Math.min(pv.page.w, x)), cy = Math.max(0, Math.min(pv.page.h, y));
    return { x: Math.min(x0, cx), y: Math.min(y0, cy), w: Math.abs(cx - x0), h: Math.abs(cy - y0) };
  };
  e.drag((x, y) => {
    const r = rectTo(x, y);
    if (!shown && (r.w + r.h) * s() < 4) return;
    if (!shown) pv.objLayer.append(box), (shown = true);
    Object.assign(box.style, { left: `${r.x * s()}px`, top: `${r.y * s()}px`, width: `${r.w * s()}px`, height: `${r.h * s()}px` });
  }, (x, y) => {
    box.remove();
    const r = rectTo(x, y);
    if (!shown || r.w < 2 || r.h < 2) return;
    createMarks(app, [{ pageId: pv.page.id, rects: [r], area: true }], 'Mark area for redaction');
  });
}

export const markTool: Tool = {
  id: MARK_TOOL,
  mode: 'protect',
  label: 'Mark for Redaction',
  icon: '',
  order: 10,
  shortcut: 'Shift+R',
  textSelect: true,
  sticky: true,
  cursor: 'crosshair',
  hint: 'Drag across text to mark it for redaction, or drag a box around any area (images, drawings, scans). Marks are removed for good when you apply redactions and save.',
  props: [
    { key: 'color', label: 'Overlay color', kind: 'color', options: OVERLAY_COLORS.map((c) => ({ value: c, label: c })), default: '#000000' },
    { key: 'overlayText', label: 'Overlay text', kind: 'text', default: '' },
  ],
  activate(app) {
    // Text selected before choosing the tool is marked right away (like Acrobat).
    if (app.store.isOpen) {
      const n = markSelection(app);
      if (n) app.ui.toast(`Marked ${n === 1 ? 'the selection' : `${n} selections`} for redaction`, { ms: 1800 });
    }
  },
  pointerDown(e) {
    const target = e.ev.target as HTMLElement | null;
    const onText = !!target && e.pv.textLayer.contains(target) && target !== e.pv.textLayer && !target.classList.contains('endOfContent');
    if (onText && !e.hit) {
      // Native text selection runs; mark it on release.
      const up = () => {
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        setTimeout(() => markSelection(e.app), 0);
      };
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
      return false;
    }
    areaDrag(e);
    return true;
  },
};

// ------------------------------------------------------------------ editor rendering

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function describeRedact(o: Obj): string {
  const applied = o.state === 'applied';
  const what = o.text ? `“${String(o.text).slice(0, 60)}${String(o.text).length > 60 ? '…' : ''}”` : o.area ? 'area' : 'text';
  return `${applied ? 'Applied redaction' : 'Redaction mark'}: ${what}`;
}

function renderRedact(o: RedactObj, el: HTMLElement) {
  const applied = o.state === 'applied';
  const color = sanitizeColor(o.color, '#000000');
  const rects = rectsOf(o);
  el.classList.add('protect-redact', applied ? 'protect-applied' : 'protect-marked');
  const w = Math.max(0.01, o.w), hgt = Math.max(0.01, o.h);
  const root = svg('svg', { viewBox: `0 0 ${w} ${hgt}`, width: '100%', height: '100%', preserveAspectRatio: 'none', class: 'protect-svg', 'aria-hidden': 'true' });
  root.style.setProperty('--protect-overlay', color);
  const text = (o.overlayText || '').trim();
  for (const r of rects) {
    const g = svg('g', {});
    g.append(svg('rect', { class: 'protect-r', x: r.x - o.x, y: r.y - o.y, width: r.w, height: r.h }));
    const fit = text ? fitOverlay(text, r) : null;
    if (fit) {
      const t = svg('text', {
        class: 'protect-t', x: fit.cx - o.x, y: fit.baseline - o.y, 'font-size': fit.size, 'text-anchor': 'middle',
        'font-family': FONT_CSS.helvetica, fill: contrastColor(color),
      });
      t.textContent = text;
      g.append(t);
    }
    root.append(g);
  }
  el.append(root);
  el.setAttribute('role', 'img');
  const label = describeRedact(o);
  el.setAttribute('aria-label', label);
  el.title = applied ? `${label}\nRemoved from the file when you save.` : `${label}\nApply redactions to remove it.`;
}

// ------------------------------------------------------------------ export

/** Draw the overlay (and its text) as vector content. */
async function drawOverlayVector(o: RedactObj, ctx: ExportCtx) {
  const color = sanitizeColor(o.color, '#000000');
  const text = (o.overlayText || '').trim();
  for (const r of rectsOf(o)) {
    ctx.drawRect(r.x, r.y, r.w, r.h, { fill: color, stroke: null });
    const fit = text ? fitOverlay(text, r) : null;
    if (!fit) continue;
    try {
      const font = await ctx.font('helvetica');
      const width = font.widthOfTextAtSize(text, fit.size);
      const b = ctx.toPdf(fit.cx - width / 2, fit.baseline);
      ctx.pdfPage.drawText(text, { x: b.x, y: b.y, size: fit.size, font, color: ctx.color(contrastColor(color)), rotate: ctx.rotate });
    } catch {
      /* characters the standard font cannot encode: overlay without text */
    }
  }
}

/** A /Redact annotation (marked, not applied): QuadPoints per rect, overlay colour and text. */
function emitRedactAnnot(o: RedactObj, ctx: ExportCtx) {
  const rects = rectsOf(o);
  if (!rects.length) return;
  const u = unionOf(rects);
  const pad = 1;
  const box = { x: u.x - pad, y: u.y - pad, w: u.w + 2 * pad, h: u.h + 2 * pad };
  const map = localMapper(box);
  const ops = [rgOp(MARK_RED, true), '1 w'];
  for (const r of rects) {
    const [lx, ly] = map(r.x, r.y + r.h);
    ops.push(`${num(lx)} ${num(ly)} ${num(r.w)} ${num(r.h)} re S`);
  }
  const { ref } = formXObject(ctx, ops.join('\n'), box, {});
  const quads = rects.flatMap((r) => ctx.pointsToPdf([[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]));
  const entries: Record<string, any> = { ...commonEntries(o, MARK_RED, o.comment ? String(o.comment) : '') };
  delete entries.F; // proposals are not printed
  const dict: Record<string, any> = {
    ...entries,
    Subtype: 'Redact',
    Rect: ctx.rectToPdf(box.x, box.y, box.w, box.h),
    QuadPoints: quads,
    IC: rgb01(sanitizeColor(o.color, '#000000')),
    Q: 1,
    Repeat: false,
    AP: { N: ref },
  };
  const text = (o.overlayText || '').trim();
  if (text) {
    dict.OverlayText = pdfText(text);
    dict.DA = PDFString.of(`/Helv 0 Tf ${rgb01(contrastColor(o.color)).map(num).join(' ')} rg`);
  }
  ctx.addAnnotation(dict);
}

async function exportRedact(o: RedactObj, ctx: ExportCtx) {
  if (o.state === 'applied') {
    if (ctx.mode === 'raster') {
      // Already painted into the page image. Objects below this one are drawn after the image, so
      // cover any that reach under the overlay (keeps the saved page identical to the editor).
      const idx = ctx.page.objs.findIndex((x) => x.id === o.id);
      const rects = rectsOf(o);
      const below = ctx.page.objs.slice(0, Math.max(0, idx)).some((x) => !isRedact(x) && rects.some((r) => intersects(r, x)));
      if (!below) return;
    } else {
      console.warn('[inkpad] applied redaction on a vector page; drawing the overlay only');
    }
    await drawOverlayVector(o, ctx);
    return;
  }
  // Marked: keep as a reviewable /Redact annotation; never printed or flattened.
  if (ctx.opts.purpose === 'print' || ctx.opts.flattenAnnotations) return;
  emitRedactAnnot(o, ctx);
}

/** rasterPaint hook: paint applied overlays into the page image at the raster scale. */
export function paintRedactions(page: Page, c: CanvasRenderingContext2D, scale: number) {
  for (const o of page.objs) {
    if (!isApplied(o)) continue;
    const r = o as RedactObj;
    const color = sanitizeColor(r.color, '#000000');
    const text = (r.overlayText || '').trim();
    for (const rect of rectsOf(r)) {
      const b = pixelBox(rect, scale);
      c.save();
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = color;
      c.fillRect(b.x, b.y, b.w, b.h);
      const fit = text ? fitOverlay(text, rect) : null;
      if (fit) {
        c.beginPath();
        c.rect(b.x, b.y, b.w, b.h);
        c.clip();
        c.fillStyle = contrastColor(color);
        c.font = `${fit.size * scale}px ${FONT_CSS.helvetica}`;
        c.textAlign = 'center';
        c.textBaseline = 'alphabetic';
        c.fillText(text, fit.cx * scale, fit.baseline * scale);
      }
      c.restore();
    }
  }
}

// ------------------------------------------------------------------ apply

interface Reach {
  obj: Obj;
  /** The applied marks' rects that reach into the object, with their overlay colours. */
  rects: { r: Rect; color: string }[];
}

/** True when `r` overlaps `o` by more than a hairline (padded text marks touch neighbouring lines). */
function reaches(r: Rect, o: Rect, eps = 0.5): boolean {
  const ox = Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x);
  const oy = Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y);
  const enough = (ov: number, size: number) => (size > 0 ? ov > Math.min(eps, size / 2) : ov >= 0);
  return enough(ox, o.w) && enough(oy, o.h);
}

/**
 * Objects below marks (lower z-order) that the marks reach. `only` limits the marks to the ones being
 * applied (default: every unapplied mark); `pick` chooses the marks instead (e.g. applied ones).
 * Objects the marks cover completely are `hidden`; the others they reach are `partial`.
 */
function underMarks(page: Page, only?: Set<string>, pick: (m: Obj) => boolean = isMarked): { hidden: Reach[]; partial: Reach[] } {
  const hidden: Reach[] = [];
  const partial: Reach[] = [];
  page.objs.forEach((o, i) => {
    if (isRedact(o)) return;
    const marks = page.objs.slice(i + 1).filter((m) => pick(m) && (!only || only.has(m.id))) as RedactObj[];
    const rects = marks.flatMap((m) => rectsOf(m).map((r) => ({ r, color: sanitizeColor(m.color, '#000000') })));
    if (!rects.length) return;
    if (coveredBy(o, rects.map((x) => x.r))) hidden.push({ obj: o, rects: rects.filter((x) => reaches(x.r, o)) });
    else {
      const hit = rects.filter((x) => reaches(x.r, o));
      if (hit.length) partial.push({ obj: o, rects: hit });
    }
  });
  return { hidden, partial };
}

/** Objects below marks that they hide completely: removed when applying. */
function hiddenUnderMarks(page: Page, only?: Set<string>): Obj[] {
  return underMarks(page, only).hidden.map((x) => x.obj);
}

/** What an image looked like when the applied redactions over it were painted into its pixels. */
function burnSig(o: Obj): string {
  return [o.asset, o.x, o.y, o.w, o.h, quarterTurn(o.rotation)].map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : String(v))).join('|');
}

/**
 * Objects under a redaction that leave nothing of the hidden part in the file: white-out boxes, edited
 * lines whose replacement text was deleted (only their cover is drawn) and, once applied redactions
 * have been painted into them, images that were not moved, resized or replaced since.
 */
function isInert(o: Obj, burnt: boolean): boolean {
  if (o.type === 'whiteout') return true;
  if (o.type === 'textedit' && o.cover && !String(o.text ?? '').trim()) return true;
  return burnt && o.type === 'image' && typeof o.redactBurn === 'string' && o.redactBurn === burnSig(o);
}

/**
 * What applying does to an object partly under a mark. Objects are written into the saved page as
 * they are (only the page itself becomes an image), so a box drawn on top would leave the hidden part
 * in the file. Images get the covered pixels painted over; edited text keeps its cover but loses its
 * replacement text; white-out boxes hold nothing and stay; everything else is removed.
 */
function partialTreatment(o: Obj): 'burn' | 'blank' | 'keep' | 'remove' {
  if (o.type === 'image' && typeof o.asset === 'string') return 'burn';
  if (o.type === 'textedit' && o.cover) return 'blank';
  if (o.type === 'whiteout') return 'keep';
  return 'remove';
}

/** Quarter-turn rotation of an image object (as the edit feature stores it). */
function quarterTurn(v: unknown): 0 | 90 | 180 | 270 {
  const n = (((Math.round(Number(v) / 90) * 90) % 360) + 360) % 360;
  return n === 90 || n === 180 || n === 270 ? n : 0;
}

/**
 * Paint the parts of an image object under `rects` (page coordinates) into its pixels. Returns the new
 * asset id, or null when the image could not be redrawn.
 */
async function burnImage(app: App, o: Obj, rects: Reach['rects']): Promise<string | null> {
  const a = app.store.asset(o.asset);
  if (!a || !(o.w > 0) || !(o.h > 0)) return null;
  try {
    const img = new Image();
    img.src = a.url;
    await img.decode();
    const cw = img.naturalWidth || a.w, ch = img.naturalHeight || a.h;
    if (!cw || !ch) return null;
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const c = canvas.getContext('2d');
    if (!c) return null;
    c.drawImage(img, 0, 0, cw, ch);
    // The image fills the box, turned clockwise by `rot` about its centre.
    const rot = quarterTurn(o.rotation);
    const iw = rot % 180 ? o.h : o.w, ih = rot % 180 ? o.w : o.h;
    const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
    const toImage = (px: number, py: number): [number, number] => {
      const dx = px - cx, dy = py - cy;
      const [x, y] = rot === 90 ? [dy, -dx] : rot === 180 ? [-dx, -dy] : rot === 270 ? [-dy, dx] : [dx, dy];
      return [((x + iw / 2) * cw) / iw, ((y + ih / 2) * ch) / ih];
    };
    for (const { r, color } of rects) {
      const x1 = Math.max(r.x, o.x), y1 = Math.max(r.y, o.y), x2 = Math.min(r.x + r.w, o.x + o.w), y2 = Math.min(r.y + r.h, o.y + o.h);
      if (x2 <= x1 || y2 <= y1) continue;
      const [ax, ay] = toImage(x1, y1);
      const [bx, by] = toImage(x2, y2);
      const left = Math.max(0, Math.floor(Math.min(ax, bx)) - 1), top = Math.max(0, Math.floor(Math.min(ay, by)) - 1);
      const right = Math.min(cw, Math.ceil(Math.max(ax, bx)) + 1), bottom = Math.min(ch, Math.ceil(Math.max(ay, by)) + 1);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = color;
      c.fillRect(left, top, right - left, bottom - top);
    }
    const mime = a.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const url = canvas.toDataURL(mime, 0.92);
    canvas.width = canvas.height = 0;
    if (!url.startsWith(`data:${mime}`)) return null;
    return app.store.addAsset({ mime, url, w: cw, h: ch }).id;
  } catch (err) {
    console.warn('[inkpad] could not redact inside an image; removing it instead', err);
    return null;
  }
}

function describeList(app: App, objs: Obj[]): string {
  const counts = new Map<string, number>();
  for (const o of objs) {
    const label = app.registry.objectTypes.get(o.type)?.label || 'Item';
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts].map(([l, n]) => (n > 1 ? `${l} (${n})` : l)).join(', ');
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What happens to the objects under some redactions. */
interface Plan {
  hidden: Obj[];
  burn: Reach[];
  blank: Reach[];
  remove: Reach[];
}

/**
 * Plan for the objects under the marks `pick` chooses (limited to `only`) on `pageIds`. `burnt`: the
 * marks were applied before, so images already painted for them are left alone.
 */
function planUnder(app: App, pageIds: string[], only: Set<string> | undefined, pick: (m: Obj) => boolean, burnt: boolean): Plan {
  const plan: Plan = { hidden: [], burn: [], blank: [], remove: [] };
  for (const id of pageIds) {
    const page = app.store.page(id);
    if (!page) continue;
    const r = underMarks(page, only, pick);
    for (const x of r.hidden) {
      if (isInert(x.obj, burnt)) continue;
      // An edited line keeps its cover where that reaches past the marks: without it the original
      // line (part of the page image) would show again.
      const cover = x.obj.type === 'textedit' ? (x.obj.cover as Rect | undefined) : undefined;
      if (cover && !coveredBy(cover, x.rects.map((y) => y.r))) plan.blank.push(x);
      else plan.hidden.push(x.obj);
    }
    for (const p of r.partial) {
      if (isInert(p.obj, burnt)) continue;
      const t = partialTreatment(p.obj);
      if (t !== 'keep') plan[t].push(p);
    }
  }
  return plan;
}

/**
 * Carry out a plan in one undo step: images get the covered pixels painted over (one that cannot be
 * redrawn is removed instead), edited lines lose their text, hidden and other reached objects are
 * removed. `also` makes further changes in the same step. Returns the plan as carried out.
 */
async function carryOut(app: App, pageIds: string[], plan: Plan, label: string, also?: (x: Obj, now: number) => void): Promise<Plan> {
  const remove = [...plan.remove];
  const burnt = new Map<string, string>();
  for (const p of plan.burn) {
    const asset = await burnImage(app, p.obj, p.rects);
    if (asset) burnt.set(p.obj.id, asset);
    else remove.push(p);
  }
  const drop = new Set([...plan.hidden, ...remove.map((p) => p.obj)].map((x) => x.id));
  const blankIds = new Set(plan.blank.map((p) => p.obj.id));
  const now = Date.now();
  app.store.transact(label, (s) => {
    for (const p of s.pages) {
      if (!pageIds.includes(p.id)) continue;
      p.objs = p.objs.filter((x) => !drop.has(x.id));
      for (const x of p.objs) {
        if (burnt.has(x.id)) {
          x.asset = burnt.get(x.id);
          x.redactBurn = burnSig(x);
          x.modified = now;
        } else if (blankIds.has(x.id)) {
          x.text = '';
          x.modified = now;
        } else also?.(x, now);
      }
    }
  }, { pages: pageIds });
  if (drop.size) app.store.select(app.store.selection.filter((id) => !drop.has(id)));
  return { hidden: plan.hidden, burn: plan.burn.filter((p) => burnt.has(p.obj.id)), blank: plan.blank, remove };
}

/** Turn marks into applied redactions (one undo step). `ids` limits it to some marks. */
export async function applyRedactions(app: App, o: { confirm?: boolean; ids?: string[] } = {}): Promise<boolean> {
  if (!app.store.isOpen) return false;
  let marks = markedObjs(app);
  if (o.ids) {
    const want = new Set(o.ids);
    marks = marks.filter((m) => want.has(m.obj.id));
  }
  if (!marks.length) {
    app.ui.toast('There are no redaction marks to apply. Mark text or areas first (Shift+R) or use Find & Redact.', { kind: 'info' });
    return false;
  }
  const ids = new Set(marks.map((m) => m.obj.id));
  const pageIds = [...new Set(marks.map((m) => m.page.id))];
  // Only the marks being applied count: objects under marks that stay proposals are left alone.
  const plan = planUnder(app, pageIds, ids, isMarked, false);
  const { hidden, burn, blank, remove } = plan;
  if (o.confirm !== false) {
    const n = marks.length;
    const lines = [
      `${n} marked area${n === 1 ? '' : 's'} on ${pageIds.length} page${pageIds.length === 1 ? '' : 's'} will be blacked out. When you save, the text, images and drawings under them are permanently removed from the file and those pages are stored as images.`,
      hidden.length ? `${plural(hidden.length, 'item')} completely hidden under the marks will also be removed.` : '',
      remove.length ? `${plural(remove.length, 'item')} partly under the marks will also be removed, because the hidden part cannot be cut out of ${remove.length === 1 ? 'it' : 'them'}: ${describeList(app, remove.map((p) => p.obj))}.` : '',
      blank.length ? `The replacement text of ${plural(blank.length, 'edited line')} partly under the marks will be deleted.` : '',
      burn.length ? `The covered part of ${plural(burn.length, 'image')} will be blacked out in the image itself.` : '',
      'You can still undo until you save.',
    ].filter(Boolean);
    const body = document.createElement('div');
    for (const l of lines) body.append(Object.assign(document.createElement('p'), { textContent: l }));
    const d = app.ui.dialog({
      title: n === 1 ? 'Apply redaction?' : `Apply ${n} redactions?`,
      body,
      actions: [{ label: 'Cancel', value: 'no' }, { label: 'Apply', primary: true, danger: true, value: 'yes' }],
    });
    if ((await d.result) !== 'yes') return false;
  }
  const done = await carryOut(app, pageIds, plan, marks.length === 1 ? 'Apply redaction' : 'Apply redactions', (x, now) => {
    if (!ids.has(x.id)) return;
    x.state = 'applied';
    x.locked = true;
    delete x.text;
    x.modified = now;
  });
  const partlyRemoved = done.remove.length + done.blank.length;
  if (o.confirm === false && partlyRemoved) {
    app.ui.toast(`${plural(partlyRemoved, 'item')} partly under the redactions ${partlyRemoved === 1 ? 'was' : 'were'} removed so no hidden part stays in the file.`, { kind: 'info', ms: 7000 });
  }
  return true;
}

/**
 * Before a file is written: objects moved, resized or edited under applied redactions after they were
 * applied would be written as they are under a box drawn on top. Give them the same treatment as
 * applying does (one undo step) and say so. Returns how many objects changed.
 */
export async function secureAppliedRedactions(app: App, pageIds?: string[]): Promise<number> {
  const pages = (pageIds ? pageIds.map((id) => app.store.page(id)) : app.store.pages).filter((p): p is Page => !!p && pageHasApplied(p));
  if (!pages.length) return 0;
  const ids = pages.map((p) => p.id);
  const plan = planUnder(app, ids, undefined, isApplied, true);
  const n = plan.hidden.length + plan.burn.length + plan.blank.length + plan.remove.length;
  if (!n) return 0;
  const done = await carryOut(app, ids, plan, 'Secure redacted areas');
  const changed = done.hidden.length + done.burn.length + done.blank.length + done.remove.length;
  app.ui.toast(`${plural(changed, 'item')} under applied redactions changed after the redaction was applied, so the covered part was removed again before writing the file.`, { kind: 'info', ms: 9000 });
  return changed;
}

// ------------------------------------------------------------------ object type & hooks

export const redactType: ObjectType<RedactObj> = {
  type: REDACT,
  label: 'Redaction',
  props: [
    { key: 'color', label: 'Overlay color', kind: 'color', options: OVERLAY_COLORS.map((c) => ({ value: c, label: c })), when: (o: Obj) => o.state !== 'applied' },
    { key: 'overlayText', label: 'Overlay text', kind: 'text', when: (o: Obj) => o.state !== 'applied' },
  ],
  describe: (o) => describeRedact(o),
  hitTest(o, x, y) {
    if (markToolActive()) return false;
    return hitRects(rectsOf(o), x, y);
  },
  render(o, el) {
    renderRedact(o, el);
  },
  export: (o, ctx) => exportRedact(o, ctx),
  contextItems(o, app): MenuItem[] {
    if (o.state === 'applied') return [];
    return [
      { label: 'Apply This Redaction…', run: () => void applyRedactions(app, { ids: [o.id] }) },
      { label: 'Apply All Redactions…', run: () => void app.run('redact-apply') },
    ];
  },
};

/** Unapplied marks on save: offer to apply them first. Runs once per export (opts flag). */
async function checkMarksBeforeSave(opts: ExportOptions, app: App) {
  if (opts.__protectCancelled) throw new Error('Save cancelled — redaction marks were not applied');
  if (opts.purpose !== 'save' || opts.__protectMarksChecked) return;
  opts.__protectMarksChecked = true;
  const marks = markedObjs(app, opts.pageIds);
  if (!marks.length) return;
  const n = marks.length;
  const body = document.createElement('p');
  body.textContent = `This document has ${n} redaction mark${n === 1 ? '' : 's'} that ${n === 1 ? 'has' : 'have'} not been applied. Until you apply them, the marked content stays in the saved file (the marks are saved as reviewable redaction annotations).`;
  const d = app.ui.dialog({
    title: 'Apply redactions before saving?',
    body,
    actions: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Save Without Applying', value: 'keep' },
      { label: 'Apply and Save', value: 'apply', primary: true, danger: true },
    ],
    dismissValue: 'cancel',
  });
  // The save progress overlay appears after this dialog; keep the question on top.
  d.el.parentElement?.classList.add('protect-over-progress');
  const r = await d.result;
  if (r === 'apply') await applyRedactions(app, { confirm: false });
  else if (r !== 'keep') {
    opts.__protectCancelled = true;
    throw new Error('Save cancelled — redaction marks were not applied');
  }
}

/** beforeExport: unapplied marks on save, then objects changed under applied redactions (files only). */
async function beforeExportRedact(opts: ExportOptions, app: App) {
  await checkMarksBeforeSave(opts, app);
  if (opts.purpose === 'print' || opts.purpose === 'preview' || !app.store.isOpen) return;
  await secureAppliedRedactions(app, opts.pageIds);
}

export function installRedaction(app: App, icon: string) {
  theApp = app;
  app.registerObjectType(redactType);
  app.registerTool({ ...markTool, icon });
  app.registerExportHook({
    id: 'protect-redact',
    order: 50,
    beforeExport: (opts, a) => beforeExportRedact(opts, a),
    pageMode: (page) => (pageHasApplied(page) ? 'raster' : undefined),
    rasterPaint: (page, c, scale) => paintRedactions(page, c, scale),
  });
}

/** Names used by tests. */
export const __test = { exportRedact, hiddenUnderMarks, underMarks, partialTreatment, emitRedactAnnot, planUnder, isInert, burnSig, beforeExportRedact };
