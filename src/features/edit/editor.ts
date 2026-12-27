/**
 * Inline text editing: a contenteditable element placed inside the object element, registered with
 * `app.viewer.setEditor` so clicks elsewhere / saving commit it, plus a small floating format bar.
 * The whole edit (typing and formatting) becomes one undo step.
 */
import type { App } from '../../core/app';
import type { FontFamily } from '../../core/export';
import type { RenderCtx } from '../../core/registry';
import { h, svgEl } from '../../core/ui';
import { Italic, Minus, Plus, TextAlignCenter, TextAlignEnd, TextAlignStart, Underline } from 'lucide-static';
import { normalizeText } from './layout';
import { isTextObj, styleEditor, syncTextSize, type TextObj } from './text';

interface Session {
  app: App;
  id: string;
  pageId: string;
  box: HTMLElement;
  bar: HTMLElement;
  before: string;
  isNew: boolean;
  startSig: string;
  range: Range | null;
  /** Focus the editor as soon as it is attached (its page was not rendered yet). */
  wantFocus: boolean;
  dispose(): void;
  refreshBar(): void;
  place(): void;
}

let session: Session | null = null;
let lastPointer: { x: number; y: number } | undefined;

export const editingId = () => session?.id ?? null;

/** Remember where the pointer last went down, so double-click editing puts the caret there. */
export function trackPointer() {
  document.addEventListener('pointerdown', (e) => (lastPointer = { x: e.clientX, y: e.clientY }), true);
}
export const lastPointerPos = () => lastPointer;

const FORMAT_KEYS = ['family', 'size', 'bold', 'italic', 'underline', 'color', 'align'] as const;
const formatSig = (o: TextObj) => JSON.stringify(FORMAT_KEYS.map((k) => o[k]));

/** Text of the editing element: text nodes, <br> as newlines (the sentinel <br> excluded). */
export function readEditorText(box: HTMLElement): string {
  let out = '';
  const walk = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === Node.TEXT_NODE) out += (c as Text).data;
      else if (c instanceof HTMLBRElement) {
        if (!c.dataset.sentinel) out += '\n';
      } else if (c instanceof HTMLElement) {
        if (/^(DIV|P)$/.test(c.tagName) && out && !out.endsWith('\n')) out += '\n';
        walk(c);
      }
    }
  };
  walk(box);
  return normalizeText(out);
}

/** A trailing <br> keeps an empty last line visible (and is ignored when reading). */
function ensureSentinel(box: HTMLElement) {
  let s = box.querySelector<HTMLBRElement>('br[data-sentinel]');
  if (!s) {
    s = document.createElement('br');
    s.dataset.sentinel = '1';
  }
  if (box.lastChild !== s) box.append(s);
}

function insertText(box: HTMLElement, text: string) {
  let ok = false;
  try {
    ok = document.execCommand('insertText', false, text);
  } catch {
    ok = false;
  }
  if (ok) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !box.contains(sel.anchorNode)) return;
  const r = sel.getRangeAt(0);
  r.deleteContents();
  const t = document.createTextNode(text);
  r.insertNode(t);
  r.setStartAfter(t);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  box.dispatchEvent(new Event('input'));
}

function saveRange(box: HTMLElement): Range | null {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  return box.contains(r.startContainer) ? r.cloneRange() : null;
}

function focusBox(box: HTMLElement, range: Range | null | 'end' | 'all') {
  box.focus({ preventScroll: true });
  const sel = window.getSelection();
  if (!sel) return;
  let r: Range;
  if (range instanceof Range) r = range;
  else {
    r = document.createRange();
    r.selectNodeContents(box);
    const s = box.querySelector('br[data-sentinel]');
    if (s) r.setEndBefore(s);
    if (range === 'end') r.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(r);
}

function caretFromPoint(box: HTMLElement, cx: number, cy: number): Range | null {
  const d = document as any;
  let r: Range | null = null;
  if (d.caretRangeFromPoint) r = d.caretRangeFromPoint(cx, cy);
  else if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(cx, cy);
    if (p) {
      r = document.createRange();
      r.setStart(p.offsetNode, p.offset);
      r.collapse(true);
    }
  }
  return r && box.contains(r.startContainer) ? r : null;
}

/**
 * Called from ObjectType.render: when `o` is being edited, put the live editor in `el` instead of
 * the static text. Returns true when it did.
 */
export function attachEditor(o: TextObj, el: HTMLElement, ctx: RenderCtx): boolean {
  const s = session;
  if (!s || s.id !== o.id) return false;
  const hadFocus = s.box.contains(document.activeElement);
  const range = hadFocus ? saveRange(s.box) : null;
  styleEditor(o, s.box, ctx.scale);
  el.classList.add('edit-editing');
  el.append(s.box);
  if (hadFocus || s.wantFocus) {
    s.wantFocus = false;
    queueMicrotask(() => {
      if (session === s && s.box.isConnected) focusBox(s.box, range || 'end');
    });
  }
  requestAnimationFrame(() => session === s && s.place());
  return true;
}

