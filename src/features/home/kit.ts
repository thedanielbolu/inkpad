/**
 * Small UI helpers shared by the Settings, Keyboard shortcuts and About dialogs. They emit both
 * Mercury classes (m-section, m-card, m-row...; styled only under <html data-ui="mercury">) and
 * home-* classes (styled in style.css for the classic web look), so one tree fits both designs.
 */
import { h, isMac } from '../../core/ui';

type Kid = Node | string | null | undefined | false;

/** Settings keys owned by this feature (plus the shared 'author', 'units' and 'recentLimit'). */
export const K = {
  author: 'author',
  units: 'units',
  recentLimit: 'recentLimit',
  zoom: 'home.defaultZoom',
  appearance: 'home.appearance',
  flatten: 'home.flattenOnSave',
  recovery: 'home.recovery',
  recentHidden: 'home.recentHidden',
  paletteRecent: 'home.paletteRecent',
  installOffered: 'home.installOffered',
} as const;

/** A titled group of rows on a card. */
export function section(label: string | null, rows: Kid[], extra = ''): HTMLElement {
  return h('section', { class: `m-section home-sec ${extra}`.trim() },
    label ? h('h3', { class: 'm-section-label home-sec-label' }, label) : null,
    h('div', { class: 'm-card home-group' }, ...rows),
  );
}

/** A row: title (and optional detail line) on the left, a control or value on the right. */
export function row(title: string, end: Kid | Kid[], o: { detail?: string; tile?: { icon: string; color: string }; cls?: string } = {}): HTMLElement {
  return h('div', { class: `m-row home-row ${o.tile ? '' : 'home-row-notile'} ${o.cls || ''}`.trim() },
    o.tile ? h('span', { class: `m-tile m-tile-${o.tile.color}`, html: o.tile.icon }) : null,
    h('span', { class: 'm-item-text home-row-text' },
      h('span', { class: 'm-row-title home-row-title' }, title),
      o.detail ? h('span', { class: 'm-detail home-row-detail' }, o.detail) : null,
    ),
    h('span', { class: 'm-row-end home-row-end' }, ...(Array.isArray(end) ? end : [end])),
  );
}

/** On/off switch (a checkbox with role=switch, so Space toggles it and screen readers announce it). */
export function switchEl(label: string, on: boolean, onChange: (v: boolean) => void): HTMLInputElement {
  const c = h('input', { type: 'checkbox', role: 'switch', class: 'home-switch', 'aria-label': label });
  c.checked = on;
  c.addEventListener('change', () => onChange(c.checked));
  return c;
}

/** Segmented control (radio group). Arrow keys move the choice. */
export function segmented<T extends string>(label: string, options: { value: T; label: string }[], value: T, onChange: (v: T) => void): HTMLElement {
  const group = h('div', { class: 'home-seg', role: 'radiogroup', 'aria-label': label });
  const btns = options.map((op) =>
    h('button', { type: 'button', class: 'home-seg-btn', role: 'radio', dataset: { value: op.value }, onclick: () => pick(op.value, false) }, op.label),
  );
  const pick = (v: T, focus: boolean) => {
    value = v;
    btns.forEach((b) => {
      const on = b.dataset.value === v;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    onChange(v);
  };
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const d = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    pick(options[(i + d + options.length) % options.length].value, true);
  });
  group.append(...btns);
  btns.forEach((b) => {
    const on = b.dataset.value === value;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  return group;
}

/** A native select bound to a value. */
export function selectEl(label: string, options: { value: string; label: string }[], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select', { class: 'ui-input home-select', 'aria-label': label }, options.map((o) => h('option', { value: o.value }, o.label)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

/** Keys of a shortcut as <kbd> chips: 'Mod+Shift+S' → ⌘ ⇧ S on a Mac, Ctrl Shift S elsewhere. */
export function keyParts(shortcut: string): string[] {
  const names: Record<string, string> = isMac
    ? { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Plus: '+', Minus: '−' }
    : { Mod: 'Ctrl', Shift: 'Shift', Alt: 'Alt', Ctrl: 'Ctrl', Plus: '+', Minus: '−' };
  // Split on '+' but keep a literal '+' key ("Mod++").
  const parts = shortcut.split(/\+(?!$)/);
  return parts.map((p) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p));
}

export function kbd(shortcut: string): HTMLElement {
  return h('span', { class: 'home-kbd', 'aria-label': shortcut.replace(/Mod/g, isMac ? 'Command' : 'Control') }, keyParts(shortcut).map((k) => h('kbd', null, k)));
}
