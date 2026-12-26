/**
 * Application chrome: toolbar with mode tabs, tool strip, left panel rail, right properties
 * sidebar, status bar, start screen, keyboard shortcuts, clipboard, drag and drop.
 */
import { ArrowUpRight, ChevronDown, ChevronRight, Combine, Download, FileText, FolderOpen, Images, Menu, PanelLeft, PanelRight, Redo2, Save, Undo2 } from 'lucide-static';
import type { App } from '../core/app';
import { NATIVE_MENU_IDS } from '../core/menu-ids';
import type { Command, MenuItem, PropSpec, Tool } from '../core/registry';
import type { Obj, Page } from '../core/types';
import { SWATCHES, contextMenu, dialog, dropdown, h, isTyping, matchShortcut, prettyShortcut, svgEl, toast, touchText } from '../core/ui';
import { fmtBytes, isIOS } from '../core/util';
import { SelectionBar, touchActive } from './touch';
import { Viewer } from './viewer';

const MENU_ORDER: { id: Command['menu']; label: string }[] = [
  { id: 'file', label: 'File' },
  { id: 'edit', label: 'Edit' },
  { id: 'view', label: 'View' },
  { id: 'document', label: 'Document' },
  { id: 'tools', label: 'Tools' },
  { id: 'help', label: 'Help' },
];

export class Shell {
  readonly root: HTMLElement;
  readonly toolbar: HTMLElement;
  readonly strip: HTMLElement;
  readonly stage: HTMLElement;
  readonly left: HTMLElement;
  readonly right: HTMLElement;
  readonly rail: HTMLElement;
  readonly status: HTMLElement;
  /** Start screen container (no document open). Features may replace its content via setHome(). */
  readonly home: HTMLElement;
  private modeTabs: HTMLElement;
  private docTitle: HTMLElement;
  private zoomLabel: HTMLElement;
  private pageInput: HTMLInputElement;
  private pageCount: HTMLElement;
  private hintEl: HTMLElement;
  private infoEl: HTMLElement;
  private leftPanel: string | null = null;
  private rightTab = 'properties';
  private mountedPanels = new Map<string, HTMLElement>();
  private viewHosts = new Map<string, HTMLElement>();
  private propsEl: HTMLElement;
  private rightTabs: HTMLElement;
  private rightBody: HTMLElement;
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private pageSelection: (() => string[]) | null = null;
  private spaceHand: string | null = null;
  /** Mac app look (Mercury design): floating glass controls over a plain page, content on cards. */
  readonly mercury: boolean;
  private modeBar: HTMLElement | null = null;
  private bubble: HTMLElement | null = null;
  private launcher: HTMLElement | null = null;
  private hintMsg: HTMLElement | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;
  private lastMode = '';