/** Start editing a text object in place. */
export function startEditing(app: App, id: string, opts: { isNew?: boolean; before?: string; caret?: { x: number; y: number } | 'end' | 'all' } = {}) {
  if (session?.id === id) return;
  app.viewer.commitEdits();
  const st = app.store;
  const f = st.find(id);
  if (!f || !isTextObj(f.obj) || f.obj.locked) return;
  const before = opts.before ?? st.checkpoint();
  const o0 = f.obj as TextObj;
  const pageId = f.page.id;
  const obj = () => st.obj(id) as TextObj | undefined;

  const box = h('div', { class: 'edit-editor', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Text', spellcheck: 'true' });
  try {
    box.contentEditable = 'plaintext-only';
  } catch {
    /* not supported */
  }
  if (box.contentEditable !== 'plaintext-only') box.contentEditable = 'true';
  box.append(document.createTextNode(o0.text || ''));
  ensureSentinel(box);

  const scale = () => app.viewer.scale;
  const objEl = () => box.parentElement as HTMLElement | null;
  const resize = () => {
    const o = obj();
    const el = objEl();
    if (!o || !el) return;
    syncTextSize(o);
    styleEditor(o, box, scale());
    el.style.width = `${o.w * scale()}px`;
    el.style.height = `${o.h * scale()}px`;
  };

  // ---------------------------------------------------------------- format bar
  const keepFocus = (e: Event) => {
    s.range = saveRange(box) || s.range;
    e.preventDefault();
  };
  const apply = (patch: Partial<TextObj>) => {
    const o = obj();
    if (!o) return;
    Object.assign(o, patch);
    resize();
    s.refreshBar();
    s.place();
    if (document.activeElement === family) focusBox(box, s.range || 'end');
  };
  const btn = (label: string, icon: string | null, text: string | null, run: () => void) => {
    const b = h('button', { class: 'edit-bar-btn', type: 'button', title: label, 'aria-label': label, onpointerdown: keepFocus, onmousedown: keepFocus, onclick: run });
    if (icon) b.append(svgEl(icon));
    else b.append(h('span', { class: 'edit-bar-glyph' }, text || ''));
    return b;
  };
  const family = h('select', { class: 'edit-bar-select', 'aria-label': 'Font', title: 'Font' },
    h('option', { value: 'helvetica' }, 'Helvetica'), h('option', { value: 'times' }, 'Times'), h('option', { value: 'courier' }, 'Courier'));
  family.addEventListener('pointerdown', () => (s.range = saveRange(box) || s.range));
  family.addEventListener('change', () => apply({ family: family.value as FontFamily }));
  const size = h('input', { class: 'edit-bar-size', type: 'number', min: 4, max: 400, step: 1, 'aria-label': 'Font size', title: 'Font size' });
  size.addEventListener('pointerdown', () => (s.range = saveRange(box) || s.range));
  size.addEventListener('change', () => {
    const v = Number(size.value);
    if (v >= 4 && v <= 400) apply({ size: v });
  });
  size.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      focusBox(box, s.range || 'end');
    }
  });
  const step = (d: number) => () => {
    const o = obj();
    if (o) apply({ size: Math.min(400, Math.max(4, Math.round((o.size || 12) + d))) });
  };
  const toggle = (key: 'bold' | 'italic' | 'underline') => () => {
    const o = obj();
    if (o) apply({ [key]: !o[key] } as Partial<TextObj>);
  };
  const bBold = btn('Bold', null, 'B', toggle('bold'));
  const bItalic = btn('Italic', Italic, null, toggle('italic'));
  const bUnder = btn('Underline', Underline, null, toggle('underline'));
  const aligns = [
    ['left', 'Align left', TextAlignStart],
    ['center', 'Align centre', TextAlignCenter],
    ['right', 'Align right', TextAlignEnd],
  ].map(([v, label, icon]) => {
    const b = btn(label, icon, null, () => apply({ align: v as TextObj['align'] }));
    b.dataset.align = v;
    return b;
  });
  const color = h('input', { class: 'edit-bar-color', type: 'color', 'aria-label': 'Text colour', title: 'Text colour' });
  color.addEventListener('pointerdown', () => (s.range = saveRange(box) || s.range));
  color.addEventListener('input', () => apply({ color: color.value }));
  const sep = () => h('span', { class: 'edit-bar-sep', 'aria-hidden': 'true' });
  const bar = h('div', { class: 'edit-bar', role: 'toolbar', 'aria-label': 'Text formatting', 'data-viewer-ignore': '' },
    family, btn('Smaller', Minus, null, step(-1)), size, btn('Larger', Plus, null, step(1)), sep(),
    bBold, bItalic, bUnder, sep(), ...aligns, sep(), color);

  // ---------------------------------------------------------------- session
  const onScroll = () => s.place();
  const offScale = app.viewer.on('scale', () => requestAnimationFrame(() => {
    if (session !== s) return;
    resize();
    s.place();
  }));
  const s: Session = {
    app,
    id,
    pageId,
    box,
    bar,
    before,
    isNew: !!opts.isNew,
    startSig: formatSig(o0),
    range: null,
    wantFocus: false,
    refreshBar() {
      const o = obj();
      if (!o) return;
      family.value = o.family || 'helvetica';
      if (document.activeElement !== size) size.value = String(Math.round((o.size || 12) * 10) / 10);
      const set = (b: HTMLElement, on: boolean) => {
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      };
      set(bBold, !!o.bold);
      set(bItalic, !!o.italic);
      set(bUnder, !!o.underline);
      aligns.forEach((b) => set(b, (o.align || 'left') === b.dataset.align));
      if (/^#[0-9a-f]{6}$/i.test(o.color || '')) color.value = o.color;
    },
    place() {
      const el = objEl();
      if (!el || !el.isConnected) {
        bar.hidden = true;
        return;
      }
      bar.hidden = false;
      const r = el.getBoundingClientRect();
      const bw = bar.offsetWidth, bh = bar.offsetHeight;
      const vr = app.viewer.el.getBoundingClientRect();
      let top = r.top - bh - 10;
      if (top < vr.top + 4) top = r.bottom + 10;
      const left = Math.min(Math.max(vr.left + 4, r.left), Math.max(vr.left + 4, vr.right - bw - 8));
      bar.style.left = `${left}px`;
      bar.style.top = `${Math.min(top, window.innerHeight - bh - 4)}px`;
    },
    dispose() {
      bar.remove();
      offScale();
      app.viewer.el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      objEl()?.classList.remove('edit-editing');
    },
  };

  box.addEventListener('input', () => {
    const o = obj();
    if (!o) return;
    o.text = readEditorText(box);
    ensureSentinel(box);
    resize();
    s.place();
  });
  box.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape' || (e.key === 'Enter' && mod)) {
      e.preventDefault();
      e.stopPropagation();
      app.viewer.commitEdits();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      insertText(box, '\n');
      return;
    }
    if (mod && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      const key = k === 'b' ? 'bold' : k === 'i' ? 'italic' : k === 'u' ? 'underline' : null;
      if (key) {
        e.preventDefault();
        e.stopPropagation();
        toggle(key)();
      }
    }
  });
  box.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopPropagation();
    insertText(box, normalizeText(e.clipboardData?.getData('text/plain') || ''));
  });
  box.addEventListener('drop', (e) => e.preventDefault());
  const onFocusOut = () =>
    setTimeout(() => {
      if (session !== s || !document.hasFocus()) return;
      const a = document.activeElement;
      if (a && (box.contains(a) || bar.contains(a))) return;
      app.viewer.commitEdits();
    }, 0);
  box.addEventListener('focusout', onFocusOut);
  bar.addEventListener('focusout', onFocusOut);
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      focusBox(box, s.range || 'end');
    }
  });

  session = s;
  app.viewer.setEditor({ commit: () => finish(s) });
  if (st.selection.length !== 1 || st.selection[0] !== id) st.select([id]);
  app.viewer.refreshObject(id);
  if (!box.isConnected) {
    // Page not rendered (scrolled away): reveal it, then retry once.
    app.viewer.revealRect(pageId, { x: o0.x, y: o0.y, w: o0.w, h: o0.h });
    app.viewer.refreshObjects(pageId);
  }
  document.body.append(bar);
  s.refreshBar();
  app.viewer.el.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  resize();
  const caret = opts.caret;
  const r = caret && typeof caret === 'object' ? caretFromPoint(box, caret.x, caret.y) : null;
  if (box.isConnected) focusBox(box, r || (caret === 'all' ? 'all' : 'end'));
  else s.wantFocus = true;
  s.place();
}

