/**
 * UI kit shared by every feature: DOM helper, toasts, dialogs, a generic form dialog,
 * context menus, progress overlay and colour swatches. Styles live in src/styles/app.css
 * (classes prefixed `ui-`). Never use window.alert/confirm/prompt.
 */
import type { MenuItem } from './registry';
import { esc } from './util';

type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, any> & { class?: string; style?: string | Partial<CSSStyleDeclaration>; dataset?: Record<string, string> };

/**
 * Create an element. `h('button', {class:'ui-btn', onclick: fn}, 'Save')`.
 * Props starting with `on` become listeners; `html` sets innerHTML (trusted markup only).
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K];
export function h(tag: string, props?: Props | null, ...children: Child[]): HTMLElement;
export function h(tag: string, props?: Props | null, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') typeof v === 'string' ? (el.style.cssText = v) : Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

/** Element from trusted SVG markup (icons). */
export function svgEl(markup: string, cls = 'ui-icon'): HTMLElement {
  const span = document.createElement('span');
  span.className = cls;
  span.innerHTML = markup;
  return span;
}

// ------------------------------------------------------------------ two fingers

/**
 * Two fingers on `el`. `move` gets how far apart they are compared with the start (2 = twice as far) and how far their
 * middle has moved, and `end` is called when one lifts. A single finger is left to the browser, which scrolls with it.
 */
