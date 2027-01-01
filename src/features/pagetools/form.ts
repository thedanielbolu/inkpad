/** Small form widgets and the live page preview used by the page tool dialogs. */
import { ChevronLeft, ChevronRight } from 'lucide-static';
import type { App } from '../../core/app';
import { renderToCanvas } from '../../core/pdf';
import type { Page } from '../../core/types';
import { h, svgEl } from '../../core/ui';
import { type Unit, fromUnit, toUnit, unitStep } from './geometry';
import { PAGE_WHICH, type PageSel, selectPages } from './tokens';

let seq = 0;
const nextId = (p: string) => `pagetools-${p}-${++seq}`;

/** Labelled field (label wraps the control so clicks focus it). */
export function field(label: string, control: HTMLElement, help?: string, cls = '') {
  return h('label', { class: `ui-field ${cls}` }, h('span', null, label), control, help ? h('small', { class: 'ui-help' }, help) : null);
}

export function textInput(value: string, o: { placeholder?: string; label?: string; maxLength?: number } = {}) {
  const i = h('input', { class: 'ui-input', type: 'text', autocomplete: 'off', spellcheck: false, placeholder: o.placeholder || '', 'aria-label': o.label || null, maxLength: o.maxLength ?? 500 });
  i.value = value;
  return i;
}

export function numberInput(value: number, o: { min?: number; max?: number; step?: number; label?: string } = {}) {
  const i = h('input', { class: 'ui-input', type: 'number', min: o.min, max: o.max, step: o.step ?? 1, 'aria-label': o.label || null });
  i.value = String(value);
  return i;
}