/** Finish the edit: write the text back, drop empty boxes, record one undo step. */
function finish(s: Session) {
  if (session !== s) return;
  session = null;
  const app = s.app;
  const st = app.store;
  s.dispose();
  if (s.box.contains(document.activeElement)) app.viewer.el.focus({ preventScroll: true });
  s.box.remove();
  const f = st.find(s.id);
  let removed = false;
  let label = 'Edit text';
  if (f && isTextObj(f.obj)) {
    const o = f.obj as TextObj;
    o.text = readEditorText(s.box).replace(/\s+$/, '');
    syncTextSize(o);
    const unchangedEdit = o.type === 'textedit' && s.isNew && o.text === o.original && formatSig(o) === s.startSig;
    if ((o.type === 'textbox' && !o.text.trim()) || unchangedEdit) {
      f.page.objs.splice(f.index, 1);
      removed = true;
      label = 'Delete text';
    } else {
      o.modified = Date.now();
      if (s.isNew) label = o.type === 'textbox' ? 'Add text box' : 'Edit text';
    }
  }
  st.commit(s.before, label, { pages: [s.pageId] });
  if (removed) st.clearSelection();
}

/** Drop the session without writing anything (document closed or replaced). */
export function abortEditing(app: App) {
  const s = session;
  if (!s) return;
  session = null;
  s.dispose();
  s.box.remove();
  app.viewer.setEditor(null);
}
