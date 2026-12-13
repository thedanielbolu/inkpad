/**
 * Fill text (f) and Date (d): plain text typed straight onto the page, with no box chrome.
 *
 * One object type, 'filltext'. The text is edited inline in a plaintext contenteditable that sits in
 * the 'fillsign-edit' page layer (so re-rendering objects never destroys it) and is registered with
 * app.viewer.setEditor so saving or clicking elsewhere commits it. The box always follows the text
 * (AFM metrics of the PDF standard fonts), and the DOM uses FONT_CSS with the same line height and
 * padding the exporter passes to ctx.drawText, so the saved text lands exactly where it was shown.
 */
import { AArrowDown, AArrowUp, CalendarDays, TextCursorInput } from 'lucide-static';
import type { App } from '../../core/app';
import { FONT_CSS, baselineRatio, type FontFamily } from '../../core/export';
import type { ObjectType, PropSpec, Tool, ToolEvent } from '../../core/registry';
import type { Obj, Page } from '../../core/types';
import { h, svgEl } from '../../core/ui';
import type { PageView } from '../../ui/viewer';
import { dateFormatOptions, formatDate, normalizeEditedText, readEditableText, safeColor } from './format';
import { anchorOfBox, boxForAnchor, contentSize, normRot, rotateVec, stepSize, uprightRot, type Box, type Pt, type Rot } from './geometry';
import { measureTextBox, safeFamily } from './metrics';
import { drawRotatedText } from './pdfdraw';
import { textLineToPng } from './raster';
import { FEATURE_ID, Ghost, INKS, TOOL, TYPE_FILLTEXT, isOwn, visibleCenter } from './shared';

export const LINE_HEIGHT = 1.2;
export const PADDING = 2;
export const EDIT_LAYER = 'fillsign-edit';

export interface FillTextObj extends Obj {
  type: 'filltext';
  text: string;
  size: number;
  family: FontFamily;
  color: string;
  lineHeight: number;
  padding: number;
  /** The box always follows the text. */
  autoSize: true;
  /** Clockwise rotation of the text inside page display space (upright text on rotated pages). */
  rot?: Rot;
}

export type NewFillText = Box & Pick<FillTextObj, 'text' | 'size' | 'family' | 'color' | 'lineHeight' | 'padding' | 'autoSize' | 'rot'> & { type: 'filltext' };

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

/** Normalised style of a fill-text object (defensive against odd stored values). */
export function textStyle(o: Partial<FillTextObj>) {
  return {
    size: Math.min(400, num(o.size, 12)),
    family: safeFamily(o.family),
    color: safeColor(o.color),
    lineHeight: num(o.lineHeight, LINE_HEIGHT),
    padding: Math.max(0, Number.isFinite(Number(o.padding)) ? Number(o.padding) : PADDING),
  };
}

/** The box covering the object's text (anchor = text origin stays fixed). Pure. */
export function fitBox(o: Box & Partial<FillTextObj>): Box {
  const st = textStyle(o);
  const rot = normRot(o.rot);
  const m = measureTextBox(String(o.text ?? ''), st.size, st.family, st.lineHeight, st.padding);
  const cur = contentSize(o, rot);
  if (Math.abs(cur.w - m.w) < 0.01 && Math.abs(cur.h - m.h) < 0.01) return { x: o.x, y: o.y, w: o.w, h: o.h };
  return boxForAnchor(anchorOfBox(o, rot), rot, m.w, m.h);
}

/** Anchor (text origin) for text whose first line should be vertically centred on (x, y) with the caret at x. */
export function anchorForClick(x: number, y: number, size: number, rot: Rot, padding = PADDING, lineHeight = LINE_HEIGHT): Pt {
  const d = rotateVec(rot, padding, padding + (size * lineHeight) / 2);
  return { x: x - d.x, y: y - d.y };
}

/** Build a new fill-text object at an anchor. */
export function newFillText(page: Page, anchor: Pt, text: string, style: { size: number; family: FontFamily; color: string }): NewFillText {
  const rot = uprightRot(page.rotate);
  const st = textStyle({ ...style, lineHeight: LINE_HEIGHT, padding: PADDING });
  const m = measureTextBox(text, st.size, st.family, st.lineHeight, st.padding);
  const o: NewFillText = {
    type: 'filltext', text, size: st.size, family: st.family, color: st.color, lineHeight: st.lineHeight, padding: st.padding, autoSize: true,
    ...boxForAnchor(anchor, rot, m.w, m.h),
  };
  if (rot) o.rot = rot;
  return o;
}

