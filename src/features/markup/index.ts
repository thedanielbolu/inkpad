/**
 * Text markup: Highlight (u), Underline (Shift+U), Strike-out (Shift+K), Squiggly.
 *
 * The tools make the pdf.js text layer selectable. Dragging across text makes a native selection;
 * on release the selection's line boxes become one 'markup' object per page (one undo step) and the
 * selection is cleared. Dragging the Highlight tool from a spot with no text draws an area highlight.
 * Text already selected when a tool is picked is marked straight away (like Acrobat).
 *
 * Highlight colour is painted in a page layer under the text layer whose element uses
 * `mix-blend-mode: multiply` (the object layer is an isolated stacking context, so blending inside it
 * would not reach the page). Each highlight multiplies like the saved /Highlight appearance.
 */
import { Highlighter, Strikethrough, Underline, Waves } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature, ObjectType, PropSpec, Tool, ToolEvent } from '../../core/registry';
import type { Obj, Rect } from '../../core/types';
import { uid } from '../../core/util';
import { openThread } from '../comments/thread';
import { cleanRects, hitRects, lineWidthFor, markupPolylines, unionOf } from './geom';
import {
  DEFAULT_COLOR,
  describeMarkup,
  HIGHLIGHT_COLORS,
  KIND_LABEL,
  KIND_VERB,
  kindOf,
  kindOfTool,
  LINE_COLORS,
  MARKUP_KINDS,
  normalizeText,
  OBJ_TYPE,
  sanitizeColor,
  TOOL_ID,
  type MarkupKind,
} from './model';
import { exportMarkup } from './pdf';
import './style.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
let theApp: App | null = null;

/** True while one of the markup tools is active (existing markups then let text selection through). */
function markupToolActive() {
  return !!theApp && !!kindOfTool(theApp.activeTool);
}

function toolProps(kind: MarkupKind): PropSpec[] {
  const palette = kind === 'highlight' ? HIGHLIGHT_COLORS : LINE_COLORS;
  return [
    { key: 'color', label: 'Color', kind: 'color', options: palette.map((c) => ({ value: c, label: c })), default: DEFAULT_COLOR[kind] },
    { key: 'opacity', label: 'Opacity', kind: 'range', min: 0.1, max: 1, step: 0.05, default: 1 },
  ];
}

/** Create markup objects from the current text selection. Returns how many were made. */
export function markSelection(app: App, kind: MarkupKind): number {
  const groups = app.viewer?.textSelectionRects() || [];
  const made: { pageId: string; o: Obj }[] = [];
  const toolId = TOOL_ID[kind];
  const color = sanitizeColor(app.toolProp(toolId, 'color'), DEFAULT_COLOR[kind]);
  const opacity = Number(app.toolProp(toolId, 'opacity')) || 1;
  const now = Date.now();
  for (const g of groups) {
    const rects = cleanRects(g.rects);
    if (!rects.length || !app.store.page(g.pageId)) continue;
    const u = unionOf(rects);
    made.push({
      pageId: g.pageId,
      o: { id: uid('o'), type: OBJ_TYPE, kind, rects, text: normalizeText(g.text), color, opacity: opacity < 1 ? opacity : undefined, author: app.author(), created: now, modified: now, ...u },
    });
  }
  window.getSelection()?.removeAllRanges();
  if (!made.length) return 0;
  const pages = [...new Set(made.map((m) => m.pageId))];
  app.store.transact(KIND_LABEL[kind], (s) => {
    for (const m of made) s.pages.find((p) => p.id === m.pageId)?.objs.push(m.o);
  }, { pages });
  return made.length;
}

function areaHighlight(e: ToolEvent, kind: MarkupKind) {
  const { app, pv } = e;
  const s = () => app.viewer.scale;
  const x0 = e.x, y0 = e.y;
  const box = document.createElement('div');
  box.className = 'markup-preview';
  box.style.background = sanitizeColor(app.toolProp(TOOL_ID[kind], 'color'), DEFAULT_COLOR[kind]);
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
    const opacity = Number(app.toolProp(TOOL_ID[kind], 'opacity')) || 1;
    const rr = cleanRects([r]);
    app.store.addObj(pv.page.id, {
      type: OBJ_TYPE, kind, area: true, rects: rr, text: '', color: sanitizeColor(app.toolProp(TOOL_ID[kind], 'color'), DEFAULT_COLOR[kind]),
      opacity: opacity < 1 ? opacity : undefined, author: app.author(), modified: Date.now(), ...unionOf(rr),
    }, { label: 'Area highlight', select: false });
  });
}

