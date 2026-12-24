/**
 * Signatures and initials: the 'signature' object type, the Signature (s) and Initials (Shift+I) tools,
 * and the menu of saved items that opens when a tool is chosen.
 *
 * Choosing an item "arms" the tool: a ghost of the signature follows the pointer; a click places it
 * (≈150 pt wide for signatures, keeping the aspect ratio) and a drag sets its size. The image is a
 * trimmed transparent PNG stored as a document asset; an optional ink colour recolours it.
 */
import { Settings2, Signature, Trash2, Plus, FileSignature } from 'lucide-static';
import type { App } from '../../core/app';
import type { ObjectType, Tool } from '../../core/registry';
import type { Obj, Page } from '../../core/types';
import { h, svgEl, toast, touchText } from '../../core/ui';
import { uid } from '../../core/util';
import { createSignatureDialog, manageSignaturesDialog } from './dialog';
import { safeColor } from './format';
import { boxSize, centeredBox, clampBox, contentSize, defaultSigSize, dragAspectBox, normRot, uprightRot, type Box, type Rot } from './geometry';
import { MAX_PER_KIND, type SavedSig, type SigKind, type SigLibrary } from './library';
import { drawImageInBox } from './pdfdraw';
import { recolorDataUrl } from './raster';
import { Ghost, INKS, TOOL, TYPE_SIGNATURE, centredRotation, isOwn, visibleCenter } from './shared';

export interface SignatureObj extends Obj {
  type: 'signature';
  /** Asset id of the trimmed transparent PNG. */
  asset: string;
  kind: SigKind;
  /** Optional ink colour that replaces the image's colour ('' or absent = original). */
  ink?: string;
  rot?: Rot;
}

export type NewSignature = Box & { type: 'signature'; asset: string; kind: SigKind; rot?: Rot };

/** The image an armed tool places (a saved item, or a one-off one that was not saved). */
export interface SigImage {
  id: string;
  url: string;
  w: number;
  h: number;
}

const NOUN: Record<SigKind, { one: string; title: string; add: string }> = {
  signature: { one: 'signature', title: 'Signature', add: 'Add signature…' },
  initials: { one: 'initials', title: 'Initials', add: 'Add initials…' },
};

// ------------------------------------------------------------------ assets & recolouring

/** Asset for a signature image (one per image per session, reused for every placement). */
export function assetFor(app: App, sig: SigImage): string {
  const id = `fillsign-${sig.id}`;
  if (!app.store.asset(id)) app.store.addAsset({ id, mime: 'image/png', url: sig.url, w: sig.w, h: sig.h });
  return id;
}

const recolored = new Map<string, string>();
/** Recoloured image URL: synchronously when cached, otherwise via `then`. */
function inkUrl(assetId: string, url: string, ink: string | undefined, then: (u: string) => void): string {
  const c = ink ? safeColor(ink, '') : '';
  if (!c) return url;
  const key = `${assetId}|${c}`;
  const hit = recolored.get(key);
  if (hit) return hit;
  void recolorDataUrl(url, c, assetId).then((u) => {
    recolored.set(key, u);
    then(u);
  }).catch((err) => console.warn('[fillsign] recolour failed', err));
  return url;
}

// ------------------------------------------------------------------ object type