/** CSS for text drawn at `scale` (CSS px per point). Matches ExportCtx.drawText's box model. */
function textCss(st: ReturnType<typeof textStyle>, scale: number) {
  return `font-family:${FONT_CSS[st.family]};font-size:${st.size * scale}px;line-height:${st.lineHeight};padding:${st.padding * scale}px;color:${st.color};`;
}

// ------------------------------------------------------------------ inline editor

interface EditTarget {
  pageId: string;
  /** Existing object being edited (absent for new text). */
  id?: string;
  anchor: Pt;
  rot: Rot;
  text: string;
  size: number;
  family: FontFamily;
  color: string;
  /** Client point for the caret. */
  caret?: { x: number; y: number };
  /** Remember size changes as the tool default (new text). */
  toolId?: string;
}

let active: TextEditor | null = null;
/** Last pointer-down position (for putting the caret where the user double-clicked). */
const lastDown = { x: 0, y: 0 };

export const editingId = () => active?.t.id;

function caretRangeAt(x: number, y: number): Range | null {
  const d = document as any;
  if (typeof d.caretPositionFromPoint === 'function') {
    const p = d.caretPositionFromPoint(x, y);
    if (!p) return null;
    const r = document.createRange();
    r.setStart(p.offsetNode, p.offset);
    return r;
  }
  if (typeof d.caretRangeFromPoint === 'function') return d.caretRangeFromPoint(x, y);
  return null;
}

class TextEditor {
  private wrap: HTMLElement;
  private ed: HTMLDivElement;
  private done = false;
  private plain = true;

