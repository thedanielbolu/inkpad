import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, Settings } from '../src/core/app';
import feature from '../src/features/home';
import { paletteItems } from '../src/features/home/palette';
import { shortcutGroups } from '../src/features/home/shortcuts';
import { applyAppearance } from '../src/features/home/prefs';
import { keyParts } from '../src/features/home/kit';

const key = (el: Element, k: string, o: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const tick = () => new Promise((r) => setTimeout(r, 0));

// Some Node versions expose a disabled localStorage. Exercise actual reads and writes.
function sharedStorage() {
  const data = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => { data.set(key, value); });
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem });
  return setItem;
}

describe('home feature wiring', () => {
  const app = new App();
  app.registerMode({ id: 'view', label: 'View', order: 0 });
  app.registerMode({ id: 'comment', label: 'Comment', order: 10 });
  app.registerMode({ id: 'tools', label: 'Tools', order: 60 });
  app.registerTool({ id: 'select', mode: 'all', label: 'Select', icon: '<svg></svg>', shortcut: 'v' });
  app.registerTool({ id: 'markup-highlight', mode: 'comment', label: 'Highlight', icon: '<svg></svg>', shortcut: 'u' });
  const ran: string[] = [];
  app.registerCommand({ id: 'open', label: 'Open…', menu: 'file', shortcut: 'Mod+O', enabled: () => true, run: () => void ran.push('open') });
  app.registerCommand({ id: 'zoom-in', label: 'Zoom In', menu: 'view', shortcut: 'Mod+Plus', run: () => void ran.push('zoom-in') });
  feature.install(app);
  const reg = app.registry;

  afterEach(() => {
    vi.unstubAllGlobals();
    document.querySelectorAll('.ui-backdrop, .home-pal-layer').forEach((e) => e.remove());
  });

  it('registers the menu commands with their shortcuts, usable with no document open', () => {
    expect(reg.commands.get('preferences')?.shortcut).toBe('Mod+,');
    expect(reg.commands.get('shortcuts')?.shortcut).toBe('Mod+/');
    expect(reg.commands.get('command-palette')?.shortcut).toBe('Mod+K');
    expect(reg.commands.has('about')).toBe(true);
    for (const id of ['preferences', 'shortcuts', 'command-palette', 'about']) expect(app.commandEnabled(id)).toBe(true);
    const launch = reg.tools.filter((t) => t.mode === 'tools' && t.id.startsWith('home-'));
    expect(launch.length).toBeGreaterThanOrEqual(3);
    expect(launch.every((t) => !!t.action)).toBe(true);
  });

  it('lists only enabled commands in the palette, without itself', () => {
    const items = paletteItems(app).map((i) => i.id);
    expect(items).toContain('cmd:open');
    expect(items).toContain('cmd:preferences');
    expect(items).not.toContain('cmd:zoom-in'); // needs a document
    expect(items).not.toContain('cmd:command-palette');
    expect(items.some((i) => i.startsWith('tool:'))).toBe(false); // tools need a document
  });

  it('opens the palette, filters, runs with Enter and remembers it', async () => {
    await app.run('command-palette');
    const input = document.querySelector<HTMLInputElement>('.home-pal-input')!;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    input.value = 'open';
    input.dispatchEvent(new Event('input'));
    const first = document.querySelector('.home-pal-item')!;
    expect(first.textContent).toContain('Open');
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(first.id);
    key(input, 'Enter');
    expect(document.querySelector('.home-pal-layer')).toBeNull();
    await tick();
    expect(ran).toContain('open');
    expect(app.settings.get('home.paletteRecent', [])[0]).toBe('cmd:open');
  });

  it('moves with the arrows and closes with Esc or Mod+K', async () => {
    await app.run('command-palette');
    const input = document.querySelector<HTMLInputElement>('.home-pal-input')!;
    const items = () => [...document.querySelectorAll('.home-pal-item')];
    expect(items()[0].getAttribute('aria-selected')).toBe('true');
    key(input, 'ArrowDown');
    expect(items()[1].getAttribute('aria-selected')).toBe('true');
    key(input, 'ArrowUp');
    key(input, 'ArrowUp');
    expect(items().at(-1)!.getAttribute('aria-selected')).toBe('true');
    key(input, 'Escape');
    expect(document.querySelector('.home-pal-layer')).toBeNull();
    await app.run('command-palette');
    expect(document.querySelector('.home-pal-layer')).not.toBeNull();
    await app.run('command-palette'); // toggles
    expect(document.querySelector('.home-pal-layer')).toBeNull();
  });

  it('gives way to a dialog opened while it is showing', async () => {
    await app.run('command-palette');
    expect(document.querySelector('.home-pal-layer')).not.toBeNull();
    app.ui.dialog({ title: 'Something else' });
    await tick();
    expect(document.querySelector('.home-pal-layer')).toBeNull();
  });

  it('shows no-match text for nonsense queries', async () => {
    await app.run('command-palette');
    const input = document.querySelector<HTMLInputElement>('.home-pal-input')!;
    input.value = 'qqqzzz';
    input.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('.home-pal-item')).toHaveLength(0);
    expect(document.querySelector<HTMLElement>('.home-pal-empty')!.hidden).toBe(false);
    key(input, 'Escape');
  });

  it('builds the shortcut list from the registry plus viewer keys', () => {
    const groups = shortcutGroups(app);
    const titles = groups.map((g) => g.title);
    expect(titles).toContain('Every tool set');
    expect(titles).toContain('Comment tools');
    expect(titles).toContain('File menu');
    expect(titles.at(-1)).toBe('Pages and selection');
    const comment = groups.find((g) => g.title === 'Comment tools')!;
    expect(comment.rows).toEqual([{ label: 'Highlight', keys: ['u'] }]);
    const viewer = groups.at(-1)!.rows.map((r) => r.label).join(' ');
    expect(viewer).toMatch(/pan/i);
    expect(viewer).toMatch(/Delete/);
    expect(viewer).toMatch(/Zoom/);
  });

  it('opens the shortcuts dialog and filters it', async () => {
    void app.run('shortcuts');
    await tick();
    const dlg = document.querySelector('.home-keys-dlg')!;
    expect(dlg).not.toBeNull();
    const filter = dlg.querySelector<HTMLInputElement>('.home-keys-filter')!;
    filter.value = 'highlight';
    filter.dispatchEvent(new Event('input'));
    const visible = [...dlg.querySelectorAll<HTMLElement>('.home-keys-row')].filter((r) => !r.hidden);
    expect(visible).toHaveLength(1);
    expect(visible[0].textContent).toContain('Highlight');
  });

  it('shows kbd parts', () => {
    expect(keyParts('Shift+T').at(-1)).toBe('T');
    expect(keyParts('Mod++')).toHaveLength(2);
    expect(keyParts('v')).toEqual(['V']);
  });

  it('applies settings: appearance, flatten on save', async () => {
    applyAppearance('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    app.settings.set('home.appearance', 'light');
    expect(document.documentElement.dataset.theme).toBe('light');
    app.settings.set('home.appearance', 'system');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.style.colorScheme).toBe('');

    const hook = reg.exportHooks.find((h) => h.id === 'home-prefs')!;
    const opts: any = { purpose: 'save' };
    await hook.beforeExport!(opts, app);
    expect(opts.flattenAnnotations).toBeUndefined();
    app.settings.set('home.flattenOnSave', true);
    await hook.beforeExport!(opts, app);
    expect(opts.flattenAnnotations).toBe(true);
    const print: any = { purpose: 'print' };
    await hook.beforeExport!(print, app);
    expect(print.flattenAnnotations).toBeUndefined();
    app.settings.set('home.flattenOnSave', false);
  });

  it('does not restore private data cleared by another window on the next settings change', () => {
    sharedStorage();
    app.settings.set('fillsign.library', ['saved']);
    const other = new Settings(() => {});
    app.settings.set('fillsign.library', undefined);
    other.set('recentLimit', 5);
    expect(new Settings(() => {}).get('fillsign.library', null)).toBeNull();
  });

  it('closing an unchanged dialog keeps author edits made in a second window', async () => {
    sharedStorage();
    app.settings.set('author', 'First');
    await app.run('preferences');
    const other = new Settings(() => {});
    other.set('author', 'Second');
    document.querySelector<HTMLButtonElement>('.home-dlg .ui-btn-primary')!.click();
    await tick();
    expect(new Settings(() => {}).get('author', '')).toBe('Second');
  });

  it('keeps the recovery opt-out when a storage write fails and another setting changes', () => {
    const write = sharedStorage();
    const settings = new Settings(() => {});
    settings.set('home.recovery', true);
    write.mockImplementationOnce(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    settings.set('home.recovery', false);
    settings.set('units', 'mm');
    expect(settings.get('home.recovery', true)).toBe(false);
    expect(new Settings(() => {}).get('home.recovery', true)).toBe(false);
  });

  it('settings dialog writes the author name and appearance', async () => {
    void app.run('preferences');
    await tick();
    const dlg = document.querySelector('.home-dlg')!;
    const author = dlg.querySelector<HTMLInputElement>('.home-input')!;
    author.value = 'Ada Lovelace';
    author.dispatchEvent(new Event('input'));
    expect(app.author()).toBe('Ada Lovelace');
    const dark = [...dlg.querySelectorAll<HTMLButtonElement>('.home-seg-btn')].find((b) => b.dataset.value === 'dark')!;
    dark.click();
    expect(app.settings.get('home.appearance', '')).toBe('dark');
    expect(dark.getAttribute('aria-checked')).toBe('true');
    const sw = [...dlg.querySelectorAll<HTMLInputElement>('.home-switch')];
    expect(sw.length).toBe(2);
    app.settings.set('home.appearance', 'system');
  });

  it('about shows the version and opens GitHub through the platform', async () => {
    const spy = vi.spyOn(app.platform, 'openExternal').mockImplementation(() => {});
    void app.run('about');
    await tick();
    const dlg = document.querySelector('.home-about-dlg')!;
    expect(dlg.textContent).toMatch(/Version \d+\.\d+\.\d+/);
    expect(dlg.textContent).toContain('by Nidelabs');
    expect(dlg.textContent).toContain('Apache-2.0');
    dlg.querySelector<HTMLButtonElement>('.home-row-link')!.click();
    expect(spy).toHaveBeenCalledWith('https://github.com/thedanielbolu/inkpad');
  });
});