export function onTwoFingers(el: HTMLElement, on: { start(x: number, y: number): void; move(k: number, dx: number, dy: number): void; end(): void }) {
  let from: { ids: number[]; dist: number; x: number; y: number } | null = null;
  const place = ([a, b]: Touch[]) => ({ dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
  const still = (e: TouchEvent) => Array.from(e.touches).filter((t) => from!.ids.includes(t.identifier)).sort((a, b) => a.identifier - b.identifier);
  const move = (e: TouchEvent) => {
    if (e.cancelable) e.preventDefault();
    const now = still(e);
    if (now.length < 2) return;
    const p = place(now);
    on.move(p.dist / from!.dist, p.x - from!.x, p.y - from!.y);
  };
  el.addEventListener('touchstart', (e) => {
    const fingers = Array.from(e.touches).filter((t) => el.contains(t.target as Node) || !(t.target as Node).isConnected);
    // Not cancelable means the browser is already scrolling with the first finger. Next to a stylus it is a resting hand.
    if (from || fingers.length !== 2 || !e.cancelable || Array.from(e.touches).some((t) => (t as any).touchType === 'stylus')) return;
    e.preventDefault();
    from = { ids: fingers.map((t) => t.identifier), ...place(fingers) };
    // The events go to the elements that were touched, even after a redraw has taken those off the page.
    const touched = [...new Set(fingers.map((t) => t.target as HTMLElement))];
    const end = (ev: TouchEvent) => {
      if (still(ev).length === 2) return; // a third finger
      from = null;
      for (const t of touched) {
        t.removeEventListener('touchmove', move);
        t.removeEventListener('touchend', end);
        t.removeEventListener('touchcancel', end);
      }
      on.end();
    };
    for (const t of touched) {
      t.addEventListener('touchmove', move, { passive: false });
      t.addEventListener('touchend', end);
      t.addEventListener('touchcancel', end);
    }
    on.start(from.x, from.y);
  }, { passive: false });
}

// ------------------------------------------------------------------ toasts

/**
 * Reword help text for touch screens: "click" becomes "tap", and sentences about keys are left out.
 * Text is returned as it is when a mouse is in use.
 */
export function touchText(s: string, touch = document.documentElement.hasAttribute('data-touch')): string {
  if (!touch) return s;
  const kept = s.split(/(?<=[.!?])\s+/).filter((part) => !/\b(Press|Hold) (Enter|Return|Esc|Shift|Space|Alt|Option|Delete)\b/i.test(part));
  return (kept.length ? kept.join(' ') : s)
    .replace(/\bEsc or click\b/g, 'Tap')
    .replace(/\b([Dd])ouble-click/g, '$1ouble-tap')
    .replace(/\bRight-click\b/g, 'Touch and hold')
    .replace(/\bright-click\b/g, 'touch and hold')
    .replace(/\bClick(ing)?\b/g, (_, ing) => (ing ? 'Tapping' : 'Tap'))
    .replace(/\bclick(ing)?\b/g, (_, ing) => (ing ? 'tapping' : 'tap'));
}

let toastHost: HTMLElement | null = null;
export interface ToastOptions {
  kind?: 'info' | 'success' | 'warn' | 'error';
  ms?: number; // 0 = sticky until closed
  action?: { label: string; run: () => void };
}
/** Show a transient message. Returns a function that closes it. */
export function toast(message: string, opts: ToastOptions = {}): () => void {
  if (!toastHost) {
    toastHost = h('div', { class: 'ui-toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const el = h('div', { class: `ui-toast ui-toast-${opts.kind || 'info'}` }, h('span', null, message));
  const close = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 200);
  };
  if (opts.action) el.append(h('button', { class: 'ui-toast-action', onclick: () => { opts.action!.run(); close(); } }, opts.action.label));
  el.append(h('button', { class: 'ui-toast-x', 'aria-label': 'Dismiss', onclick: close }, '×'));
  toastHost.append(el);
  const ms = opts.ms ?? (opts.kind === 'error' ? 7000 : 3200);
  if (ms) setTimeout(close, ms);
  return close;
}

// ------------------------------------------------------------------ modal dialogs

export interface DialogAction {
  label: string;
  /** Return false to keep the dialog open. */
  run?: () => boolean | void | Promise<boolean | void>;
  primary?: boolean;
  danger?: boolean;
  /** Value the dialog resolves with (default: label). */
  value?: string;
}

export interface DialogOptions {
  title: string;
  body?: HTMLElement | string;
  actions?: DialogAction[];
  width?: number;
  /** Value returned when dismissed with Esc / backdrop. Default null. */
  dismissValue?: string | null;
  /** Element to focus first. */
  focus?: HTMLElement;
  className?: string;
}

export interface DialogHandle {
  el: HTMLElement;
  body: HTMLElement;
  close(value?: string | null): void;
  result: Promise<string | null>;
}

/**
 * Close a layer at a press on the layer itself rather than on what it holds. A finger or stylus sends a click as well
 * once it lifts, and that would press whatever is underneath if the layer were gone by then. So wait for the click.
 */
export function onPressOutside(layer: HTMLElement, close: () => void) {
  let pressed = false;
  layer.addEventListener('pointerdown', (e) => {
    pressed = e.target === layer;
    if (pressed && e.pointerType !== 'touch' && e.pointerType !== 'pen') close();
  });
  layer.addEventListener('click', (e) => {
    if (pressed && e.target === layer) close();
  });
}

/** Open a modal dialog. Resolves with the clicked action's value or null. */
export function dialog(o: DialogOptions): DialogHandle {
  const backdrop = h('div', { class: 'ui-backdrop' });
  const body = h('div', { class: 'ui-dialog-body' });
  if (typeof o.body === 'string') body.innerHTML = o.body;
  else if (o.body) body.append(o.body);
  const footer = h('div', { class: 'ui-dialog-actions' });
  const box = h('div', { class: `ui-dialog ${o.className || ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title, style: o.width ? `width:min(${o.width}px, 94vw)` : '' },
    h('div', { class: 'ui-dialog-head' }, h('h2', null, o.title), h('button', { class: 'ui-dialog-x', 'aria-label': 'Close', onclick: () => close(o.dismissValue ?? null) }, '×')),
    body,
    footer,
  );
  backdrop.append(box);
  let resolve!: (v: string | null) => void;
  const result = new Promise<string | null>((r) => (resolve = r));
  const prevFocus = document.activeElement as HTMLElement | null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(o.dismissValue ?? null);
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
      const primary = (o.actions || []).find((a) => a.primary);
      if (primary) {
        e.preventDefault();
        void click(primary);
      }
    }
  };
  function close(v: string | null = null) {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    prevFocus?.focus?.();
    resolve(v);
  }
  async function click(a: DialogAction) {
    const r = await a.run?.();
    if (r === false) return;
    close(a.value ?? a.label);
  }
  for (const a of o.actions || [{ label: 'OK', primary: true }]) {
    footer.append(h('button', { class: `ui-btn ${a.primary ? 'ui-btn-primary' : ''} ${a.danger ? 'ui-btn-danger' : ''}`, onclick: () => click(a) }, a.label));
  }
  onPressOutside(backdrop, () => close(o.dismissValue ?? null));
  document.addEventListener('keydown', onKey, true);
  document.body.append(backdrop);
  requestAnimationFrame(() => (o.focus || (body.querySelector('input,select,textarea,button') as HTMLElement) || (footer.querySelector('.ui-btn-primary') as HTMLElement))?.focus());
  return { el: box, body, close, result };
}

/** Yes/no question. */
export async function confirmDialog(title: string, message: string, o: { ok?: string; cancel?: string; danger?: boolean } = {}): Promise<boolean> {
  const d = dialog({
    title,
    body: h('p', null, message),
    actions: [{ label: o.cancel || 'Cancel', value: 'no' }, { label: o.ok || 'OK', primary: true, danger: o.danger, value: 'yes' }],
  });
  return (await d.result) === 'yes';
}

/** Ask for one line of text. Resolves null when cancelled. */
export async function promptDialog(title: string, o: { label?: string; value?: string; placeholder?: string; type?: 'text' | 'password' | 'number' | 'url'; ok?: string; message?: string } = {}): Promise<string | null> {
  const input = h('input', { class: 'ui-input', type: o.type || 'text', value: o.value || '', placeholder: o.placeholder || '', autocomplete: o.type === 'password' ? 'current-password' : 'off' });
  const body = h('div', { class: 'ui-form' }, o.message ? h('p', null, o.message) : null, h('label', { class: 'ui-field' }, o.label ? h('span', null, o.label) : null, input));
  let value: string | null = null;
  const d = dialog({ title, body, focus: input, actions: [{ label: 'Cancel', value: '' }, { label: o.ok || 'OK', primary: true, run: () => { value = input.value; } }] });
  requestAnimationFrame(() => input.select());
  const r = await d.result;
  return r === null || r === '' ? null : value;
}

/** Three-way "save changes?" question. */
export async function saveChangesDialog(fileName: string): Promise<'save' | 'discard' | 'cancel'> {
  const d = dialog({
    title: 'Save changes?',
    body: h('p', null, `Do you want to save the changes you made to “${fileName}”? Your changes will be lost if you don’t save them.`),
    actions: [{ label: "Don't Save", value: 'discard', danger: true }, { label: 'Cancel', value: 'cancel' }, { label: 'Save', value: 'save', primary: true }],
    dismissValue: 'cancel',
  });
  return ((await d.result) as any) || 'cancel';
}

// ------------------------------------------------------------------ form dialog

export type FieldSpec =
  | { key: string; label: string; kind: 'text' | 'password' | 'number' | 'url' | 'textarea' | 'date'; value?: any; placeholder?: string; min?: number; max?: number; step?: number; help?: string; required?: boolean }
  | { key: string; label: string; kind: 'select' | 'radio'; value?: any; options: { value: string; label: string }[]; help?: string }
  | { key: string; label: string; kind: 'checkbox'; value?: boolean; help?: string }
  | { key: string; label: string; kind: 'color'; value?: string; help?: string }
  | { key: string; label: string; kind: 'range'; value?: number; min: number; max: number; step?: number; help?: string; unit?: string }
  | { key: string; label: string; kind: 'file'; extensions?: string[]; help?: string }
  | { key: string; label: string; kind: 'heading' };

/**
 * Build a form inside a dialog and resolve with the values (or null if cancelled).
 * `validate` may return an error message to keep the dialog open.
 */
export async function formDialog(o: {
  title: string;
  fields: FieldSpec[];
  ok?: string;
  intro?: string;
  width?: number;
  validate?: (v: Record<string, any>) => string | void;
  onChange?: (v: Record<string, any>, form: HTMLElement) => void;
}): Promise<Record<string, any> | null> {
  const form = h('div', { class: 'ui-form' });
  if (o.intro) form.append(h('p', { class: 'ui-intro' }, o.intro));
  const getters: Record<string, () => any> = {};
  const err = h('p', { class: 'ui-error', hidden: true });
  for (const f of o.fields) {
    if (f.kind === 'heading') {
      form.append(h('h3', { class: 'ui-form-heading' }, f.label));
      continue;
    }
    let input: HTMLElement;
    if (f.kind === 'textarea') {
      const t = h('textarea', { class: 'ui-input', rows: 4, placeholder: (f as any).placeholder || '' });
      t.value = f.value ?? '';
      input = t;
      getters[f.key] = () => t.value;
    } else if (f.kind === 'select') {
      const s = h('select', { class: 'ui-input' }, f.options.map((op) => h('option', { value: op.value }, op.label)));
      if (f.value !== undefined) s.value = String(f.value);
      input = s;
      getters[f.key] = () => s.value;
    } else if (f.kind === 'radio') {
      const name = 'r' + Math.random().toString(36).slice(2);
      input = h('div', { class: 'ui-radios' }, f.options.map((op) => h('label', null, h('input', { type: 'radio', name, value: op.value, checked: String(f.value) === op.value }), ' ', op.label)));
      getters[f.key] = () => (input.querySelector('input:checked') as HTMLInputElement)?.value;
    } else if (f.kind === 'checkbox') {
      const c = h('input', { type: 'checkbox', checked: !!f.value });
      form.append(h('label', { class: 'ui-check' }, c, h('span', null, f.label)));
      if (f.help) form.append(h('small', { class: 'ui-help' }, f.help));
      getters[f.key] = () => c.checked;
      c.addEventListener('change', () => o.onChange?.(values(), form));
      continue;
    } else if (f.kind === 'color') {
      const c = h('input', { type: 'color', class: 'ui-color', value: f.value || '#000000' });
      input = c;
      getters[f.key] = () => c.value;
    } else if (f.kind === 'range') {
      const out = h('output', null, `${f.value ?? f.min}${f.unit || ''}`);
      const r = h('input', { type: 'range', min: f.min, max: f.max, step: f.step ?? 1, value: f.value ?? f.min });
      r.addEventListener('input', () => (out.textContent = `${r.value}${f.unit || ''}`));
      input = h('div', { class: 'ui-range' }, r, out);
      getters[f.key] = () => Number(r.value);
    } else if (f.kind === 'file') {
      const label = h('span', { class: 'ui-file-name' }, 'No file chosen');
      let picked: { name: string; bytes: Uint8Array } | null = null;
      const btn = h('button', { class: 'ui-btn', type: 'button' }, 'Choose…');
      btn.addEventListener('click', async () => {
        const { app } = await import('./app');
        const files = await app.platform.pickFiles({ extensions: f.extensions });
        if (files[0]) {
          picked = files[0];
          label.textContent = files[0].name;
          o.onChange?.(values(), form);
        }
      });
      input = h('div', { class: 'ui-file' }, btn, label);
      getters[f.key] = () => picked;
    } else {
      const i = h('input', { class: 'ui-input', type: f.kind, value: f.value ?? '', placeholder: (f as any).placeholder || '', min: (f as any).min, max: (f as any).max, step: (f as any).step });
      input = i;
      getters[f.key] = () => (f.kind === 'number' ? (i.value === '' ? null : Number(i.value)) : i.value);
    }
    input.addEventListener('input', () => o.onChange?.(values(), form));
    input.addEventListener('change', () => o.onChange?.(values(), form));
    form.append(h('label', { class: 'ui-field' }, h('span', null, f.label), input, (f as any).help ? h('small', { class: 'ui-help' }, (f as any).help) : null));
  }
  form.append(err);
  const values = () => Object.fromEntries(Object.entries(getters).map(([k, g]) => [k, g()]));
  let result: Record<string, any> | null = null;
  const d = dialog({
    title: o.title,
    body: form,
    width: o.width ?? 460,
    actions: [
      { label: 'Cancel', value: '' },
      {
        label: o.ok || 'OK',
        primary: true,
        run: () => {
          const v = values();
          for (const f of o.fields) {
            if ((f as any).required && (v[f.key] === '' || v[f.key] === null || v[f.key] === undefined)) {
              err.textContent = `${f.label} is required.`;
              err.hidden = false;
              return false;
            }
          }
          const msg = o.validate?.(v);
          if (msg) {
            err.textContent = msg;
            err.hidden = false;
            return false;
          }
          result = v;
        },
      },
    ],
  });
  requestAnimationFrame(() => o.onChange?.(values(), form));
  const r = await d.result;
  return r ? result : null;
}

// ------------------------------------------------------------------ context menu

let openMenu: HTMLElement | null = null;
export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

/** Show a menu at client coordinates. */
export function contextMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const menu = h('div', { class: 'ui-menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') {
      menu.append(h('div', { class: 'ui-menu-sep' }));
      continue;
    }
    const b = h('button', { class: `ui-menu-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', disabled: !!it.disabled },
      h('span', { class: 'ui-menu-check' }, it.checked ? '✓' : ''),
      it.icon ? svgEl(it.icon, 'ui-icon ui-menu-icon') : null,
      h('span', { class: 'ui-menu-label' }, it.label),
      it.shortcut ? h('span', { class: 'ui-menu-kbd' }, prettyShortcut(it.shortcut)) : null,
    );
    b.addEventListener('click', () => {
      closeMenu();
      it.run();
    });
    menu.append(b);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  openMenu = menu;
  (menu.querySelector('button:not([disabled])') as HTMLElement)?.focus();
  const onDown = (e: Event) => {
    if (!menu.contains(e.target as Node)) {
      closeMenu();
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    const btns = [...menu.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      closeMenu();
      document.removeEventListener('keydown', onKey, true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      btns[(i + 1) % btns.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      btns[(i - 1 + btns.length) % btns.length]?.focus();
    }
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  });
}

/** Menu anchored under an element. */
export function dropdown(anchor: HTMLElement, items: MenuItem[]) {
  const r = anchor.getBoundingClientRect();
  contextMenu(r.left, r.bottom + 4, items);
}

// ------------------------------------------------------------------ progress

export interface ProgressHandle {
  set(fraction: number | null, text?: string): void;
  /** True once the user pressed Cancel. */
  readonly cancelled: boolean;
  close(): void;
}

/** Blocking progress overlay for long operations. `fraction` null = indeterminate. */
export function progress(title: string, o: { cancellable?: boolean } = {}): ProgressHandle {
  const bar = h('div', { class: 'ui-progress-bar' }, h('div', { class: 'ui-progress-fill' }));
  const text = h('p', { class: 'ui-progress-text' }, '');
  let cancelled = false;
  const box = h('div', { class: 'ui-dialog ui-progress', role: 'alertdialog', 'aria-label': title }, h('div', { class: 'ui-dialog-head' }, h('h2', null, title)), h('div', { class: 'ui-dialog-body' }, bar, text));
  if (o.cancellable) box.append(h('div', { class: 'ui-dialog-actions' }, h('button', { class: 'ui-btn', onclick: () => { cancelled = true; text.textContent = 'Cancelling…'; } }, 'Cancel')));
  const backdrop = h('div', { class: 'ui-backdrop ui-backdrop-progress' }, box);
  const shown = setTimeout(() => document.body.append(backdrop), 120); // avoid flashes for quick work
  const fill = bar.firstChild as HTMLElement;
  return {
    set(f, t) {
      bar.classList.toggle('indeterminate', f === null);
      if (f !== null) fill.style.width = `${Math.round(Math.max(0, Math.min(1, f)) * 100)}%`;
      if (t !== undefined) text.textContent = t;
    },
    get cancelled() {
      return cancelled;
    },
    close() {
      clearTimeout(shown);
      backdrop.remove();
    },
  };
}

// ------------------------------------------------------------------ misc

export const SWATCHES = ['#111111', '#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#12a594', '#0090ff', '#2a4dff', '#8e4ec6', '#ffffff'];
export const HIGHLIGHT_SWATCHES = ['#ffe14d', '#7ee787', '#79c0ff', '#ff9bce', '#ffb86b'];

/** Mod = ⌘ on Mac, Ctrl elsewhere. */
export const isMac = /mac/i.test(navigator.platform || navigator.userAgent);

export function prettyShortcut(s: string) {
  if (!isMac) return s.replace(/Mod/g, 'Ctrl');
  return s.replace(/Mod\+?/g, '⌘').replace(/Shift\+?/g, '⇧').replace(/Alt\+?/g, '⌥').replace(/Ctrl\+?/g, '⌃');
}

/** True when keyboard focus is in a text field (so global shortcuts should not fire). */
export function isTyping(target: EventTarget | null = document.activeElement) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** Match a KeyboardEvent against a shortcut string like 'Mod+Shift+S' or 'h'. */
export function matchShortcut(e: KeyboardEvent, s: string) {
  const parts = s.split('+');
  const key = parts.pop()!.toLowerCase();
  const want = { mod: parts.includes('Mod'), shift: parts.includes('Shift'), alt: parts.includes('Alt'), ctrl: parts.includes('Ctrl') };
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (want.mod !== mod) return false;
  if (want.shift !== e.shiftKey) return false;
  if (want.alt !== e.altKey) return false;
  if (isMac && want.ctrl !== e.ctrlKey) return false;
  const k = e.key.toLowerCase();
  return k === key || (key === 'plus' && (k === '+' || k === '=')) || (key === 'minus' && k === '-') || e.code.toLowerCase() === `key${key}` || e.code.toLowerCase() === `digit${key}`;
}

export { esc };