/** Read a number input, clamped; `fallback` when empty or invalid. */
export function readNumber(i: HTMLInputElement, fallback: number, min = -Infinity, max = Infinity) {
  const n = i.value.trim() === '' ? NaN : Number(i.value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function selectInput<T extends string>(options: { value: T; label: string }[], value: T, label?: string) {
  const s = h('select', { class: 'ui-input', 'aria-label': label || null }, options.map((o) => h('option', { value: o.value }, o.label)));
  s.value = value;
  return s;
}

export function colorInput(value: string, label = 'Color') {
  const c = h('input', { type: 'color', class: 'ui-color pagetools-color', 'aria-label': label });
  c.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
  return c;
}

export function checkbox(label: string, checked: boolean) {
  const c = h('input', { type: 'checkbox', checked });
  const el = h('label', { class: 'ui-check' }, c, h('span', null, label));
  return { el, input: c };
}

export function rangeInput(value: number, min: number, max: number, step: number, fmt: (v: number) => string, label: string) {
  const r = h('input', { type: 'range', min, max, step, 'aria-label': label });
  r.value = String(value);
  const out = h('output', null, fmt(value));
  const sync = () => (out.textContent = fmt(Number(r.value)));
  r.addEventListener('input', sync);
  return { el: h('div', { class: 'ui-range' }, r, out), input: r, sync };
}

/** A segmented control (radio group of buttons). */
export function segmented<T extends string>(options: { value: T; label: string }[], value: T, label: string, onChange: (v: T) => void) {
  let cur = value;
  const btns = options.map((o) =>
    h('button', { type: 'button', class: 'pagetools-seg-btn', role: 'radio', 'aria-checked': String(o.value === cur), tabIndex: o.value === cur ? 0 : -1, onclick: () => set(o.value, true) }, o.label),
  );
  const el = h('div', { class: 'pagetools-seg', role: 'radiogroup', 'aria-label': label }, btns);
  el.addEventListener('keydown', (e) => {
    const i = options.findIndex((o) => o.value === cur);
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + options.length) % options.length;
    set(options[n].value, true);
    btns[n].focus();
  });
  function set(v: T, notify: boolean) {
    cur = v;
    options.forEach((o, i) => {
      btns[i].setAttribute('aria-checked', String(o.value === v));
      btns[i].tabIndex = o.value === v ? 0 : -1;
    });
    if (notify) onChange(v);
  }
  return { el, get: () => cur, set: (v: T) => set(v, false) };
}

/** Length input shown in the user's unit, stored in points. */
export function lengthInput(pt: number, u: Unit, label: string, min = 0) {
  const i = numberInput(toUnit(pt, u), { min: min === -Infinity ? undefined : toUnit(min, u), step: unitStep(u), label });
  return { input: i, get: (fallback = pt) => fromUnit(readNumber(i, toUnit(fallback, u), min === -Infinity ? -Infinity : toUnit(min, u)), u), set: (v: number) => (i.value = String(toUnit(v, u))) };
}

export const unitLabel = (u: Unit) => (u === 'in' ? 'in' : u === 'mm' ? 'mm' : 'pt');

/** Page selection: All / Odd / Even / Range (+ range text). */
export function pageSelInput(sel: PageSel, onChange: () => void) {
  const which = selectInput(PAGE_WHICH, sel.which, 'Pages');
  const range = textInput(sel.range, { placeholder: 'e.g. 1-3, 8, 10-', label: 'Page range' });
  const sync = () => (range.hidden = which.value !== 'range');
  which.addEventListener('change', () => {
    sync();
    if (which.value === 'range') range.focus();
    onChange();
  });
  range.addEventListener('input', onChange);
  sync();
  const el = h('div', { class: 'pagetools-pagesel' }, which, range);
  return {
    el,
    get: (): PageSel => ({ which: which.value as PageSel['which'], range: range.value.trim() }),
    /** Error message, or null when valid for `total` pages. */
    validate(total: number): string | null {
      const s = this.get();
      if (s.which === 'range' && !selectPages(s, total)) return `Enter pages between 1 and ${total}, for example 1-3, 8.`;
      if (s.which === 'even' && total < 2) return 'This document has no even pages.';
      return null;
    },
  };
}

/** A section with an uppercase caption (Mercury) or a small heading (classic). */
export function section(label: string, ...children: (HTMLElement | null)[]) {
  return h('section', { class: 'pagetools-section' }, h('h3', { class: 'pagetools-section-label' }, label), h('div', { class: 'pagetools-card' }, children));
}

export const row = (...children: (HTMLElement | null)[]) => h('div', { class: 'pagetools-row' }, children);

// ---------------------------------------------------------------- live page preview

export interface PreviewPaint {
  /** Fill the overlay of the previewed page (host covers the unrotated page box). */
  (host: HTMLElement, page: Page, index: number, scale: number): void;
}

/**
 * Renders a page of the document small, with the user's rotation, and an overlay painted by the
 * dialog. Has page navigation so odd/even and range choices can be checked.
 */
export class PagePreview {
  readonly el: HTMLElement;
  private stage: HTMLElement;
  private box: HTMLElement;
  private inner: HTMLElement;
  private canvas: HTMLCanvasElement;
  private overlay: HTMLElement;
  private label: HTMLElement;
  private prev: HTMLButtonElement;
  private next: HTMLButtonElement;
  private index: number;
  private scale = 1;
  private token = 0;

  constructor(private app: App, private paint: PreviewPaint, start?: Page, private maxW = 300, private maxH = 360) {
    const pages = app.store.pages;
    this.index = Math.max(0, start ? pages.findIndex((p) => p.id === start.id) : 0);
    this.canvas = h('canvas', { class: 'pagetools-preview-canvas', 'aria-hidden': 'true' });
    this.overlay = h('div', { class: 'pagetools-preview-overlay' });
    this.inner = h('div', { class: 'pagetools-preview-inner' }, this.canvas, this.overlay);
    this.box = h('div', { class: 'pagetools-preview-page' }, this.inner);
    this.stage = h('div', { class: 'pagetools-preview-stage', style: `height:${maxH}px` }, this.box);
    const id = nextId('preview');
    this.label = h('span', { class: 'pagetools-preview-label', id, 'aria-live': 'polite' });
    this.prev = h('button', { type: 'button', class: 'ui-btn pagetools-icon-btn', 'aria-label': 'Previous page', onclick: () => this.go(this.index - 1) }, svgEl(ChevronLeft));
    this.next = h('button', { type: 'button', class: 'ui-btn pagetools-icon-btn', 'aria-label': 'Next page', onclick: () => this.go(this.index + 1) }, svgEl(ChevronRight));
    this.el = h('div', { class: 'pagetools-preview', role: 'group', 'aria-label': 'Preview', 'aria-describedby': id }, this.stage, h('div', { class: 'pagetools-preview-nav' }, this.prev, this.label, this.next));
    this.go(this.index);
  }

  get page(): Page | undefined {
    return this.app.store.pages[this.index];
  }
  get pageIndex() {
    return this.index;
  }

  go(i: number) {
    const pages = this.app.store.pages;
    if (!pages.length) return;
    this.index = Math.max(0, Math.min(pages.length - 1, i));
    this.prev.disabled = this.index === 0;
    this.next.disabled = this.index === pages.length - 1;
    this.label.textContent = `Page ${this.index + 1} of ${pages.length}`;
    void this.renderPage();
  }

  private async renderPage() {
    const page = this.page;
    if (!page) return;
    const rot = page.rotate || 0;
    const swap = rot % 180 !== 0;
    const dw = swap ? page.h : page.w, dh = swap ? page.w : page.h;
    const s = Math.min(this.maxW / dw, this.maxH / dh);
    this.scale = s;
    const W = page.w * s, H = page.h * s;
    Object.assign(this.box.style, { width: `${dw * s}px`, height: `${dh * s}px` });
    const tf: Record<number, string> = { 0: 'none', 90: `rotate(90deg) translate(0, -${H}px)`, 180: `rotate(180deg) translate(-${W}px, -${H}px)`, 270: `rotate(270deg) translate(-${W}px, 0)` };
    Object.assign(this.inner.style, { width: `${W}px`, height: `${H}px`, transform: tf[rot] || 'none' });
    Object.assign(this.canvas.style, { width: `${W}px`, height: `${H}px` });
    this.update();
    const token = ++this.token;
    try {
      const off = document.createElement('canvas');
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const ok = await renderToCanvas(this.app.store.source(page.src), page.index, off, s * dpr, { leaveOut: this.app.removedAnnotations });
      if (!ok || token !== this.token) return;
      this.canvas.width = off.width;
      this.canvas.height = off.height;
      this.canvas.getContext('2d')?.drawImage(off, 0, 0);
      off.width = off.height = 0;
    } catch (err) {
      console.warn('[inkpad] pagetools preview failed', err);
    }
  }

  /** Repaint the overlay (call after any setting changes). */
  update() {
    const page = this.page;
    if (!page) return;
    try {
      this.paint(this.overlay, page, this.index, this.scale);
    } catch (err) {
      console.warn('[inkpad] pagetools preview overlay failed', err);
    }
  }

  destroy() {
    this.token++;
    this.canvas.width = this.canvas.height = 0;
  }
}

/** Two-column dialog body: preview on the left, settings on the right. */
export function layout(preview: HTMLElement, ...settings: (HTMLElement | null)[]) {
  return h('div', { class: 'pagetools-layout' }, h('div', { class: 'pagetools-layout-preview' }, preview), h('div', { class: 'pagetools-layout-form' }, settings));
}