export function signatureType(app: App): ObjectType<SignatureObj> {
  return {
    type: TYPE_SIGNATURE,
    label: 'Signature',
    resizable: 'aspect',
    render(o, el) {
      const a = app.store.asset(o.asset);
      el.classList.add('fillsign-obj-sig');
      if (!a) {
        el.append(h('div', { class: 'fillsign-missing' }, 'Missing signature image'));
        return;
      }
      const rot = normRot(o.rot);
      const c = contentSize(o, rot);
      const img = h('img', { class: 'fillsign-sig-img', alt: o.kind === 'initials' ? 'Initials' : 'Signature', draggable: false });
      img.src = inkUrl(a.id, a.url, o.ink, (u) => {
        if (img.isConnected) img.src = u;
      });
      const wrap = h('div', { class: 'fillsign-center' }, img);
      // Quarter turns swap width and height: size the wrapper in content units, then rotate it.
      wrap.style.width = `${(c.w / Math.max(o.w, 1e-6)) * 100}%`;
      wrap.style.height = `${(c.h / Math.max(o.h, 1e-6)) * 100}%`;
      wrap.style.transform = centredRotation(rot);
      el.append(wrap);
    },
    async export(o, ctx) {
      const a = ctx.app.store.asset(o.asset);
      if (!a) throw new Error('Missing signature image');
      const ink = o.ink ? safeColor(o.ink, '') : '';
      const url = ink ? await recolorDataUrl(a.url, ink, a.id) : a.url;
      const img = await ctx.image(url);
      drawImageInBox(ctx, img, o, normRot(o.rot), o.opacity ?? 1);
    },
    props: [{ key: 'ink', label: 'Ink colour', kind: 'select', options: [{ value: '', label: 'Original' }, ...INKS] }],
    describe(o) {
      return o.kind === 'initials' ? 'Initials' : 'Signature';
    },
  };
}

/** Default box (page display space) for a signature image placed centred on (x,y), kept on the page. */
export function sigBox(page: Pick<Page, 'w' | 'h' | 'rotate'>, sig: Pick<SigImage, 'w' | 'h'>, kind: SigKind, at: { x: number; y: number }, clamp = true): Box {
  const rot = uprightRot(page.rotate);
  const lim = contentSize({ w: page.w, h: page.h }, rot);
  const c = defaultSigSize(sig.w / sig.h, kind, lim.w, lim.h);
  const b = boxSize(c.w, c.h, rot);
  const box = centeredBox(at.x, at.y, b.w, b.h);
  return clamp ? clampBox(box, page.w, page.h) : box;
}

/** A signature object for a page: centred on (x,y) at the default size, or covering a dragged box. */
export function newSignature(app: App, page: Page, sig: SigImage, kind: SigKind, at: { x: number; y: number }, dragged?: Box): NewSignature {
  const rot = uprightRot(page.rotate);
  const box = dragged || sigBox(page, sig, kind, at);
  const o: NewSignature = { type: 'signature', asset: assetFor(app, sig), kind, ...box };
  if (rot) o.rot = rot;
  return o;
}

// ------------------------------------------------------------------ menu of saved items

let menuEl: HTMLElement | null = null;
let menuCleanup: (() => void) | null = null;
/** Set when a press on the tool's own button closed the menu, so its click does not re-open it. */
let suppressReopenUntil = 0;

export function closeSigMenu() {
  menuCleanup?.();
}

interface MenuHandlers {
  pick(sig: SavedSig): void;
  add(): void;
  manage(): void;
  /** Closed without a choice. */
  dismiss(): void;
}