  constructor(private app: App) {
    const desktop = app.platform.kind === 'desktop';
    // An iPad or iPhone has a real save window. Other browsers only download.
    const saves = desktop || isIOS();
    // The Mac app uses the Mercury design; `?ui=mercury` previews it in a browser.
    this.mercury = desktop || new URLSearchParams(location.search).get('ui') === 'mercury';
    if (this.mercury) document.documentElement.dataset.ui = 'mercury';
    this.docTitle = h('div', { class: 'tb-title' });
    this.modeTabs = h('nav', { class: 'tb-modes', role: 'tablist', 'aria-label': 'Tool sets' });
    this.zoomLabel = h('button', { class: 'tb-zoom-label', title: 'Zoom', onclick: (e: Event) => this.zoomMenu(e.currentTarget as HTMLElement) }, '100%');
    this.undoBtn = h('button', { class: 'tb-btn icon', title: `Undo (${prettyShortcut('Mod+Z')})`, 'aria-label': 'Undo', html: Undo2, onclick: () => app.run('undo') });
    this.redoBtn = h('button', { class: 'tb-btn icon', title: `Redo (${prettyShortcut('Mod+Shift+Z')})`, 'aria-label': 'Redo', html: Redo2, onclick: () => app.run('redo') });
    const menuBtn = h('button', { class: 'tb-btn icon tb-menu', title: 'Menu', 'aria-label': 'Menu', html: Menu, onclick: (e: Event) => this.webMenu(e.currentTarget as HTMLElement) });
    this.toolbar = h('header', { class: 'tb' },
      h('div', { class: 'tb-left' }, desktop ? null : menuBtn, desktop ? null : h('div', { class: 'tb-brand' }, 'InkPad'), this.docTitle),
      this.modeTabs,
      h('div', { class: 'tb-right' },
        this.undoBtn, this.redoBtn,
        h('div', { class: 'tb-zoom' },
          h('button', { class: 'tb-btn icon', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => app.run('zoom-out'), html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>' }),
          this.zoomLabel,
          h('button', { class: 'tb-btn icon', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => app.run('zoom-in'), html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>' }),
        ),
        h('button', { class: 'tb-btn icon', title: 'Sidebar', 'aria-label': 'Toggle sidebar', html: PanelLeft, onclick: () => this.toggleLeft() }),
        h('button', { class: 'tb-btn icon', title: 'Properties', 'aria-label': 'Toggle properties', html: PanelRight, onclick: () => this.toggleRight() }),
        h('button', { class: 'tb-btn primary', title: `Save (${prettyShortcut('Mod+S')})`, 'aria-label': saves ? 'Save' : 'Download PDF', onclick: () => app.run('save') }, svgEl(Save), h('span', null, saves ? 'Save' : 'Download')),
      ),
    );
    this.strip = h('div', { class: 'strip', role: 'toolbar', 'aria-label': 'Tools' });
    this.rail = h('nav', { class: 'rail', 'aria-label': 'Panels' });
    this.left = h('aside', { class: 'side side-left', hidden: true });
    this.home = h('div', { class: 'home' });
    this.stage = h('section', { class: 'stage' }, this.home);
    this.propsEl = h('div', { class: 'props' });
    this.rightTabs = h('div', { class: 'side-tabs' });
    this.rightBody = h('div', { class: 'side-body' }, this.propsEl);
    this.right = h('aside', { class: 'side side-right' }, this.rightTabs, this.rightBody);
    this.pageInput = h('input', { class: 'st-page', type: 'text', inputmode: 'numeric', 'aria-label': 'Page number', value: '1' });
    this.pageCount = h('span', { class: 'st-count' }, '/ 0');
    this.hintEl = h('span', { class: 'st-hint' });
    this.infoEl = h('span', { class: 'st-info' });
    this.status = h('footer', { class: 'status' },
      h('div', { class: 'st-nav' },
        h('button', { class: 'st-btn', 'aria-label': 'Previous page', onclick: () => app.run('prev-page') }, '‹'),
        this.pageInput, this.pageCount,
        h('button', { class: 'st-btn', 'aria-label': 'Next page', onclick: () => app.run('next-page') }, '›'),
      ),
      this.hintEl, this.infoEl,
    );
    if (this.mercury) {
      const zoomOut = h('button', { class: 'tb-btn icon', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => app.run('zoom-out'), html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/></svg>' });
      const zoomIn = h('button', { class: 'tb-btn icon', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => app.run('zoom-in'), html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>' });
      this.toolbar = h('header', { class: 'tb' },
        h('div', { class: 'tb-left' },
          desktop ? null : h('button', { class: 'm-gbtn m-glass', title: 'Menu', 'aria-label': 'Menu', html: Menu, onclick: (e: Event) => this.webMenu(e.currentTarget as HTMLElement) }),
          h('button', { class: 'm-gbtn m-glass', title: 'Sidebar', 'aria-label': 'Show or hide the sidebar', html: PanelLeft, onclick: () => this.toggleLeft() })),
        this.docTitle,
        h('div', { class: 'tb-right' },
          h('div', { class: 'm-gpair m-glass' }, this.undoBtn, this.redoBtn),
          h('div', { class: 'm-gpair m-glass tb-zoom' }, zoomOut, this.zoomLabel, zoomIn),
          h('button', { class: 'm-gbtn m-glass', title: 'Inspector', 'aria-label': 'Show or hide the inspector', html: PanelRight, onclick: () => this.toggleRight() }),
          h('button', { class: 'm-gsave m-glass', title: `Save (${prettyShortcut('Mod+S')})`, onclick: () => app.run('save') }, 'Save'),
        ),
      );
      this.bubble = h('div', { class: 'm-bubble', 'aria-hidden': 'true' });
      this.modeBar = h('nav', { class: 'm-modebar m-glass', role: 'tablist', 'aria-label': 'Tool sets' });
      this.modeBar.addEventListener('keydown', (e) => this.modeBarKey(e));
      this.hintMsg = h('div', { class: 'm-message m-glass', role: 'status', 'aria-live': 'polite', dataset: { shown: 'false' } });
      this.launcher = h('div', { class: 'm-launcher', hidden: true });
      this.strip.classList.add('m-glass', 'm-palette');
      this.status.classList.add('m-glass', 'm-status');
      this.stage.append(this.launcher, this.strip, this.hintMsg, this.status, this.modeBar);
      this.root = h('div', { class: 'app', dataset: { platform: app.platform.kind, os: app.platform.os, ui: 'mercury' } },
        this.toolbar,
        h('div', { class: 'main' }, h('div', { class: 'm-leftcard' }, this.rail, this.left), this.stage, this.right),
      );
    } else {
      this.root = h('div', { class: 'app', dataset: { platform: app.platform.kind, os: app.platform.os } },
        this.toolbar, this.strip,
        h('div', { class: 'main' }, this.rail, this.left, this.stage, this.right),
        this.status,
      );
    }
    this.right.hidden = app.settings.get('ui.rightHidden', false);
    if (window.matchMedia) {
      // A tablet starts with the inspector closed: the selection bar opens it when it is needed.
      const narrow = window.matchMedia(`${this.mercury ? '(max-width: 1024px)' : '(max-width: 900px)'}, (max-width: 1400px) and (pointer: coarse)`);
      const resize = () => { this.right.hidden = narrow.matches || app.settings.get('ui.rightHidden', false); };
      narrow.addEventListener('change', resize);
      resize();
    }
  }

  /** Build everything once features are installed. */
  mount(parent: HTMLElement) {
    const app = this.app;
    app.viewer = new Viewer(app);
    const pagesHost = h('div', { class: 'view-host', dataset: { view: 'pages' } }, app.viewer.el);
    this.viewHosts.set('pages', pagesHost);
    this.stage.prepend(pagesHost);
    new SelectionBar(app, this.stage);
    for (const v of app.registry.views) {
      const host = h('div', { class: 'view-host', dataset: { view: v.id }, hidden: true });
      this.viewHosts.set(v.id, host);
      this.stage.prepend(host);
      try {
        v.mount(host, app);
      } catch (err) {
        console.error('[inkpad] view mount failed', v.id, err);
      }
    }
    parent.append(this.root);
    this.renderModes();
    this.renderStrip();
    this.renderRail();
    this.renderRightTabs();
    this.renderProps();
    this.renderHome();
    this.updateDocState();
    this.bindEvents();
    // On phones the panels overlay the document, and on an upright tablet they take a third of it. Start with
    // the page visible.
    if (window.innerWidth <= (touchActive() ? 900 : this.mercury ? 0 : 700)) return;
    const firstLeft = app.settings.get<string | null>('ui.leftPanel', app.registry.panels.find((p) => p.side === 'left')?.id ?? null);
    if (firstLeft && app.registry.panels.some((p) => p.id === firstLeft)) this.showLeft(firstLeft);
  }

  // ------------------------------------------------------------------ public helpers

  /** Replace the start screen content. */
  setHome(el: HTMLElement) {
    this.home.replaceChildren(el);
  }

  refreshHome() {
    if (!this.home.querySelector('.home-recent, .m-section')) return;
    this.home.replaceChildren();
    this.renderHome();
  }

  /** Let a view (Organize, thumbnails) report which pages are selected. */
  setPageSelectionProvider(fn: (() => string[]) | null) {
    this.pageSelection = fn;
  }
  selectedPageIds(): string[] {
    return this.pageSelection?.() || [];
  }

  showLeft(id: string | null) {
    if (id && this.mercury && window.innerWidth <= 1024) this.right.hidden = true;
    this.leftPanel = id;
    this.app.settings.set('ui.leftPanel', id);
    const panel = id ? this.app.registry.panels.find((p) => p.id === id) : null;
    this.left.hidden = !panel;
    this.rail.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.panel === id));
    for (const [pid, el] of this.mountedPanels) if (this.app.registry.panels.find((p) => p.id === pid)?.side === 'left') el.hidden = pid !== id;
    if (!panel) return;
    let el = this.mountedPanels.get(panel.id);
    if (!el) {
      el = h('div', { class: 'panel', dataset: { panel: panel.id } }, h('h2', { class: 'panel-title' }, panel.title));
      const body = h('div', { class: 'panel-body' });
      el.append(body);
      this.mountedPanels.set(panel.id, el);
      this.left.append(el);
      try {
        panel.mount(body, this.app);
      } catch (err) {
        console.error('[inkpad] panel mount failed', panel.id, err);
      }
    }
    el.hidden = false;
    panel.onShow?.();
  }

  toggleLeft() {
    if (this.leftPanel && !this.left.hidden && this.left.offsetWidth) this.showLeft(null);
    else this.showLeft(this.app.settings.get('ui.lastLeft', this.app.registry.panels.find((p) => p.side === 'left')?.id ?? null));
  }

  toggleRight() {
    this.right.hidden = !this.right.hidden;
    if (!this.mercury || window.innerWidth > 1024) this.app.settings.set('ui.rightHidden', this.right.hidden);
    this.app.viewer.layout();
  }

  /** Show a right-sidebar tab ('properties' or a right panel id). */
  showRight(id: string) {
    this.right.hidden = false;
    this.rightTab = id;
    this.renderRightTabs();
  }

  // ------------------------------------------------------------------ rendering

  private renderModes() {
    const app = this.app;
    if (this.modeBar && this.bubble) {
      const items = app.registry.modes.map((m) => {
        const on = app.activeMode === m.id;
        return h('button', { class: `m-mode${on ? ' on' : ''}`, role: 'tab', 'aria-selected': on ? 'true' : 'false', tabIndex: on ? 0 : -1, dataset: { mode: m.id }, title: m.label, onclick: () => app.setMode(m.id) },
          m.icon ? svgEl(m.icon, 'ui-icon m-mode-icon') : null,
          h('span', { class: 'm-mode-label' }, m.label),
        );
      });
      this.modeBar.replaceChildren(this.bubble, ...items);
      const changed = this.lastMode !== '' && this.lastMode !== app.activeMode;
      this.lastMode = app.activeMode;
      requestAnimationFrame(() => this.placeBubble(changed));
      return;
    }
    this.modeTabs.replaceChildren(
      ...app.registry.modes.map((m) =>
        h('button', { class: `tb-mode${app.activeMode === m.id ? ' on' : ''}`, role: 'tab', 'aria-selected': app.activeMode === m.id ? 'true' : 'false', onclick: () => app.setMode(m.id) }, m.label),
      ),
    );
  }

  /** Slide the mode bar's bubble to the selected mode (Mercury). */
  private placeBubble(bounce = false) {
    const bar = this.modeBar, bubble = this.bubble;
    if (!bar || !bubble) return;
    const on = bar.querySelector<HTMLElement>('.m-mode.on');
    if (!on) return;
    const first = !bubble.style.width;
    if (first) bubble.classList.add('m-still');
    bubble.style.width = `${on.offsetWidth}px`;
    bubble.style.transform = `translateX(${on.offsetLeft}px)`;
    if (first) requestAnimationFrame(() => bubble.classList.remove('m-still'));
    else if (bounce) {
      const icon = on.querySelector('.m-mode-icon');
      icon?.classList.remove('m-bounce');
      void (icon as HTMLElement | null)?.offsetWidth;
      icon?.classList.add('m-bounce');
    }
  }

  private modeBarKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const modes = this.app.registry.modes;
    const i = modes.findIndex((m) => m.id === this.app.activeMode);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? modes.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + modes.length) % modes.length;
    this.app.setMode(modes[next].id);
    requestAnimationFrame(() => this.modeBar?.querySelector<HTMLElement>('.m-mode.on')?.focus());
  }

  /** The Tools tab in the Mac app: every action as rows on cards, grouped by area. */
  private renderLauncher(tools: Tool[]) {
    const el = this.launcher;
    if (!el) return;
    const groupOf = (id: string) =>
      id.startsWith('fillsign') ? 'Fill & sign'
      : id.startsWith('forms') ? 'Forms'
      : id.startsWith('edit') ? 'Edit'
      : id.startsWith('organize') ? 'Pages'
      : id.startsWith('convert') ? 'Export & print'
      : id.startsWith('protect') || id.startsWith('tools-') ? 'Protect'
      : id.startsWith('navigate') ? 'Navigate'
      : 'More';
    const order = ['Pages', 'Edit', 'Fill & sign', 'Forms', 'Export & print', 'Protect', 'Navigate', 'More'];
    const tiles = ['blue', 'orange', 'purple', 'green', 'red'];
    const groups = new Map<string, Tool[]>();
    for (const t of tools) {
      const g = groupOf(t.id);
      groups.set(g, [...(groups.get(g) || []), t]);
    }
    const sections = order.filter((g) => groups.has(g)).map((g, gi) =>
      h('section', { class: 'm-section' },
        h('h3', { class: 'm-section-label' }, g),
        h('div', { class: 'm-card' },
          groups.get(g)!.map((t) => h('button', { class: 'm-row', onclick: () => this.app.setTool(t.id) },
            h('span', { class: `m-tile m-tile-${tiles[gi % tiles.length]}`, html: t.icon }),
            h('span', { class: 'm-row-title' }, t.label),
            t.shortcut ? h('span', { class: 'm-row-end' }, prettyShortcut(t.shortcut)) : null,
            svgEl(ChevronRight, 'ui-icon m-chevron'),
          )),
        ),
      ),
    );
    el.replaceChildren(h('div', { class: 'm-launcher-grid' }, sections));
  }

  /** Short glass message over the page (Mercury). */
  showMessage(text: string, ms = 3200) {
    const m = this.hintMsg;
    if (!m) return;
    clearTimeout(this.hintTimer);
    if (!text) {
      m.dataset.shown = 'false';
      return;
    }
    m.textContent = text;
    m.dataset.shown = 'true';
    this.hintTimer = setTimeout(() => (m.dataset.shown = 'false'), ms);
  }

  private renderStrip() {
    const app = this.app;
    // The Tools tab is a launcher of actions, so it does not need Select/Hand.
    const tools = app.registry.tools.filter((t) => t.mode === app.activeMode || (t.mode === 'all' && app.activeMode !== 'organize' && app.activeMode !== 'tools'));
    const btns = tools.map((t) => {
      const b = h('button', {
        class: `strip-tool${app.activeTool === t.id ? ' on' : ''}${t.action ? ' action' : ''}`,
        title: `${t.label}${t.shortcut ? ` (${prettyShortcut(t.shortcut)})` : ''}`,
        'aria-pressed': t.action ? undefined : app.activeTool === t.id ? 'true' : 'false',
        dataset: { tool: t.id },
        onclick: () => app.setTool(t.id),
      }, svgEl(t.icon), h('span', null, t.label));
      return b;
    });
    const quick = this.quickProps();
    this.strip.replaceChildren(h('div', { class: 'strip-tools' }, btns), quick || '');
    if (this.mercury && this.launcher) {
      const launch = app.activeMode === 'tools';
      this.launcher.hidden = !launch;
      if (launch) this.renderLauncher(tools);
      this.strip.hidden = launch || !tools.length;
      return;
    }
    this.strip.classList.toggle('strip-launcher', app.activeMode === 'tools');
    this.strip.hidden = !tools.length;
  }

  /** Colour swatches for the active tool (if it has a colour prop). */
  private quickProps(): HTMLElement | null {
    const app = this.app;
    const t = app.tool();
    const color = t?.props?.find((p) => p.kind === 'color');
    if (!t || !color) return null;
    const cur = app.toolProp<string>(t.id, color.key);
    const sw = (color.options?.map((o) => String(o.value)) || SWATCHES).map((c) =>
      h('button', { class: `swatch${c.toLowerCase() === String(cur).toLowerCase() ? ' on' : ''}`, style: `--c:${c}`, title: c, 'aria-label': `Colour ${c}`, onclick: () => { app.setToolProp(t.id, color.key, c); this.renderStrip(); this.renderProps(); } }),
    );
    return h('div', { class: 'strip-quick' }, sw);
  }

  private renderRail() {
    const app = this.app;
    const left = app.registry.panels.filter((p) => p.side === 'left');
    this.rail.replaceChildren(
      ...left.map((p) => {
        const b = h('button', { class: `rail-btn${this.leftPanel === p.id ? ' on' : ''}`, title: p.title, 'aria-label': p.title, dataset: { panel: p.id }, html: p.icon });
        b.addEventListener('click', () => {
          if (this.leftPanel === p.id && !this.left.hidden) this.showLeft(null);
          else {
            app.settings.set('ui.lastLeft', p.id);
            this.showLeft(p.id);
          }
        });
        return b;
      }),
    );
    this.rail.hidden = !left.length;
  }

  private renderRightTabs() {
    const panels = this.app.registry.panels.filter((p) => p.side === 'right');
    const tabs = [{ id: 'properties', title: 'Properties' }, ...panels.map((p) => ({ id: p.id, title: p.title }))];
    if (!tabs.some((t) => t.id === this.rightTab)) this.rightTab = 'properties';
    this.rightTabs.replaceChildren(...tabs.map((t) => h('button', { class: `side-tab${this.rightTab === t.id ? ' on' : ''}`, onclick: () => { this.rightTab = t.id; this.renderRightTabs(); } }, t.title)));
    this.rightTabs.hidden = tabs.length < 2;
    this.propsEl.hidden = this.rightTab !== 'properties';
    for (const p of panels) {
      let el = this.mountedPanels.get(p.id);
      if (!el && this.rightTab === p.id) {
        el = h('div', { class: 'panel', dataset: { panel: p.id } });
        this.mountedPanels.set(p.id, el);
        this.rightBody.append(el);
        try {
          p.mount(el, this.app);
        } catch (err) {
          console.error('[inkpad] panel mount failed', p.id, err);
        }
      }
      if (el) el.hidden = this.rightTab !== p.id;
      if (this.rightTab === p.id) p.onShow?.();
    }
  }

  private pageSize(p: Page | undefined): string {
    if (!p) return '';
    const { w, h } = p.data?.crop || p;
    const unit = this.app.settings.get<string>('units', 'in');
    const fmt = (n: number) => unit === 'mm' ? (n * 25.4 / 72).toFixed(1) : unit === 'pt' ? String(Math.round(n)) : (n / 72).toFixed(2);
    const [width, height] = p.rotate % 180 ? [h, w] : [w, h];
    return `${fmt(width)} × ${fmt(height)} ${unit}`;
  }

  /** Properties of the selection, or the active tool's settings. */
  renderProps() {
    const app = this.app;
    const el = this.propsEl;
    const objs = app.store.selectedObjs();
    if (objs.length) {
      const types = [...new Set(objs.map((o) => o.type))];
      const type = app.registry.objectTypes.get(types[0]);
      let specs: PropSpec[] = type?.props || [];
      if (types.length > 1) {
        const others = types.slice(1).map((t) => app.registry.objectTypes.get(t)?.props || []);
        specs = specs.filter((s) => others.every((list) => list.some((x) => x.key === s.key && x.kind === s.kind)));
      }
      const title = types.length > 1 ? `${objs.length} items` : objs.length > 1 ? `${objs.length} × ${type?.label || types[0]}` : type?.label || types[0];
      const ids = objs.map((o) => o.id);
      el.replaceChildren(
        h('h2', { class: 'panel-title' }, title),
        this.propFields(specs.filter((s) => !s.when || objs.every((o) => s.when!(o))), (k) => objs[0][k], (k, v, live) => this.applyObjProp(ids, k, v, live)),
        this.propFields([{ key: 'opacity', label: 'Opacity', kind: 'range', min: 0.1, max: 1, step: 0.05 }], (k) => objs[0][k] ?? 1, (k, v, live) => this.applyObjProp(ids, k, v, live)),
        h('div', { class: 'props-actions' },
          h('button', { class: 'ui-btn', onclick: () => ids.forEach((id) => app.store.reorderObj(id, 'front')) }, 'To front'),
          h('button', { class: 'ui-btn', onclick: () => ids.forEach((id) => app.store.reorderObj(id, 'back')) }, 'To back'),
          h('button', { class: 'ui-btn', onclick: () => app.store.duplicateObjs(ids) }, 'Duplicate'),
          h('button', { class: 'ui-btn ui-btn-danger', onclick: () => app.store.removeObjs(ids) }, 'Delete'),
        ),
      );
      return;
    }
    const t = app.tool();
    if (t?.props?.length) {
      el.replaceChildren(
        h('h2', { class: 'panel-title' }, `${t.label} settings`),
        this.propFields(t.props, (k) => app.toolProp(t.id, k), (k, v) => { app.setToolProp(t.id, k, v); this.renderStrip(); }),
        t.hint ? h('p', { class: 'props-hint' }, t.hint) : '',
      );
      return;
    }
    if (!app.store.isOpen) {
      el.replaceChildren(h('p', { class: 'props-empty' }, 'Open a PDF to see its properties.'));
      return;
    }
    const st = app.store;
    const cur = app.viewer.currentPageId ? st.page(app.viewer.currentPageId) : st.pages[0];
    const size = this.pageSize(cur);
    const src = st.primarySourceId ? st.sources.get(st.primarySourceId) : null;
    el.replaceChildren(
      h('h2', { class: 'panel-title' }, 'Document'),
      h('dl', { class: 'props-dl' },
        h('dt', null, 'File'), h('dd', null, st.fileName || 'Untitled'),
        h('dt', null, 'Pages'), h('dd', null, String(st.pages.length)),
        h('dt', null, 'Page size'), h('dd', null, size),
        src ? [h('dt', null, 'Original size'), h('dd', null, fmtBytes(src.bytes.length))] : null,
        src?.encrypted ? [h('dt', null, 'Security'), h('dd', null, 'Password protected')] : null,
      ),
      h('p', { class: 'props-hint' }, 'Select an item on the page to edit its properties.'),
    );
  }

  private applyObjProp(ids: string[], key: string, value: any, live: boolean) {
    const store = this.app.store;
    if (live) {
      if (!this.liveBefore) this.liveBefore = store.checkpoint();
      for (const id of ids) {
        const o = store.obj(id);
        if (o) o[key] = value;
      }
      const pages = [...new Set(ids.map((id) => store.find(id)?.page.id).filter(Boolean) as string[])];
      store.touch({ pages, live: true });
      return;
    }
    if (this.liveBefore) {
      for (const id of ids) {
        const o = store.obj(id);
        if (o) o[key] = value;
      }
      const before = this.liveBefore;
      this.liveBefore = null;
      store.commit(before, 'Change', { pages: [...new Set(ids.map((id) => store.find(id)?.page.id).filter(Boolean) as string[])] });
    } else store.updateObjs(ids, (o) => (o[key] = value), 'Change');
  }
  private liveBefore: string | null = null;

  /** Generic property editor. `set(key, value, live)` — live=true while dragging a slider. */
  propFields(specs: PropSpec[], get: (k: string) => any, set: (k: string, v: any, live: boolean) => void): HTMLElement {
    const box = h('div', { class: 'props-fields' });
    for (const s of specs) {
      const v = get(s.key) ?? s.default;
      let input: HTMLElement;
      switch (s.kind) {
        case 'color': {
          const list = s.options?.map((o) => String(o.value)) || SWATCHES;
          const custom = h('input', { type: 'color', class: 'ui-color', value: /^#[0-9a-f]{6}$/i.test(v) ? v : '#000000', 'aria-label': `${s.label} custom colour` });
          custom.addEventListener('input', () => set(s.key, custom.value, true));
          custom.addEventListener('change', () => set(s.key, custom.value, false));
          input = h('div', { class: 'props-swatches' },
            list.map((c) => c === 'none'
              ? h('button', { class: `swatch swatch-none${v === 'none' || !v ? ' on' : ''}`, 'aria-label': 'No colour', title: 'No colour', onclick: () => set(s.key, 'none', false) })
              : h('button', { class: `swatch${String(v).toLowerCase() === c.toLowerCase() ? ' on' : ''}`, style: `--c:${c}`, 'aria-label': c, title: c, onclick: () => set(s.key, c, false) })),
            custom,
            s.options?.some((o) => o.value === 'none') ? null : null,
          );
          break;
        }
        case 'range':
        case 'number': {
          const r = h('input', { type: s.kind, min: s.min, max: s.max, step: s.step ?? 1, value: v ?? '', class: s.kind === 'number' ? 'ui-input' : '' });
          const out = h('output', null, s.kind === 'range' ? fmtNum(v) : '');
          r.addEventListener('input', () => {
            out.textContent = s.kind === 'range' ? fmtNum(Number(r.value)) : '';
            if (s.kind === 'range') set(s.key, Number(r.value), true);
          });
          r.addEventListener('change', () => r.value !== '' && set(s.key, Number(r.value), false));
          input = s.kind === 'range' ? h('div', { class: 'ui-range' }, r, out) : r;
          break;
        }
        case 'select':
        case 'font': {
          const opts = s.kind === 'font' ? [{ value: 'helvetica', label: 'Helvetica' }, { value: 'times', label: 'Times' }, { value: 'courier', label: 'Courier' }] : s.options || [];
          const sel = h('select', { class: 'ui-input' }, opts.map((o) => h('option', { value: String(o.value) }, o.label)));
          sel.value = String(v ?? opts[0]?.value ?? '');
          sel.addEventListener('change', () => {
            const o = opts.find((x) => String(x.value) === sel.value);
            set(s.key, o ? o.value : sel.value, false);
          });
          input = sel;
          break;
        }
        case 'toggle': {
          const c = h('input', { type: 'checkbox', checked: !!v });
          c.addEventListener('change', () => set(s.key, c.checked, false));
          box.append(h('label', { class: 'ui-check' }, c, h('span', null, s.label)));
          continue;
        }
        case 'textarea': {
          const t = h('textarea', { class: 'ui-input', rows: 3 });
          t.value = v ?? '';
          t.addEventListener('change', () => set(s.key, t.value, false));
          input = t;
          break;
        }
        default: {
          const i = h('input', { class: 'ui-input', type: 'text', value: v ?? '' });
          i.addEventListener('change', () => set(s.key, i.value, false));
          input = i;
        }
      }
      box.append(h('label', { class: 'ui-field' }, h('span', null, s.label), input));
    }
    return box;
  }

  private renderHome() {
    if (this.home.childElementCount) return;
    if (this.mercury) return this.renderMercuryHome();
    const app = this.app;
    const open = h('button', { class: 'ui-btn ui-btn-primary home-open', onclick: () => app.run('open') }, svgEl(FolderOpen), 'Open a PDF…');
    const recent = h('ul', { class: 'home-recent' });
    const ios = isIOS();
    // Pin links to the published disk images, even when the web app is ahead of the Mac release.
    const macVersion = '0.4.0';
    const releases = 'https://github.com/thedanielbolu/inkpad/releases';
    const tag = `mac-${macVersion}`;
    const dmg = (chip: string, suffix: string) => h('a', {
      class: 'ui-btn',
      href: `${releases}/download/${tag}/InkPad-${macVersion}${suffix}.dmg`,
      'aria-label': `Download InkPad for ${chip} (.dmg)`,
    }, svgEl(Download), chip);
    this.home.append(
      h('div', { class: 'home-card' },
        h('img', { src: './icon.svg', alt: '', width: 64, height: 64 }),
        h('h1', null, 'InkPad'),
        h('p', null, 'Read, annotate, fill and sign PDFs in your browser. Your documents stay on your device.'),
        open,
        ios ? null : h('p', { class: 'home-drop' }, 'or drop files anywhere in this window'),
        recent,
        ios ? null : h('section', { class: 'home-mac', 'aria-label': 'Mac downloads' },
          h('div', { class: 'home-mac-heading' },
            h('h2', null, 'Download for Mac'),
            h('a', { href: `${releases}/tag/${tag}`, target: '_blank', rel: 'noopener noreferrer' }, `${macVersion} on GitHub`, svgEl(ArrowUpRight)),
          ),
          h('div', { class: 'home-mac-links' }, dmg('Apple silicon', '-arm64'), dmg('Intel', '')),
          h('p', null, 'These builds are unsigned and lack Apple notarization. macOS may block them.'),
        ),
      ),
    );
    void app.platform.getRecent().then((list) => {
      if (!list.length) return;
      recent.append(h('li', { class: 'home-recent-title' }, 'Recent'));
      for (const r of list.slice(0, 8)) {
        recent.append(h('li', null, h('button', { class: 'home-recent-item', title: r.path, onclick: async () => {
          const f = await app.platform.readPath(r.path);
          if (f) await app.openFiles([f]);
          else toast(`“${r.name}” could not be found.`, { kind: 'error' });
        } }, r.name)));
      }
    });
  }

  /** Start screen in the Mercury style: large icon and name, then cards of rows. */
  private renderMercuryHome() {
    const app = this.app;
    const row = (icon: string, tile: string, title: string, run: () => void, accent = false) =>
      h('button', { class: `m-row${accent ? ' m-row-accent' : ''}`, onclick: run },
        h('span', { class: `m-tile m-tile-${tile}`, html: icon }),
        h('span', { class: 'm-row-title' }, title),
        svgEl(ChevronRight, 'ui-icon m-chevron'),
      );
    const actions = [row(FolderOpen, 'blue', 'Open a PDF…', () => app.run('open'), true)];
    if (app.registry.commands.has('combine')) actions.push(row(Combine, 'orange', 'Combine Files…', () => app.run('combine')));
    if (app.registry.commands.has('create-from-images')) actions.push(row(Images, 'green', 'Create PDF from Images…', () => app.run('create-from-images')));
    const recentCard = h('div', { class: 'm-card' });
    const recentSection = h('section', { class: 'm-section', hidden: true }, h('h3', { class: 'm-section-label' }, 'Recent'), recentCard);
    this.home.append(
      h('div', { class: 'm-home' },
        h('div', { class: 'm-home-head' },
          h('img', { class: 'm-home-icon', src: './icon.svg', alt: '' }),
          h('h1', { class: 'm-app-name' }, 'InkPad'),
          h('p', { class: 'm-status-line' }, 'by Nidelabs'),
        ),
        h('section', { class: 'm-section' }, h('div', { class: 'm-card' }, actions)),
        recentSection,
        isIOS() ? null : h('p', { class: 'm-detail m-home-drop' }, 'Or drop PDFs anywhere in this window.'),
      ),
    );
    void app.platform.getRecent().then((list) => {
      if (!list.length) return;
      recentSection.hidden = false;
      for (const r of list.slice(0, 8)) {
        recentCard.append(h('button', { class: 'm-row m-item', title: r.path, onclick: async () => {
          const f = await app.platform.readPath(r.path);
          if (f) await app.openFiles([f]);
          else toast(`“${r.name}” can’t be found. It may have been moved or deleted.`, { kind: 'error' });
        } },
          h('span', { class: 'm-item-icon', html: FileText }),
          h('span', { class: 'm-item-text' }, h('span', { class: 'm-row-title' }, r.name), h('span', { class: 'm-detail' }, r.path.replace(/\/[^/]+$/, '').replace(/^\/Users\/[^/]+/, '~'))),
        ));
      }
    });
  }

  private updateDocState() {
    const app = this.app;
    const st = app.store;
    const open = st.isOpen;
    this.root.classList.toggle('no-doc', !open);
    this.home.hidden = open;
    this.docTitle.replaceChildren(open ? h('span', { class: 'tb-file' }, st.fileName || 'Untitled') : '', open && st.dirty ? h('span', { class: 'tb-dirty', title: 'Unsaved changes' }, '•') : '');
    app.platform.setDocumentState({ title: open ? st.fileName : '', dirty: st.dirty, path: st.filePath });
    this.pageCount.textContent = `/ ${st.pages.length}`;
    this.undoBtn.disabled = !st.canUndo();
    this.redoBtn.disabled = !st.canRedo();
    this.undoBtn.title = st.canUndo() ? `Undo ${st.undoLabel()} (${prettyShortcut('Mod+Z')})` : 'Undo';
    this.redoBtn.title = st.canRedo() ? `Redo ${st.redoLabel()} (${prettyShortcut('Mod+Shift+Z')})` : 'Redo';
  }

  private updateViews() {
    const active = this.app.activeView;
    const known = this.viewHosts.has(active) ? active : 'pages';
    this.root.classList.toggle('view-wide', !!this.app.registry.views.find((v) => v.id === known)?.wide);
    for (const [id, host] of this.viewHosts) {
      const show = id === known;
      if (host.hidden === !show) continue;
      host.hidden = !show;
      const v = this.app.registry.views.find((x) => x.id === id);
      if (show) v?.show?.();
      else v?.hide?.();
    }
    if (known === 'pages') requestAnimationFrame(() => this.app.viewer.layout());
  }

  // ------------------------------------------------------------------ events

  private bindEvents() {
    const app = this.app;
    const st = app.store;
    app.on('mode', () => {
      this.renderModes();
      this.renderStrip();
      this.renderProps();
    });
    app.on('tool', () => {
      this.renderStrip();
      this.renderProps();
      const hint = (touchActive() && app.tool()?.touchHint) || touchText(app.tool()?.hint || '');
      this.hintEl.textContent = hint;
      const t = app.tool();
      if (this.mercury && t) t.id === 'select' || t.id === 'hand' ? this.showMessage('') : this.showMessage(hint + (touchActive() && t.pointerDown ? ' Scroll with two fingers.' : ''));
    });
    app.on('view', () => this.updateViews());
    if (this.modeBar) new ResizeObserver(() => this.placeBubble()).observe(this.modeBar);
    app.on('registry', () => {
      this.renderModes();
      this.renderStrip();
      this.renderRail();
    });
    st.on('selection', () => this.renderProps());
    const refreshSize = () => {
      const id = app.viewer.currentPageId;
      this.infoEl.textContent = this.pageSize(id ? st.page(id) : st.pages[0]);
      this.renderProps();
    };
    app.on('settings', ({ key }) => { if (key === 'units') refreshSize(); });
    st.on('change', (c) => {
      if (!c.live) refreshSize();
      this.updateDocState();
    });
    st.on('dirty', () => this.updateDocState());
    st.on('history', () => this.updateDocState());
    st.on('doc', () => {
      if (!st.isOpen) this.refreshHome();
      this.updateDocState();
      this.renderProps();
      if (st.isOpen && app.activeMode === 'organize') app.setMode('view');
      if (st.isOpen) app.showView(app.registry.modes.find((m) => m.id === app.activeMode)?.view || 'pages');
    });
    app.viewer.on('scale', (s) => (this.zoomLabel.textContent = `${Math.round(s * 100)}%`));
    app.viewer.on('layout', () => (this.zoomLabel.textContent = `${Math.round(app.viewer.scale * 100)}%`));
    app.viewer.on('page', (id) => {
      this.pageInput.value = String(st.pageIndex(id) + 1);
      refreshSize();
    });
    this.pageInput.addEventListener('change', () => {
      const n = parseInt(this.pageInput.value, 10);
      if (n >= 1 && n <= st.pages.length) app.viewer.goToPage(n - 1);
      else this.pageInput.value = String(app.viewer.currentPageIndex() + 1);
    });
    this.pageInput.addEventListener('keydown', (e) => e.key === 'Enter' && this.pageInput.blur());

    // Keyboard
    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && this.spaceHand) {
        app.setTool(this.spaceHand);
        this.spaceHand = null;
      }
    });

    // Clipboard for objects
    document.addEventListener('copy', (e) => {
      if (isTyping() || !st.selection.length) return;
      if (window.getSelection()?.toString()) return;
      if (app.viewer.copySelection()) {
        e.preventDefault();
        e.clipboardData?.setData('text/plain', `${st.selection.length} item(s) copied from InkPad`);
      }
    });
    document.addEventListener('cut', (e) => {
      if (isTyping() || !st.selection.length) return;
      if (app.viewer.copySelection()) {
        e.preventDefault();
        st.removeObjs(st.selection, 'Cut');
      }
    });
    document.addEventListener('paste', (e) => {
      if (isTyping() || !st.isOpen) return;
      for (const fn of app.registry.pasteHandlers) {
        try {
          if (fn(e, app)) {
            e.preventDefault();
            return;
          }
        } catch (err) {
          console.error(err);
        }
      }
      if (app.clipboard?.length) {
        e.preventDefault();
        app.viewer.paste();
      }
    });

    // Drag and drop files
    let depth = 0;
    const overlay = h('div', { class: 'drop-overlay' }, h('div', null, 'Drop to open'));
    this.root.append(overlay);
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      depth++;
      overlay.classList.add('show');
    });
    window.addEventListener('dragleave', () => {
      if (--depth <= 0) {
        depth = 0;
        overlay.classList.remove('show');
      }
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      overlay.classList.remove('show');
      if (e.defaultPrevented && (e as any).inkpadHandled) return;
      const files = await Promise.all(Array.from(e.dataTransfer?.files || []).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), type: f.type, path: window.inkpadDesktop?.pathForFile?.(f) || undefined })));
      if (!files.length) return;
      if (!st.isOpen) return app.openFiles(files);
      const d = dialog({
        title: files.length > 1 ? `${files.length} files` : files[0].name,
        body: h('p', null, 'Add the pages to this document, or open the file on its own?'),
        actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Open', value: 'open' }, { label: 'Insert pages', value: 'insert', primary: true }],
      });
      const r = await d.result;
      if (r === 'open') await app.openFiles(files);
      else if (r === 'insert') {
        const at = app.viewer.currentPageIndex() + 1;
        let pos = at;
        for (const f of files) pos += (await app.appendFile(f, pos)).length;
        toast(`Inserted ${pos - at} page${pos - at === 1 ? '' : 's'}`, { kind: 'success' });
      }
    });

    // Window close / reload with unsaved changes
    app.platform.onCloseRequest(async () => {
      app.viewer.commitEdits();
      return app.confirmDiscard();
    });
    window.addEventListener('beforeunload', (e) => {
      if (app.platform.kind === 'web' && st.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    app.platform.onMenuCommand((id) => {
      // Native accelerators bypass onKey. Keep the modal's document and selection stable.
      if (document.querySelector('.ui-backdrop')) return;
      if (id.startsWith('open-path:')) {
        void app.platform.readPath(id.slice(10)).then((f) => f && app.openFiles([f]));
        return;
      }
      void app.run(id);
    });
    app.platform.onOpenFiles((files) => void app.openFiles(files));
  }

  private onKey(e: KeyboardEvent) {
    const app = this.app;
    if (document.querySelector('.ui-backdrop')) return; // a dialog handles its own keys
    const typing = isTyping(e.target);
    const desktop = app.platform.kind === 'desktop';

    // Commands with shortcuts (native menu handles its own on desktop).
    for (const c of app.registry.commands.values()) {
      if (!c.shortcut || !matchShortcut(e, c.shortcut)) continue;
      if (desktop && NATIVE_MENU_IDS.has(c.id)) return;
      const textEditing = typing && ['undo', 'redo', 'select-all', 'delete', 'duplicate'].includes(c.id);
      if (textEditing) return;
      if (typing && !/Mod/.test(c.shortcut)) return;
      e.preventDefault();
      void app.run(c.id);
      return;
    }
    if (typing) return;
    const st = app.store;
    if (app.tool()?.keyDown?.(e, app)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      app.viewer.commitEdits();
      if (st.selection.length) st.clearSelection();
      else if (app.activeTool !== 'select') app.setTool('select');
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && st.selection.length) {
      e.preventDefault();
      st.removeObjs(st.selection);
      return;
    }
    if (e.key.startsWith('Arrow') && st.selection.length && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      const d = e.shiftKey ? 10 : 1;
      const [dx, dy] = e.key === 'ArrowLeft' ? [-d, 0] : e.key === 'ArrowRight' ? [d, 0] : e.key === 'ArrowUp' ? [0, -d] : [0, d];
      app.viewer.nudge(dx, dy);
      return;
    }
    if (e.code === 'Space' && !e.repeat && app.activeTool !== 'hand' && st.isOpen) {
      e.preventDefault();
      this.spaceHand = app.activeTool;
      app.setTool('hand');
      return;
    }
    if ((e.key === 'PageDown' || e.key === 'PageUp') && st.isOpen && !e.metaKey) {
      e.preventDefault();
      app.run(e.key === 'PageDown' ? 'next-page' : 'prev-page');
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // Tool shortcuts: tools visible in the current mode first, then any tool.
    const tools = app.registry.tools.filter((t) => t.shortcut && !t.action);
    const inMode = tools.filter((t) => t.mode === app.activeMode || t.mode === 'all');
    const match = (t: (typeof tools)[number]) => matchShortcut(e, t.shortcut!.length === 1 ? t.shortcut! : t.shortcut!);
    const t = inMode.find(match) || tools.find(match);
    if (t && st.isOpen) {
      e.preventDefault();
      if (t.mode !== 'all' && t.mode !== app.activeMode) app.setMode(t.mode);
      app.setTool(t.id);
    }
  }

  // ------------------------------------------------------------------ menus

  private zoomMenu(anchor: HTMLElement) {
    const v = this.app.viewer;
    const items: MenuItem[] = [
      { label: 'Fit Width', checked: v.zoomMode === 'fit-width', run: () => v.setZoom('fit-width') },
      { label: 'Fit Page', checked: v.zoomMode === 'fit-page', run: () => v.setZoom('fit-page') },
      '-',
      ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((z) => ({ label: `${z * 100}%`, checked: v.zoomMode === 'custom' && Math.abs(v.scale - z) < 0.01, run: () => v.setZoom(z) })),
    ];
    dropdown(anchor, items);
  }

  /** Web-only application menu (desktop uses the native menu bar). */
  private webMenu(anchor: HTMLElement) {
    const app = this.app;
    const groups = MENU_ORDER.map((g) => ({ ...g, cmds: [...app.registry.commands.values()].filter((c) => c.menu === g.id && !c.id.startsWith('mode-')) })).filter((g) => g.cmds.length);
    const items: MenuItem[] = [];
    for (const g of groups) {
      if (items.length) items.push('-');
      items.push({ label: g.label.toUpperCase(), disabled: true, run: () => {} });
      for (const c of g.cmds) items.push({ label: c.label, shortcut: c.shortcut, disabled: !app.commandEnabled(c.id), run: () => app.run(c.id) });
    }
    dropdown(anchor, items);
  }
}

function fmtNum(v: number) {
  if (v === undefined || v === null || Number.isNaN(v)) return '';
  return Math.abs(v) <= 1 && v % 1 !== 0 ? `${Math.round(v * 100)}%` : String(v);
}

export type { Obj };
void ChevronDown;
void contextMenu;
