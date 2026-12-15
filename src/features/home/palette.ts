/**
 * Command palette (command id 'command-palette', Mod+K): a floating search box over the window
 * (a glass panel under the top strip in the Mac app). Fuzzy-matches commands, tools, tool sets and
 * "Go to page N"; arrows move, Enter runs, Esc closes; recently used items come first.
 */
import { Command as CommandIcon, FileText, LayoutGrid, Search } from 'lucide-static';
import type { App } from '../../core/app';
import type { Command } from '../../core/registry';
import { h, matchShortcut, svgEl } from '../../core/ui';
import { parsePageQuery, pushRecent, rankEntries, type PaletteEntry } from './fuzzy';
import { K, kbd } from './kit';

interface Item extends PaletteEntry {
  icon?: string;
  shortcut?: string;
  run: () => void;
}

const MENU_LABEL: Record<NonNullable<Command['menu']>, string> = {
  file: 'File',
  edit: 'Edit',
  view: 'View',
  document: 'Document',
  tools: 'Tools',
  help: 'Help',
};

let current: { close: (restoreFocus?: boolean) => void } | null = null;

function recentIds(app: App): string[] {
  const v = app.settings.get<unknown>(K.paletteRecent, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Everything the palette can run right now. */
export function paletteItems(app: App): Item[] {
  const items: Item[] = [];
  const open = app.store.isOpen;
  for (const c of app.registry.commands.values()) {
    if (c.id === 'command-palette' || c.id.startsWith('mode-')) continue;
    if (!app.commandEnabled(c.id)) continue;
    items.push({
      id: `cmd:${c.id}`,
      label: c.label.replace(/…$/, ''),
      keywords: [c.keywords, c.id.replace(/-/g, ' ')].filter(Boolean).join(' '),
      group: c.menu ? MENU_LABEL[c.menu] : 'Command',
      icon: c.icon,
      shortcut: c.shortcut,
      run: () => void app.run(c.id),
    });
  }
  if (!open) return items;
  const modeLabel = new Map(app.registry.modes.map((m) => [m.id, m.label]));
  for (const m of app.registry.modes) {
    items.push({
      id: `mode:${m.id}`,
      label: `${m.label} tools`.replace(/^Tools tools$/, 'All tools'),
      keywords: `mode tab ${m.label}`,
      group: 'Tool set',
      icon: m.icon || LayoutGrid,
      run: () => app.setMode(m.id),
    });
  }
  for (const t of app.registry.tools) {
    // Launcher rows in the Tools tab repeat commands that are already listed.
    if (t.action && t.mode === 'tools') continue;
    items.push({
      id: `tool:${t.id}`,
      label: t.label,
      keywords: [t.hint, t.id.replace(/-/g, ' ')].filter(Boolean).join(' '),
      group: t.mode === 'all' ? 'Tool' : `${modeLabel.get(t.mode) || 'Tool'}`,
      icon: t.icon,
      shortcut: t.shortcut,
      run: () => {
        if (!t.action && t.mode !== 'all' && t.mode !== app.activeMode && modeLabel.has(t.mode)) app.setMode(t.mode);
        app.setTool(t.id);
      },
    });
  }
  return items;
}

export function closePalette() {
  current?.close();
}

export function togglePalette(app: App) {
  if (current) return closePalette();
  // Never stack over a modal dialog.
  if (document.querySelector('.ui-backdrop')) return;
  openPalette(app);
}

function openPalette(app: App) {
  const mercury = !!app.shell?.mercury;
  const prevFocus = document.activeElement as HTMLElement | null;
  const all = paletteItems(app);
  const listId = 'home-pal-list';
  const input = h('input', {
    class: 'home-pal-input',
    type: 'text',
    placeholder: app.store.isOpen ? 'Search commands, tools or a page number' : 'Search commands',
    role: 'combobox',
    'aria-expanded': 'true',
    'aria-controls': listId,
    'aria-autocomplete': 'list',
    'aria-label': 'Search commands',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const list = h('div', { class: 'home-pal-list', id: listId, role: 'listbox', 'aria-label': 'Results' });
  const empty = h('p', { class: 'home-pal-empty', hidden: true }, 'No matches');
  const panel = h('div', { class: `home-pal${mercury ? ' m-glass' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette' },
    h('div', { class: 'home-pal-head' }, svgEl(Search, 'ui-icon home-pal-search'), input),
    list,
    empty,
    h('div', { class: 'home-pal-foot', 'aria-hidden': 'true' },
      h('span', null, h('kbd', null, '↑'), h('kbd', null, '↓'), ' to move'),
      h('span', null, h('kbd', null, '↵'), ' to run'),
      h('span', null, h('kbd', null, 'esc'), ' to close'),
    ),
  );
  const layer = h('div', { class: `home-pal-layer${mercury ? ' home-pal-mercury' : ''}` }, panel);

  let shown: Item[] = [];
  let active = 0;

  const setActive = (i: number, scroll = true) => {
    if (!shown.length) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    active = (i + shown.length) % shown.length;
    list.querySelectorAll('.home-pal-item').forEach((el, k) => {
      const on = k === active;
      el.classList.toggle('on', on);
      el.setAttribute('aria-selected', String(on));
      if (on) {
        input.setAttribute('aria-activedescendant', el.id);
        if (scroll) (el as HTMLElement).scrollIntoView?.({ block: 'nearest' });
      }
    });
  };

  const render = () => {
    const q = input.value;
    const results: Item[] = [];
    const n = app.store.isOpen ? parsePageQuery(q) : null;
    if (n !== null) {
      const total = app.store.pages.length;
      const page = Math.min(n, total);
      results.push({
        id: 'page',
        label: n <= total ? `Go to page ${n}` : `Go to last page (${total})`,
        group: `${total} page${total === 1 ? '' : 's'}`,
        icon: FileText,
        run: () => app.viewer.goToPage(page - 1),
      });
    }
    results.push(...rankEntries(all, q, recentIds(app), 60));
    shown = results;
    list.replaceChildren(
      ...results.map((it, i) =>
        h('div', {
          class: 'home-pal-item',
          id: `home-pal-opt-${i}`,
          role: 'option',
          'aria-selected': 'false',
          onpointermove: () => active !== i && setActive(i, false),
          onclick: () => runItem(it),
        },
          svgEl(it.icon || CommandIcon, 'ui-icon home-pal-icon'),
          h('span', { class: 'home-pal-label' }, it.label),
          it.group ? h('span', { class: 'home-pal-group' }, it.group) : null,
          it.shortcut ? kbd(it.shortcut) : null,
        ),
      ),
    );
    empty.hidden = results.length > 0;
    list.hidden = !results.length;
    setActive(0);
  };

  // Any modal dialog or progress overlay (from a shortcut pressed while searching) replaces the palette.
  const watch = new MutationObserver((recs) => {
    if (recs.some((r) => [...r.addedNodes].some((n) => n instanceof HTMLElement && n.classList.contains('ui-backdrop')))) close(false);
  });
  const close = (restoreFocus = true) => {
    if (current?.close !== close) return;
    current = null;
    watch.disconnect();
    layer.remove();
    if (restoreFocus && prevFocus && document.contains(prevFocus)) prevFocus.focus?.();
  };

  const runItem = (it: Item) => {
    close();
    if (it.id !== 'page') app.settings.set(K.paletteRecent, pushRecent(recentIds(app), it.id));
    // Let the palette disappear before the action (it may open a dialog that takes focus).
    setTimeout(() => {
      try {
        it.run();
      } catch (err) {
        app.reportError(`${it.label} failed`, err);
      }
    });
  };

  input.addEventListener('input', render);
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the search field
  panel.addEventListener('keydown', (e) => {
    let handled = true;
    if (e.key === 'Escape' || matchShortcut(e, 'Mod+K')) close();
    else if (e.key === 'ArrowDown') setActive(active + 1);
    else if (e.key === 'ArrowUp') setActive(active - 1);
    else if (e.key === 'PageDown') setActive(Math.min(active + 8, shown.length - 1));
    else if (e.key === 'PageUp') setActive(Math.max(active - 8, 0));
    else if (e.key === 'Enter' && !e.isComposing) {
      const it = shown[active];
      if (it) runItem(it);
    } else if (e.key === 'Tab') {
      /* keep focus in the search field */
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  layer.addEventListener('pointerdown', (e) => {
    if (e.target === layer) close(false);
  });
  input.addEventListener('blur', () => {
    // Clicking a result keeps focus logic simple: close only when focus leaves the palette entirely.
    setTimeout(() => {
      if (current?.close === close && !panel.contains(document.activeElement) && document.activeElement !== document.body) close(false);
    });
  });

  current = { close };
  document.body.append(layer);
  watch.observe(document.body, { childList: true });
  render();
  input.focus();
}
