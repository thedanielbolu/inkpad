/**
 * Settings (command id 'preferences', Mod+,): author name, default zoom, appearance, units,
 * flatten-on-save, autosave & recovery, recent files limit, and clearing saved signatures and recents.
 * Every control applies at once (Mac style); the dialog only has "Done".
 */
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import { K, row, section, segmented, selectEl, switchEl } from './kit';
import { clearAllSnapshots } from './recovery';

export type Appearance = 'system' | 'light' | 'dark';
export type DefaultZoom = 'fit-width' | 'fit-page' | 'actual';

/** Force light or dark (or follow the system). Sets color-scheme so light-dark() tokens follow. */
export function applyAppearance(mode: Appearance | string) {
  const root = document.documentElement;
  if (mode === 'light' || mode === 'dark') {
    root.style.colorScheme = mode;
    root.dataset.theme = mode;
  } else {
    root.style.colorScheme = '';
    delete root.dataset.theme;
  }
}

/** Apply the default zoom to a freshly opened document. */
export function applyDefaultZoom(app: App) {
  if (!app.store.isOpen || !app.viewer) return;
  const z = app.settings.get<DefaultZoom>(K.zoom, 'fit-width');
  if (z === 'fit-page') app.viewer.setZoom('fit-page');
  else if (z === 'actual') app.viewer.setZoom(1);
}

export const RECENT_CHOICES = [0, 3, 5, 8];

/** Recent files hidden by "Clear…" (the desktop list itself can only be cleared from File › Open Recent). */
export function hiddenRecents(app: App): string[] {
  const v = app.settings.get<unknown>(K.recentHidden, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Hide recent-file rows on the start screen beyond the limit or cleared by the user. */
export function applyRecentPrefs(app: App) {
  const home = app.shell?.home;
  if (!home) return;
  const limit = Number(app.settings.get(K.recentLimit, 8));
  const hidden = new Set(hiddenRecents(app));
  const rows = [...home.querySelectorAll<HTMLElement>('.m-item[title], .home-recent-item[title]')];
  if (!rows.length) return;
  let shown = 0;
  for (const r of rows) {
    const show = !hidden.has(r.getAttribute('title') || '') && shown < limit;
    if (show) shown++;
    const target = (r.closest('li') as HTMLElement | null) || r;
    if (target.hidden !== !show) target.hidden = !show;
  }
  const section = rows[0].closest('.m-section') as HTMLElement | null;
  if (section && section.hidden !== !shown) section.hidden = !shown;
  const title = home.querySelector<HTMLElement>('.home-recent-title');
  if (title && title.hidden !== !shown) title.hidden = !shown;
}

/** Paths currently listed as recent files (desktop). */
async function recentPaths(app: App): Promise<string[]> {
  try {
    return (await app.platform.getRecent()).map((r) => r.path);
  } catch {
    return [];
  }
}

async function clearPrivateData(app: App) {
  const ok = await app.ui.confirmDialog(
    'Clear saved signatures and recent files?',
    'Your saved signatures and initials are deleted from this device, and the recent files list on the start screen is emptied. Your PDFs are not changed.',
    { ok: 'Clear', danger: true },
  );
  if (!ok) return;
  app.settings.set('fillsign.library', undefined);
  app.settings.set(K.paletteRecent, undefined);
  const paths = await recentPaths(app);
  app.settings.set(K.recentHidden, [...new Set([...hiddenRecents(app), ...paths])].slice(-200));
  applyRecentPrefs(app);
  app.ui.toast('Cleared saved signatures and recent files.', { kind: 'success' });
}

export function openPreferences(app: App) {
  const s = app.settings;
  const set = (key: string, v: any) => s.set(key, v);

  const author = h('input', { class: 'ui-input home-input', type: 'text', placeholder: 'Me', 'aria-label': 'Author name', autocomplete: 'name', spellcheck: 'false' });
  author.value = s.get<string>(K.author, '');
  author.addEventListener('input', () => set(K.author, author.value.trim()));

  const zoom = selectEl('Default zoom', [
    { value: 'fit-width', label: 'Fit width' },
    { value: 'fit-page', label: 'Fit page' },
    { value: 'actual', label: '100%' },
  ], s.get(K.zoom, 'fit-width'), (v) => set(K.zoom, v));

  const appearance = segmented<Appearance>('Appearance', [
    { value: 'system', label: 'System' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ], s.get<Appearance>(K.appearance, 'system'), (v) => set(K.appearance, v));

  const units = selectEl('Units', [
    { value: 'in', label: 'Inches' },
    { value: 'mm', label: 'Millimetres' },
    { value: 'pt', label: 'Points' },
  ], s.get(K.units, 'in'), (v) => set(K.units, v));

  const flatten = switchEl('Flatten comments when saving', !!s.get(K.flatten, false), (v) => set(K.flatten, v));

  const recovery = switchEl('Keep a recovery copy while editing', s.get<boolean>(K.recovery, true) !== false, (v) => {
    set(K.recovery, v);
    if (!v) void clearAllSnapshots();
  });

  const limit = selectEl('Recent files', RECENT_CHOICES.map((n) => ({ value: String(n), label: n === 0 ? 'None' : String(n) })), String(s.get(K.recentLimit, 8)), (v) => {
    set(K.recentLimit, Number(v));
    applyRecentPrefs(app);
  });

  const clearBtn = h('button', { type: 'button', class: 'm-row home-row home-row-notile home-row-action', onclick: () => void clearPrivateData(app) },
    h('span', { class: 'm-row-title home-row-title home-danger' }, 'Clear saved signatures and recent files…'),
  );

  const body = h('div', { class: 'home-stack' },
    section('Comments', [row('Author name', author, { detail: 'Shown on comments and replies you add.' })]),
    section('Viewing', [
      row('Default zoom', zoom),
      row('Appearance', appearance),
      row('Units', units, { detail: 'Used for sizes and positions.' }),
    ]),
    section('Saving', [
      row('Flatten comments when saving', flatten, { detail: 'Comments become part of the page and can no longer be edited.' }),
      row('Keep a recovery copy while editing', recovery, { detail: 'Unsaved changes are stored on this device every 20 seconds.' }),
    ]),
    section('Privacy', [row('Recent files on the start screen', limit), clearBtn]),
  );

  const d = app.ui.dialog({
    title: 'Settings',
    body,
    width: 520,
    className: 'home-dlg',
    actions: [{ label: 'Done', primary: true }],
    focus: author,
  });
  void d.result.then(() => {
    // Commit a pending author edit (input events already saved it; this trims trailing spaces).
    set(K.author, author.value.trim());
  });
  return d;
}
