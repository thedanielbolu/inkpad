/**
 * Edit existing text (Shift+E): lines of the PDF's own text are outlined; clicking one creates a
 * 'textedit' object = an opaque cover over the original line (colour sampled from the page) plus
 * replacement text in the closest standard font, then starts editing it. The cover stays where the
 * original text was when the replacement is moved.
 */
import { TextCursorInput } from 'lucide-static';
import type { App } from '../../core/app';
import { getPdfPage } from '../../core/pdf';
import type { ObjectType, PageLayer, PropSpec, Tool, ToolEvent } from '../../core/registry';
import type { Page, Rect } from '../../core/types';
import { h } from '../../core/ui';
import { uid } from '../../core/util';
import type { PageView } from '../../ui/viewer';
import { attachEditor, lastPointerPos, startEditing } from './editor';
import { analyseColors, groupLines, guessFont, lineAt, mainItem, rotatedAt, type PageLines, type TextLine } from './lines';
import { baselineOffset, describeText, exportTextContent, isTextObj, renderTextContent, syncTextSize, TEXT_PROPS, textHandleDrag, textHandles, type TextObj } from './text';

export const EDIT_TEXT_TOOL = 'edit-text';
export const LINES_LAYER = 'edit-lines';

// ------------------------------------------------------------------ object type

const PROPS: PropSpec[] = [...TEXT_PROPS, { key: 'coverColor', label: 'Cover colour', kind: 'color' }];

function coverEl(o: TextObj, s: number) {
  const c = o.cover as Rect | undefined;
  const d = h('div', { class: 'edit-cover' });
  if (!c) return d;
  Object.assign(d.style, {
    left: `${(c.x - o.x) * s}px`,
    top: `${(c.y - o.y) * s}px`,
    width: `${c.w * s}px`,
    height: `${c.h * s}px`,
    background: o.coverColor || '#ffffff',
  });
  return d;
}

export const texteditType: ObjectType<TextObj> = {
  type: 'textedit',
  label: 'Edited text',
  props: PROPS,
  render(o, el, ctx) {
    el.append(coverEl(o, ctx.scale));
    if (attachEditor(o, el, ctx)) return;
    renderTextContent(o, el, ctx.scale);
  },
  async export(o, ctx) {
    const c = o.cover as Rect | undefined;
    if (c) ctx.drawRect(c.x, c.y, c.w, c.h, { fill: o.coverColor || '#ffffff', opacity: o.opacity ?? 1 });
    await exportTextContent(o, ctx);
  },
  handles: textHandles,
  onHandleDrag: (o, id, x) => textHandleDrag(o, id, x),
  onDoubleClick(o, _el, ctx) {
    startEditing(ctx.app, o.id, { caret: lastPointerPos() });
  },
  // A deleted line (empty replacement) stays selectable through its cover.
  hitTest(o, x, y) {
    const inR = (r: Rect) => x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 2 && y <= r.y + r.h + 2;
    return inR(o) || (!(o.text || '').trim() && !!o.cover && inR(o.cover as Rect));
  },
  contextItems: (o, app) => [
    { label: 'Edit text', run: () => startEditing(app, o.id) },
    { label: 'Restore original text', run: () => app.store.removeObjs([o.id], 'Restore original text') },
  ],
  describe: describeText('Edited text'),
};

// ------------------------------------------------------------------ lines per page

const cache = new Map<string, Promise<PageLines>>();
const ready = new Map<string, PageLines>();

function linesFor(app: App, pageId: string): Promise<PageLines> {
  let p = cache.get(pageId);
  if (!p) {
    p = app.getTextItems(pageId).then((items) => {
      const res = groupLines(items);
      ready.set(pageId, res);
      return res;
    });
    p.catch(() => cache.delete(pageId));
    cache.set(pageId, p);
  }
  return p;
}

const overlap = (a: Rect, b: Rect) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const hh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && hh > 0 ? (w * hh) / Math.max(1e-6, b.w * b.h) : 0;
};

/** An existing edit whose cover hides this line. */
const editFor = (page: Page, line: Rect) => page.objs.find((o) => o.type === 'textedit' && o.cover && overlap(o.cover, line) > 0.6) as TextObj | undefined;