function openSigMenu(app: App, lib: SigLibrary, kind: SigKind, toolId: string, on: MenuHandlers) {
  closeSigMenu();
  const noun = NOUN[kind];
  const menu = h('div', { class: 'ui-menu fillsign-menu', role: 'menu', 'aria-label': noun.title });
  const finish = (fn: () => void) => {
    cleanup();
    fn();
  };
  const render = () => {
    const items = lib.list(kind);
    const rows: HTMLElement[] = [];
    if (items.length) rows.push(h('div', { class: 'fillsign-menu-head' }, `Saved ${kind === 'initials' ? 'initials' : 'signatures'}`));
    items.forEach((it, i) => {
      rows.push(h('div', { class: 'fillsign-menu-row' },
        h('button', { class: 'fillsign-menu-sig', type: 'button', role: 'menuitem', 'aria-label': `Use ${noun.one} ${i + 1}`, onclick: () => finish(() => on.pick(it)) },
          h('img', { src: it.url, alt: '', draggable: false })),
        h('button', {
          class: 'fillsign-menu-del', type: 'button', role: 'menuitem', title: 'Delete', 'aria-label': `Delete ${noun.one} ${i + 1}`,
          onclick: () => {
            const removed = lib.remove(it.id); // re-renders through the library's change event
            if (removed) toast(`${noun.title} deleted`, { action: { label: 'Undo', run: () => lib.restore(removed.item, removed.index) } });
          },
        }, svgEl(Trash2)),
      ));
    });
    if (!items.length) rows.push(h('p', { class: 'fillsign-menu-empty' }, kind === 'initials' ? 'You have no saved initials yet.' : 'You have no saved signature yet.'));
    rows.push(h('div', { class: 'ui-menu-sep' }));
    rows.push(h('button', { class: 'ui-menu-item', type: 'button', role: 'menuitem', onclick: () => finish(on.add) },
      h('span', { class: 'ui-menu-check' }), svgEl(Plus, 'ui-icon ui-menu-icon'), h('span', { class: 'ui-menu-label' }, noun.add),
      items.length >= MAX_PER_KIND ? h('span', { class: 'ui-menu-kbd' }, 'replaces oldest') : null));
    if (lib.all().length) {
      rows.push(h('button', { class: 'ui-menu-item', type: 'button', role: 'menuitem', onclick: () => finish(on.manage) },
        h('span', { class: 'ui-menu-check' }), svgEl(Settings2, 'ui-icon ui-menu-icon'), h('span', { class: 'ui-menu-label' }, 'Manage saved signatures…')));
    }
    const focusIdx = buttons().indexOf(document.activeElement as HTMLButtonElement);
    menu.replaceChildren(...rows);
    const btns = buttons();
    (btns[Math.max(0, Math.min(focusIdx, btns.length - 1))] || btns[0])?.focus();
  };
  const buttons = () => [...menu.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
  const onDown = (e: Event) => {
    const t = e.target as HTMLElement;
    if (menu.contains(t)) return;
    cleanup();
    // A press on the tool's own button just closes the menu (the tool stays active).
    if (t.closest?.(`.strip-tool[data-tool="${toolId}"]`)) {
      suppressReopenUntil = performance.now() + 600;
      return;
    }
    on.dismiss();
  };
  const onKey = (e: KeyboardEvent) => {
    if (document.querySelector('.ui-backdrop')) return;
    // Keys used inside the menu must not also reach the shell (Enter would place, letters switch tools).
    if (menu.contains(document.activeElement) && e.key !== 'Escape') e.stopPropagation();
    const btns = buttons();
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      on.dismiss();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      btns[(i + d + btns.length) % btns.length]?.focus();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && document.activeElement?.classList.contains('fillsign-menu-sig')) {
      e.preventDefault();
      e.stopPropagation();
      (document.activeElement.nextElementSibling as HTMLElement | null)?.click();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length]?.focus();
    }
  };
  const offLib = lib.on('change', () => menu.isConnected && render());
  function cleanup() {
    if (menuEl !== menu) return;
    menuEl = null;
    menuCleanup = null;
    menu.remove();
    offLib();
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  }
  menuEl = menu;
  menuCleanup = cleanup;
  document.body.append(menu);
  render();
  // Anchor under the tool button (or near the top of the viewer).
  const anchor = document.querySelector<HTMLElement>(`.strip-tool[data-tool="${toolId}"]`);
  const ar = anchor?.getBoundingClientRect();
  const vr = app.viewer?.el.getBoundingClientRect();
  const r = menu.getBoundingClientRect();
  const x = ar && ar.width ? ar.left : (vr ? vr.left + vr.width / 2 - r.width / 2 : 40);
  const y = ar && ar.width ? ar.bottom + 4 : (vr ? vr.top + 12 : 60);
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  setTimeout(() => {
    if (menuEl !== menu) return;
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  });
}

