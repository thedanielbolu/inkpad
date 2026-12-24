/**
 * App essentials: command palette (Mod+K), keyboard shortcuts (Mod+/), settings (Mod+,), About,
 * autosave & recovery, and (web only) an "Install app" offer. The start screen itself is drawn by
 * the core shell; this feature never replaces it.
 */
import { Command as CommandIcon, Info, Keyboard, MonitorDown, Settings } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import { openAbout } from './about';
import { K } from './kit';
import { togglePalette } from './palette';
import { applyAppearance, applyDefaultZoom, applyRecentPrefs, hiddenRecents, openPreferences } from './prefs';
import { installRecovery } from './recovery';
import { openShortcuts } from './shortcuts';
import './style.css';

const always = () => true;
const noModal = () => !document.querySelector('.ui-backdrop');

/** Web only: keep the browser's install prompt and offer it once as a toast action. */
function installPrompt(app: App) {
  if (app.platform.kind !== 'web' || typeof window === 'undefined') return;
  let deferred: any = null;
  const install = async () => {
    const e = deferred;
    if (!e) return;
    deferred = null;
    try {
      await e.prompt();
      const choice = await e.userChoice;
      if (choice?.outcome === 'accepted') app.ui.toast('InkPad is installed.', { kind: 'success' });
    } catch (err) {
      console.warn('[inkpad] install prompt failed', err);
    }
  };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    if (app.settings.get(K.installOffered, false)) return;
    app.settings.set(K.installOffered, true);
    app.ui.toast('Install InkPad to open it like any other app, in its own window.', { ms: 12000, action: { label: 'Install app', run: () => void install() } });
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
  });
  app.registerCommand({ id: 'home-install', label: 'Install App…', menu: 'help', icon: MonitorDown, keywords: 'pwa install desktop app window', enabled: () => !!deferred, run: () => install() });
}

const feature: Feature = {
  id: 'home',
  install(app) {
    // Appearance first, so the first paint already uses the chosen theme.
    applyAppearance(app.settings.get(K.appearance, 'system'));

    app.registerCommand({ id: 'command-palette', label: 'Command Palette…', menu: 'tools', shortcut: 'Mod+K', icon: CommandIcon, keywords: 'search run find action', enabled: always, run: () => togglePalette(app) });
    app.registerCommand({ id: 'shortcuts', label: 'Keyboard Shortcuts', menu: 'help', shortcut: 'Mod+/', icon: Keyboard, keywords: 'keys hotkeys help', enabled: noModal, run: () => void openShortcuts(app) });
    app.registerCommand({ id: 'preferences', label: 'Settings…', menu: 'file', shortcut: 'Mod+,', icon: Settings, keywords: 'preferences options author theme dark light zoom units', enabled: noModal, run: () => void openPreferences(app) });
    app.registerCommand({ id: 'about', label: 'About InkPad', menu: 'help', icon: Info, keywords: 'version licence license credits', enabled: noModal, run: () => void openAbout(app) });

    // Launcher rows (Tools tab). Shortcuts here are for display; the commands own the keys.
    app.registerTool({ id: 'home-palette', mode: 'tools', label: 'Command palette', icon: CommandIcon, order: 900, shortcut: 'Mod+K', action: (a) => void a.run('command-palette') });
    app.registerTool({ id: 'home-shortcuts', mode: 'tools', label: 'Keyboard shortcuts', icon: Keyboard, order: 901, shortcut: 'Mod+/', action: (a) => void a.run('shortcuts') });
    app.registerTool({ id: 'home-settings', mode: 'tools', label: 'Settings', icon: Settings, order: 902, shortcut: 'Mod+,', action: (a) => void a.run('preferences') });

    // "Flatten comments when saving".
    app.registerExportHook({
      id: 'home-prefs',
      order: 10,
      beforeExport(opts) {
        if (opts.purpose === 'save' && app.settings.get(K.flatten, false)) opts.flattenAnnotations = true;
      },
    });

    app.on('settings', ({ key, value }) => {
      if (key === K.appearance) applyAppearance(value);
      if (key === K.recentLimit || key === K.recentHidden) applyRecentPrefs(app);
    });

    installRecovery(app);
    installPrompt(app);

    app.on('ready', () => {
      // Registered after the viewer's own 'doc' handler, which resets the zoom to fit width.
      app.store.on('doc', () => {
        applyDefaultZoom(app);
        // A file opened again comes back to the recent list.
        const path = app.store.filePath;
        if (path && hiddenRecents(app).includes(path)) app.settings.set(K.recentHidden, hiddenRecents(app).filter((p) => p !== path));
      });
      app.on('saved', ({ path }) => {
        if (path && hiddenRecents(app).includes(path)) app.settings.set(K.recentHidden, hiddenRecents(app).filter((p) => p !== path));
      });
      // The start screen lists recent files asynchronously: apply the limit when rows appear.
      const home = app.shell?.home;
      if (home) {
        new MutationObserver(() => applyRecentPrefs(app)).observe(home, { childList: true, subtree: true });
        applyRecentPrefs(app);
      }
    });
  },
};

export default feature;