function drawLines(el: HTMLElement, pv: PageView, app: App) {
  el.replaceChildren();
  if (app.activeTool !== EDIT_TEXT_TOOL) return;
  const res = ready.get(pv.id);
  if (!res) {
    void linesFor(app, pv.id).then(() => app.activeTool === EDIT_TEXT_TOOL && drawLines(el, pv, app)).catch(() => {});
    return;
  }
  const s = pv.scale;
  const page = app.store.page(pv.id) || pv.page;
  const frag = document.createDocumentFragment();
  for (const l of res.lines) {
    if (editFor(page, l)) continue;
    const d = h('div', { class: 'edit-line-box' });
    Object.assign(d.style, { left: `${(l.x - 1) * s}px`, top: `${(l.y - 1) * s}px`, width: `${(l.w + 2) * s}px`, height: `${(l.h + 2) * s}px` });
    frag.append(d);
  }
  el.append(frag, h('div', { class: 'edit-line-hover', hidden: true }));
}

export const linesLayer: PageLayer = {
  id: LINES_LAYER,
  z: 30,
  render: (el, pv, app) => drawLines(el, pv, app),
};

/** Redraw the outlines on every visible page (tool switched, objects changed). */
export function refreshLineLayers(app: App) {
  for (const pv of app.viewer.views.values()) {
    const el = pv.layers.get(LINES_LAYER);
    if (el && pv.visible) drawLines(el, pv, app);
  }
}

function showHover(pv: PageView, line: TextLine | null) {
  const el = pv.layers.get(LINES_LAYER)?.querySelector<HTMLElement>('.edit-line-hover');
  if (!el) return;
  el.hidden = !line;
  if (!line) return;
  const s = pv.scale;
  Object.assign(el.style, { left: `${(line.x - 1.5) * s}px`, top: `${(line.y - 1.5) * s}px`, width: `${(line.w + 3) * s}px`, height: `${(line.h + 3) * s}px` });
}

let hoverPv: PageView | null = null;

// ------------------------------------------------------------------ creating an edit

/** Background and text colours of a line, sampled from the rendered page canvas. */
function sampleColors(pv: PageView, r: Rect): { bg: string; fg: string } {
  const c = pv.canvas;
  const page = pv.page;
  const fallback = { bg: '#ffffff', fg: '#000000' };
  if (!c || !c.width || !c.height || !page.w || !page.h) return fallback;
  const kx = c.width / page.w, ky = c.height / page.h;
  const m = 3;
  const X0 = Math.max(0, Math.floor((r.x - m) * kx)), Y0 = Math.max(0, Math.floor((r.y - m) * ky));
  const X1 = Math.min(c.width, Math.ceil((r.x + r.w + m) * kx)), Y1 = Math.min(c.height, Math.ceil((r.y + r.h + m) * ky));
  if (X1 - X0 < 2 || Y1 - Y0 < 2) return fallback;
  try {
    const ctx = c.getContext('2d');
    if (!ctx) return fallback;
    const data = ctx.getImageData(X0, Y0, X1 - X0, Y1 - Y0).data;
    return analyseColors(data, X1 - X0, Y1 - Y0, {
      x0: Math.floor(r.x * kx) - X0,
      y0: Math.floor(r.y * ky) - Y0,
      x1: Math.ceil((r.x + r.w) * kx) - X0,
      y1: Math.ceil((r.y + r.h) * ky) - Y0,
    });
  } catch {
    return fallback;
  }
}

/** Font name, flags and ascent of a pdf.js font (from the document's loaded fonts). */
async function fontDetails(app: App, page: Page, fontName: string | undefined) {
  const out = { name: '', bold: false, italic: false, black: false, ascent: 0.8, fallback: '' };
  if (!fontName) return out;
  try {
    const src = app.store.source(page.src);
    const pp = await getPdfPage(src, page.index);
    let f: any = null;
    try {
      if (pp.commonObjs.has(fontName)) f = pp.commonObjs.get(fontName);
    } catch {
      f = null;
    }
    let ascent: number | undefined = f?.ascent;
    let descent: number | undefined = f?.descent;
    if (typeof ascent !== 'number') {
      const tc: any = await pp.getTextContent();
      const st = tc.styles?.[fontName] || {};
      ascent = st.ascent;
      descent = st.descent;
      out.fallback = st.fontFamily || '';
    }
    // Same rule as the core text extraction, so the baseline is recovered exactly.
    out.ascent = typeof ascent === 'number' && ascent > 0 ? ascent : descent ? 1 + descent : 0.8;
    if (f) {
      out.name = String(f.name || '');
      out.bold = !!f.bold;
      out.italic = !!f.italic;
      out.black = !!f.black;
      out.fallback = out.fallback || String(f.fallbackName || '');
    }
  } catch (err) {
    console.warn('[inkpad] edit: font details unavailable', err);
  }
  return out;
}