// ------------------------------------------------------------------ tools

export class SignatureTools {
  /** What each tool places next. */
  private armed: Record<SigKind, SigImage | null> = { signature: null, initials: null };
  /** Activating the tool after picking from the menu must not open the menu again. */
  private quietActivate = false;

  constructor(private app: App, private lib: SigLibrary, private ghost: Ghost) {}

  install() {
    const app = this.app;
    app.registerObjectType(signatureType(app));
    app.registerTool(this.tool('signature'));
    app.registerTool(this.tool('initials'));
    app.registerCommand({
      id: 'fillsign-manage-signatures',
      label: 'Manage saved signatures…',
      menu: 'tools',
      icon: Settings2,
      keywords: 'signature initials delete saved fill sign',
      enabled: () => true,
      run: () => this.manage(),
    });
    app.registerTool({ id: 'fillsign-launch', mode: 'tools', label: 'Fill & Sign', icon: FileSignature, order: 20, action: (a) => a.setMode('fill') });
    // Clicking the active tool's button again re-opens its menu (setTool ignores the active tool).
    document.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest?.('.strip-tool') as HTMLElement | null;
      const id = b?.dataset.tool;
      if (!id || id !== app.activeTool || performance.now() < suppressReopenUntil) return;
      const kind = id === TOOL.signature ? 'signature' : id === TOOL.initials ? 'initials' : null;
      if (kind && !menuEl) this.openMenu(kind);
    });
  }

  private toolId(kind: SigKind) {
    return kind === 'initials' ? TOOL.initials : TOOL.signature;
  }

  /** Open the menu of saved items for a kind. */
  openMenu(kind: SigKind) {
    const app = this.app;
    openSigMenu(app, this.lib, kind, this.toolId(kind), {
      pick: (sig) => this.arm(kind, sig),
      add: () => void this.create(kind),
      manage: () => void this.manage(kind),
      dismiss: () => {
        if (!this.armed[kind] && app.activeTool === this.toolId(kind)) app.setTool('select');
      },
    });
  }

  private arm(kind: SigKind, sig: SigImage) {
    this.armed[kind] = sig;
    if (this.app.activeTool !== this.toolId(kind)) {
      this.quietActivate = true;
      this.app.setTool(this.toolId(kind));
      this.quietActivate = false;
    }
    if (!this.app.store.isOpen) toast(`Open a PDF to place your ${NOUN[kind].one}.`);
  }

  /** Create a new signature or initials with the dialog, save it (optionally) and arm the tool. */
  async create(kind: SigKind) {
    const app = this.app;
    const res = await createSignatureDialog(app, this.lib, kind);
    if (!res) {
      if (!this.armed[kind] && app.activeTool === this.toolId(kind)) app.setTool('select');
      return;
    }
    let sig: SigImage = { id: uid('sigtmp'), url: res.png.url, w: res.png.w, h: res.png.h };
    if (res.save) {
      const r = this.lib.add({ kind, url: res.png.url, w: res.png.w, h: res.png.h, method: res.method });
      sig = r.item;
      if (!r.persisted) toast('Your browser’s storage is full, so this one is kept for this session only.', { kind: 'warn' });
    }
    this.arm(kind, sig);
    if (app.store.isOpen) toast(touchText(`Click where you want your ${NOUN[kind].one}, or drag to size it. Press Enter to place it in view.`), { ms: 4500 });
  }

  async manage(kind?: SigKind) {
    const add = await manageSignaturesDialog(this.app, this.lib);
    if (add) await this.create(add);
    else if (kind && !this.armed[kind] && this.app.activeTool === this.toolId(kind)) this.app.setTool('select');
  }

  private place(kind: SigKind, page: Page, x: number, y: number, dragged?: Box) {
    const sig = this.armed[kind];
    if (!sig) return;
    const o = newSignature(this.app, page, sig, kind, { x, y }, dragged);
    this.app.store.addObj(page.id, o, { label: kind === 'initials' ? 'Add initials' : 'Add signature' });
    this.app.setTool('select');
  }

  private ghostFor(kind: SigKind, pv: Parameters<Ghost['show']>[0], box: Box, rot: Rot) {
    const sig = this.armed[kind];
    if (!sig) return;
    const c = contentSize(box, rot);
    this.ghost.show(pv, { x: box.x + box.w / 2 - c.w / 2, y: box.y + box.h / 2 - c.h / 2, w: c.w, h: c.h }, `sig:${sig.id}`, (el) => {
      el.append(h('img', { src: sig.url, alt: '', draggable: false, class: 'fillsign-sig-img' }));
    }, rot ? `rotate(${rot}deg)` : '');
  }

  private tool(kind: SigKind): Tool {
    const app = this.app;
    const noun = NOUN[kind];
    return {
      id: this.toolId(kind),
      mode: 'fill',
      label: noun.title,
      icon: kind === 'initials' ? INITIALS_ICON : Signature,
      shortcut: kind === 'initials' ? 'Shift+I' : 's',
      order: kind === 'initials' ? 2 : 1,
      cursor: 'crosshair',
      hint: `Choose a ${noun.one}, then click on the page to place it or drag to size it. Press Enter to place it in the middle of the view.`,
      activate: () => {
        if (this.quietActivate) return;
        // Let the strip render the active button first so the menu can anchor under it.
        requestAnimationFrame(() => {
          if (app.activeTool === this.toolId(kind) && !menuEl) this.openMenu(kind);
        });
      },
      deactivate: () => {
        this.ghost.hide();
        closeSigMenu();
      },
      pointerHover: (e) => {
        if (!this.armed[kind] || menuEl || (e.hit && isOwn(e.hit))) return this.ghost.hide();
        // Follow the pointer exactly (no clamping) while hovering.
        const box = sigBox(e.page, this.armed[kind]!, kind, { x: e.x, y: e.y }, false);
        this.ghostFor(kind, e.pv, box, uprightRot(e.page.rotate));
      },
      pointerDown: (e) => {
        if (menuEl) {
          closeSigMenu();
          return true;
        }
        const sig = this.armed[kind];
        if (!sig) {
          this.openMenu(kind);
          return true;
        }
        if (e.hit && isOwn(e.hit)) return false;
        const { page, pv } = e;
        const x0 = e.x, y0 = e.y;
        const rot = uprightRot(page.rotate);
        const aspect = rot % 180 ? sig.h / sig.w : sig.w / sig.h;
        let dragged: Box | undefined;
        e.drag((x, y) => {
          if (!dragged && Math.hypot(x - x0, y - y0) * pv.scale < 5) return;
          dragged = dragAspectBox(x0, y0, x, y, aspect);
          this.ghostFor(kind, pv, dragged, rot);
        }, () => {
          this.ghost.hide();
          if (dragged && Math.min(dragged.w, dragged.h) < 6) dragged = undefined;
          this.place(kind, page, x0, y0, dragged);
        });
        return true;
      },
      keyDown: (ev) => {
        if (ev.metaKey || ev.ctrlKey || ev.altKey) return false;
        const isShortcut = kind === 'initials' ? ev.shiftKey && ev.key.toLowerCase() === 'i' : !ev.shiftKey && ev.key.toLowerCase() === 's';
        if (isShortcut) {
          this.openMenu(kind);
          return true;
        }
        if (ev.key === 'Enter' && this.armed[kind]) {
          const c = visibleCenter(app);
          if (!c) return false;
          this.place(kind, c.page, c.x, c.y);
          return true;
        }
        return false;
      },
    };
  }
}

/** "Initials" icon: two letters on a signing line. */
const INITIALS_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15V5"/><path d="M2.5 5h3"/><path d="M2.5 15h3"/><path d="M9 15V5l4 5 4-5v10"/><path d="M3 20h18"/></svg>';