function makeTool(kind: MarkupKind, icon: string, shortcut: string | undefined, order: number): Tool {
  return {
    id: TOOL_ID[kind],
    mode: 'comment',
    label: KIND_LABEL[kind],
    icon,
    order,
    shortcut,
    textSelect: true,
    sticky: true,
    cursor: 'text',
    hint: kind === 'highlight' ? 'Drag across text to highlight it, or drag over an empty area to highlight a region.' : `Drag across text to ${KIND_VERB[kind]} it.`,
    props: toolProps(kind),
    activate(app) {
      // Text selected before choosing the tool gets marked right away.
      if (app.store.isOpen && markSelection(app, kind)) app.ui.toast(`${KIND_LABEL[kind]} added`, { ms: 1500 });
    },
    pointerDown(e) {
      const target = e.ev.target as HTMLElement | null;
      const onText = !!target && e.pv.textLayer.contains(target) && target !== e.pv.textLayer && !target.classList.contains('endOfContent');
      if (!onText && kind === 'highlight' && !e.hit) {
        areaHighlight(e, kind);
        return true;
      }
      // Native text selection runs; mark it on release.
      const up = () => {
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        setTimeout(() => markSelection(e.app, kind), 0);
      };
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
      return false;
    },
  };
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

const colorSpec = (kind: 'highlight' | 'line'): PropSpec => ({
  key: 'color',
  label: 'Color',
  kind: 'color',
  options: (kind === 'highlight' ? HIGHLIGHT_COLORS : LINE_COLORS).map((c) => ({ value: c, label: c })),
  when: (o: Obj) => (kindOf(o) === 'highlight') === (kind === 'highlight'),
});

const markupType: ObjectType = {
  type: OBJ_TYPE,
  label: 'Text markup',
  isComment: true,
  resizable: false,
  movable: false,
  props: [
    colorSpec('highlight'),
    colorSpec('line'),
    { key: 'kind', label: 'Type', kind: 'select', options: MARKUP_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] })), when: (o: Obj) => !o.area },
  ],
  describe: (o) => describeMarkup(o),
  hitTest(o, x, y) {
    if (markupToolActive()) return false;
    return hitRects(Array.isArray(o.rects) ? o.rects : [], x, y);
  },
  render(o, el, ctx) {
    const kind = kindOf(o);
    const color = sanitizeColor(o.color, DEFAULT_COLOR[kind]);
    const rects: Rect[] = Array.isArray(o.rects) ? o.rects : [];
    el.classList.add('markup-obj', `markup-${kind}`);
    const w = Math.max(0.01, o.w), h = Math.max(0.01, o.h);
    const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: '100%', preserveAspectRatio: 'none', class: 'markup-svg', 'aria-hidden': 'true' });
    if (kind === 'highlight') {
      // Colour is painted by the multiply page layer; this element carries selection and labels.
    } else {
      for (const r of rects) {
        for (const pl of markupPolylines(kind, r)) {
          root.append(svg('polyline', { points: pl.map((p) => `${p[0] - o.x},${p[1] - o.y}`).join(' '), fill: 'none', stroke: color, 'stroke-width': lineWidthFor(r), 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter' }));
        }
      }
    }
    el.append(root);
    el.setAttribute('role', 'img');
    const label = describeMarkup(o, 120);
    el.setAttribute('aria-label', label);
    el.title = [label, o.comment ? String(o.comment) : '', o.author ? `— ${o.author}` : ''].filter(Boolean).join('\n');
    void ctx;
  },
  onDoubleClick(o) {
    openThread(o.id, 'text');
  },
  export: (o, ctx) => exportMarkup(o, ctx),
};

/** Paint every highlight of a page (page coordinates) into the multiply layer. */
function renderHighlightLayer(el: HTMLElement, pageId: string, app: App) {
  el.classList.add('markup-layer');
  const page = app.store.page(pageId);
  const marks = page ? page.objs.filter((o) => o.type === OBJ_TYPE && kindOf(o) === 'highlight' && Array.isArray(o.rects)) : [];
  if (!page || !marks.length) {
    el.replaceChildren();
    return;
  }
  const root = svg('svg', { viewBox: `0 0 ${page.w} ${page.h}`, width: '100%', height: '100%', preserveAspectRatio: 'none', class: 'markup-svg', 'aria-hidden': 'true' });
  for (const o of marks) {
    const g = svg('g', { fill: sanitizeColor(o.color, DEFAULT_COLOR.highlight), class: 'markup-hl' });
    if (typeof o.opacity === 'number' && o.opacity < 1) g.setAttribute('opacity', String(o.opacity));
    for (const r of o.rects as Rect[]) g.append(svg('rect', { x: r.x, y: r.y, width: r.w, height: r.h }));
    root.append(g);
  }
  el.replaceChildren(root);
}

function refreshHighlightLayers(app: App, pages: string[] | 'all') {
  const ids = pages === 'all' ? app.store.pages.map((p) => p.id) : pages;
  for (const id of ids) {
    const el = app.viewer?.pageView(id)?.layers.get('markup');
    if (el) renderHighlightLayer(el, id, app);
  }
}

const feature: Feature = {
  id: 'markup',
  install(app) {
    theApp = app;
    app.registerObjectType(markupType);
    app.registerPageLayer({ id: 'markup', z: 10, render: (el, pv) => renderHighlightLayer(el, pv.id, app) });
    app.store.on('change', (c) => {
      if (c.pages) refreshHighlightLayers(app, c.pages);
    });
    app.registerTool(makeTool('highlight', Highlighter, 'u', 20));
    app.registerTool(makeTool('underline', Underline, 'Shift+U', 21));
    app.registerTool(makeTool('strikeout', Strikethrough, 'Shift+K', 22));
    app.registerTool(makeTool('squiggly', Waves, undefined, 23));
  },
};

export default feature;