async function createEdit(app: App, pv: PageView, line: TextLine, caret: { x: number; y: number }) {
  const page = app.store.page(pv.id);
  if (!page) return;
  const it = mainItem(line);
  const fd = it.origin === 'pdf' ? await fontDetails(app, page, it.fontName) : { name: '', bold: false, italic: false, black: false, ascent: 0.8, fallback: '' };
  const font = guessFont(fd.name || it.fontName || '', `${it.fontFamily || ''} ${fd.fallback}`, fd);
  const size = Math.round((it.fontSize || it.h || line.size) * 10) / 10;
  const baseline = it.y + it.h * fd.ascent;
  const top = Math.min(line.y, baseline - 0.85 * size) - 0.5;
  const bottom = Math.max(line.y + line.h, baseline + 0.25 * size) + 0.5;
  const cover = { x: line.x - 1, y: top, w: line.w + 2, h: bottom - top };
  const colors = sampleColors(pv, { x: line.x, y: Math.max(line.y, baseline - 0.8 * size), w: line.w, h: Math.min(line.h, size) });
  const o: TextObj = {
    id: uid('te'),
    type: 'textedit',
    x: line.x,
    y: 0,
    w: 1,
    h: 1,
    text: line.text,
    original: line.text,
    family: font.family,
    size,
    bold: font.bold,
    italic: font.italic,
    underline: false,
    color: colors.fg,
    align: 'left',
    lineHeight: 1.2,
    padding: 0,
    widthMode: 'auto',
    cover,
    coverColor: colors.bg,
    author: app.author(),
    created: Date.now(),
  };
  o.y = baseline - baselineOffset(o);
  syncTextSize(o);
  const st = app.store;
  const before = st.checkpoint();
  page.objs.push(o);
  startEditing(app, o.id, { isNew: true, before, caret });
}

function handleClick(app: App, e: ToolEvent, res: PageLines) {
  const line = lineAt(res, e.x, e.y);
  if (!line) {
    if (rotatedAt(res, e.x, e.y)) app.ui.toast('Rotated text can’t be edited. Add a text box or white-out instead.', { kind: 'info' });
    return;
  }
  const page = app.store.page(e.page.id) || e.page;
  const existing = editFor(page, line);
  const caret = { x: e.ev.clientX, y: e.ev.clientY };
  if (existing) {
    startEditing(app, existing.id, { caret });
    return;
  }
  createEdit(app, e.pv, line, caret).catch((err) => app.reportError('Could not edit that text', err));
}

export function editTextTool(): Tool {
  return {
    id: EDIT_TEXT_TOOL,
    mode: 'edit',
    label: 'Edit text',
    icon: TextCursorInput,
    shortcut: 'Shift+E',
    order: 5,
    sticky: true,
    cursor: 'text',
    hint: 'Click a line of text to change it. The original is covered and replaced by the new text.',
    activate(app) {
      cache.clear();
      ready.clear();
      refreshLineLayers(app);
    },
    deactivate(app) {
      hoverPv = null;
      queueMicrotask(() => refreshLineLayers(app));
    },
    pointerHover(e) {
      const res = ready.get(e.page.id);
      if (hoverPv && hoverPv !== e.pv) showHover(hoverPv, null);
      hoverPv = e.pv;
      if (!res) {
        void linesFor(e.app, e.page.id).catch(() => {});
        return;
      }
      const line = e.hit ? null : lineAt(res, e.x, e.y);
      showHover(e.pv, line && !editFor(e.page, line) ? line : null);
    },
    pointerDown(e) {
      const { app } = e;
      if (e.hit) {
        if (isTextObj(e.hit) && !e.hit.locked) {
          startEditing(app, e.hit.id, { caret: { x: e.ev.clientX, y: e.ev.clientY } });
          return true;
        }
        return false;
      }
      const res = ready.get(e.page.id);
      if (res) {
        if (!lineAt(res, e.x, e.y) && !rotatedAt(res, e.x, e.y)) return false;
        handleClick(app, e, res);
        return true;
      }
      linesFor(app, e.page.id)
        .then((r) => handleClick(app, e, r))
        .catch((err) => app.reportError('Could not read the text on this page', err));
      return true;
    },
  };
}