  constructor(private app: App, readonly t: EditTarget) {
    this.ed = h('div', { class: 'fillsign-editable', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Fill text', spellcheck: false });
    try {
      this.ed.contentEditable = 'plaintext-only';
      if (this.ed.contentEditable !== 'plaintext-only') throw new Error('unsupported');
    } catch {
      this.ed.contentEditable = 'true';
      this.plain = false;
    }
    this.ed.textContent = t.text;
    const btn = (icon: string, label: string, dir: 1 | -1) => {
      const b = h('button', { class: 'fillsign-bar-btn', type: 'button', title: label, 'aria-label': label }, svgEl(icon));
      b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the caret in the text
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this.step(dir));
      return b;
    };
    const bar = h('div', { class: 'fillsign-bar', 'data-viewer-ignore': '' },
      btn(AArrowDown, 'Smaller text (⇧⌘,)', -1),
      btn(AArrowUp, 'Larger text (⇧⌘.)', 1),
    );
    this.wrap = h('div', { class: 'fillsign-edit-wrap' }, bar, this.ed);
    this.ed.addEventListener('keydown', (e) => this.onKey(e));
    this.ed.addEventListener('focusout', () => {
      setTimeout(() => {
        if (this.done || !document.hasFocus()) return;
        if (this.wrap.contains(document.activeElement)) return;
        this.finish();
      }, 0);
    });
    if (!this.plain) {
      this.ed.addEventListener('paste', (e) => {
        e.preventDefault();
        const text = e.clipboardData?.getData('text/plain') || '';
        document.execCommand('insertText', false, text);
      });
    }
  }

  get pv(): PageView | undefined {
    return this.app.viewer.pageView(this.t.pageId);
  }

  start() {
    const pv = this.pv;
    const layer = pv?.layers.get(EDIT_LAYER);
    if (!pv || !layer) return false;
    this.app.viewer.commitEdits();
    active = this;
    this.app.viewer.setEditor(this);
    if (this.t.id) {
      if (this.app.store.selection.length) this.app.store.clearSelection();
      this.app.viewer.refreshObject(this.t.id);
    }
    layer.append(this.wrap);
    this.layout();
    this.ed.focus({ preventScroll: true });
    this.placeCaret();
    requestAnimationFrame(() => {
      if (!this.done && document.activeElement !== this.ed) this.ed.focus({ preventScroll: true });
    });
    return true;
  }

  private placeCaret() {
    const sel = window.getSelection();
    if (!sel) return;
    let r: Range | null = null;
    if (this.t.caret) {
      r = caretRangeAt(this.t.caret.x, this.t.caret.y);
      if (r && !this.ed.contains(r.startContainer)) r = null;
    }
    if (!r) {
      r = document.createRange();
      r.selectNodeContents(this.ed);
      r.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /** Position and style for the current zoom. */
  layout() {
    const s = this.app.viewer.scale;
    const st = textStyle(this.t);
    const w = this.wrap.style;
    w.left = `${this.t.anchor.x * s}px`;
    w.top = `${this.t.anchor.y * s}px`;
    w.transform = this.t.rot ? `rotate(${this.t.rot}deg)` : '';
    this.ed.style.cssText = textCss(st, s);
  }

  private step(dir: 1 | -1) {
    this.t.size = Math.max(4, Math.min(144, stepSize(this.t.size, dir)));
    if (this.t.toolId) this.app.setToolProp(this.t.toolId, 'size', this.t.size);
    this.layout();
  }

  private onKey(e: KeyboardEvent) {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape' || (e.key === 'Enter' && mod)) {
      e.preventDefault();
      e.stopPropagation();
      this.finish(true);
    } else if (mod && e.shiftKey && (e.key === '>' || e.key === '.' || e.code === 'Period')) {
      e.preventDefault();
      this.step(1);
    } else if (mod && e.shiftKey && (e.key === '<' || e.key === ',' || e.code === 'Comma')) {
      e.preventDefault();
      this.step(-1);
    } else if (e.key === 'Tab') {
      // Tab finishes this text (moving focus away would lose it anyway).
      e.preventDefault();
      this.finish(true);
    }
  }

  /** Commit and unregister from the viewer. `refocus` returns the keyboard to the page (Esc, Tab). */
  finish(refocus = false) {
    if (this.done) return;
    this.app.viewer.setEditor(null);
    this.commit();
    if (refocus) this.app.viewer.el.focus({ preventScroll: true });
  }

  /** Drop the editor without saving (document closed). */
  discard() {
    this.done = true;
    if (active === this) active = null;
    this.wrap.remove();
  }

  /** Called by the viewer (save, click elsewhere) or by finish(). */
  commit() {
    if (this.done) return;
    this.done = true;
    if (active === this) active = null;
    const text = normalizeEditedText(readEditableText(this.ed)).replace(/\t/g, '    ');
    this.wrap.remove();
    const store = this.app.store;
    const page = store.page(this.t.pageId);
    if (!page) return;
    const st = textStyle(this.t);
    const m = measureTextBox(text, st.size, st.family, st.lineHeight, st.padding);
    const box = boxForAnchor(this.t.anchor, this.t.rot, m.w, m.h);
    if (this.t.id) {
      const o = store.obj(this.t.id);
      if (!o) return;
      if (!text.trim()) store.removeObjs([o.id], 'Delete text');
      else if (text !== o.text || st.size !== o.size) store.updateObj(o.id, { text, size: st.size, ...box }, 'Edit text');
      else this.app.viewer.refreshObject(o.id);
      return;
    }
    if (!text.trim()) return;
    const o: NewFillText = { type: 'filltext', text, ...st, autoSize: true, ...box };
    if (this.t.rot) o.rot = this.t.rot;
    store.addObj(page.id, o, { label: 'Add text', select: false });
  }
}

/** Start editing an existing fill-text object (double-click, Enter, context menu). */
export function editFillText(app: App, o: FillTextObj, caret?: { x: number; y: number }) {
  const f = app.store.find(o.id);
  if (!f || o.locked) return false;
  const rot = normRot(o.rot);
  const st = textStyle(o);
  return new TextEditor(app, { pageId: f.page.id, id: o.id, anchor: anchorOfBox(o, rot), rot, text: String(o.text ?? ''), ...st, caret }).start();
}

/** Start typing new text at a page point. */
function startNewText(app: App, page: Page, x: number, y: number, toolId: string) {
  const rot = uprightRot(page.rotate);
  const size = Math.max(4, Math.min(144, num(app.toolProp(toolId, 'size'), 12)));
  const style = { size, family: safeFamily(app.toolProp(toolId, 'family')), color: safeColor(app.toolProp(toolId, 'color')) };
  const anchor = anchorForClick(x, y, size, rot);
  return new TextEditor(app, { pageId: page.id, anchor, rot, text: '', ...style, toolId }).start();
}

// ------------------------------------------------------------------ object type

const SIZE_PROP: PropSpec = { key: 'size', label: 'Size (pt)', kind: 'number', min: 4, max: 144, step: 1, default: 12 };

export function fillTextType(app: App): ObjectType<FillTextObj> {
  return {
    type: TYPE_FILLTEXT,
    label: 'Text',
    resizable: false,
    render(o, el, ctx) {
      // Keep the box in step with the text (props panel edits change size/family/text directly).
      Object.assign(o, fitBox(o));
      el.style.width = `${o.w * ctx.scale}px`;
      el.style.height = `${o.h * ctx.scale}px`;
      const st = textStyle(o);
      const rot = normRot(o.rot);
      const a = anchorOfBox(o, rot);
      const c = contentSize(o, rot);
      const t = h('div', { class: 'fillsign-text' });
      t.textContent = String(o.text ?? '');
      t.style.cssText = `${textCss(st, ctx.scale)}left:${(a.x - o.x) * ctx.scale}px;top:${(a.y - o.y) * ctx.scale}px;width:${c.w * ctx.scale}px;height:${c.h * ctx.scale}px;${rot ? `transform:rotate(${rot}deg);` : ''}`;
      el.append(t);
      el.classList.add('fillsign-obj-text');
      if (editingId() === o.id) el.style.visibility = 'hidden';
    },
    async export(o, ctx) {
      const text = String(o.text ?? '');
      if (!text.trim()) return;
      const st = textStyle(o);
      const rot = normRot(o.rot);
      const box = fitBox(o);
      const opacity = o.opacity ?? 1;
      if (!rot) {
        await ctx.drawText(text, { x: box.x, y: box.y, size: st.size, family: st.family, color: st.color, opacity, lineHeight: st.lineHeight, padding: st.padding });
        return;
      }
      const ratio = baselineRatio(st.family, st.lineHeight);
      await drawRotatedText(ctx, text, {
        anchor: anchorOfBox(box, rot), rot, size: st.size, family: st.family, color: st.color, opacity, lineHeight: st.lineHeight, padding: st.padding, ratio,
        rasterLine: (line) => textLineToPng(line, st.size, FONT_CSS[st.family], st.color, st.lineHeight, ratio),
      });
    },
    props: [
      { key: 'text', label: 'Text', kind: 'textarea' },
      SIZE_PROP,
      { key: 'family', label: 'Font', kind: 'font' },
      { key: 'color', label: 'Colour', kind: 'color', options: INKS },
    ],
    onDoubleClick(o) {
      editFillText(app, o, { ...lastDown });
    },
    contextItems(o) {
      return [
        { label: 'Edit text', run: () => editFillText(app, o) },
        { label: 'Larger text', run: () => app.store.updateObj(o.id, { size: stepSize(textStyle(o).size, 1) }, 'Larger text') },
        { label: 'Smaller text', run: () => app.store.updateObj(o.id, { size: Math.max(4, stepSize(textStyle(o).size, -1)) }, 'Smaller text') },
      ];
    },
    describe(o) {
      const t = String(o.text ?? '').replace(/\s+/g, ' ').trim();
      return `Text: “${t.length > 40 ? `${t.slice(0, 39)}…` : t}”`;
    },
  };
}

// ------------------------------------------------------------------ tools

const STYLE_PROPS = (size: number): PropSpec[] => [
  { key: 'size', label: 'Size (pt)', kind: 'number', min: 4, max: 144, step: 1, default: size },
  { key: 'family', label: 'Font', kind: 'font', default: 'helvetica' },
  { key: 'color', label: 'Colour', kind: 'color', options: INKS, default: '#000000' },
];

/** Move an existing object with the pointer (used when a fill tool drags over its own text). */
function dragMove(app: App, e: ToolEvent, o: Obj, onClick: () => void) {
  const store = app.store;
  const before = store.checkpoint();
  const ox = o.x, oy = o.y, x0 = e.x, y0 = e.y;
  let moved = false;
  e.drag((x, y) => {
    if (!moved && Math.hypot(x - x0, y - y0) * e.pv.scale < 4) return;
    moved = true;
    const live = store.obj(o.id);
    if (!live) return;
    live.x = ox + (x - x0);
    live.y = oy + (y - y0);
    store.touch({ pages: [e.page.id], live: true });
  }, () => {
    if (moved) store.commit(before, 'Move', { pages: [e.page.id] });
    else onClick();
  });
}

export function fillTextTool(app: App): Tool {
  return {
    id: TOOL.text,
    mode: 'fill',
    label: 'Fill text',
    icon: TextCursorInput,
    shortcut: 'f',
    order: 10,
    cursor: 'text',
    hint: 'Click where you want to type. Esc or click elsewhere to finish; double-click text to edit it. Drag text to move it.',
    props: STYLE_PROPS(12),
    sticky: true,
    pointerDown(e) {
      if (e.hit?.type === TYPE_FILLTEXT) {
        const o = e.hit as FillTextObj;
        const at = { x: e.ev.clientX, y: e.ev.clientY };
        if (o.locked) return false;
        dragMove(app, e, o, () => editFillText(app, o, at));
        return true;
      }
      if (e.hit && isOwn(e.hit)) return false; // select / move signatures and marks
      startNewText(app, e.page, e.x, e.y, TOOL.text);
      return true;
    },
    keyDown(ev) {
      if (ev.key !== 'Enter' || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
      const sel = app.store.selectedObjs();
      if (sel.length === 1 && sel[0].type === TYPE_FILLTEXT) return editFillText(app, sel[0] as FillTextObj);
      const c = visibleCenter(app);
      if (!c) return false;
      return startNewText(app, c.page, c.x, c.y, TOOL.text);
    },
  };
}

export function dateTool(app: App, ghost: Ghost): Tool {
  const props: PropSpec[] = [
    { key: 'format', label: 'Date format', kind: 'select', options: dateFormatOptions(), default: 'medium' },
    ...STYLE_PROPS(12),
  ];
  const make = (page: Page, x: number, y: number) => {
    const size = Math.max(4, Math.min(144, num(app.toolProp(TOOL.date, 'size'), 12)));
    const text = formatDate(new Date(), String(app.toolProp(TOOL.date, 'format') || 'medium'));
    const style = { size, family: safeFamily(app.toolProp(TOOL.date, 'family')), color: safeColor(app.toolProp(TOOL.date, 'color')) };
    return newFillText(page, anchorForClick(x, y, size, uprightRot(page.rotate)), text, style);
  };
  const place = (page: Page, x: number, y: number) => {
    const o = make(page, x, y);
    app.store.addObj(page.id, o, { label: 'Add date' });
    app.setTool('select');
  };
  return {
    id: TOOL.date,
    mode: 'fill',
    label: 'Date',
    icon: CalendarDays,
    shortcut: 'd',
    order: 12,
    cursor: 'copy',
    hint: 'Click to place today’s date. Pick the format here; double-click the date later to edit it.',
    props,
    deactivate() {
      ghost.hide();
    },
    pointerHover(e) {
      if (e.hit && isOwn(e.hit)) return ghost.hide();
      const o = make(e.page, e.x, e.y);
      const rot = normRot(o.rot);
      const a = anchorOfBox(o, rot);
      const c = contentSize(o, rot);
      const st = textStyle(o);
      ghost.show(e.pv, { x: a.x, y: a.y, w: c.w, h: c.h }, `date:${o.text}:${st.size}:${st.family}:${st.color}`, (el, s) => {
        const t = h('div', { class: 'fillsign-text' }, o.text);
        t.style.cssText = textCss(st, s);
        el.append(t);
      }, rot ? `rotate(${rot}deg)` : '', '0 0');
    },
    pointerDown(e) {
      if (e.hit && isOwn(e.hit)) return false;
      ghost.hide();
      place(e.page, e.x, e.y);
      return true;
    },
    keyDown(ev) {
      if (ev.key !== 'Enter' || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
      const c = visibleCenter(app);
      if (!c) return false;
      place(c.page, c.x, c.y);
      return true;
    },
  };
}

export function installFillText(app: App, ghost: Ghost) {
  app.registerObjectType(fillTextType(app));
  app.registerTool(fillTextTool(app));
  app.registerTool(dateTool(app, ghost));
  app.registerPageLayer({
    id: EDIT_LAYER,
    z: 46,
    render(_el, pv) {
      if (active && active.t.pageId === pv.id) active.layout();
    },
    destroy() {
      if (active && !active.pv) active.discard();
    },
  });
  document.addEventListener('pointerdown', (e) => {
    lastDown.x = e.clientX;
    lastDown.y = e.clientY;
  }, true);
  app.store.on('doc', () => active?.discard());
  app.store.on('change', (c) => {
    if (c.structure && active) {
      const a = active;
      app.viewer.setEditor(null);
      a.commit();
    }
  });
  void FEATURE_ID;
}
