/**
 * Touch and stylus support for iPad and other touch screens.
 *
 *  - `initTouch()` marks the document with `data-touch` (bigger targets, see styles/touch.css) and turns a
 *    long press into a `contextmenu` event, which Safari on iPad never sends.
 *  - `TouchInput` sits in front of the viewer's own press handling. One finger scrolls or uses the active
 *    tool, two fingers scroll and zoom, and a stylus draws at once.
 *  - `SelectionBar` puts Edit, Duplicate and Delete next to the selection, since there may be no keyboard.
 *
 * Mouse and trackpad input never passes through here.
 */
import { Copy, Ellipsis, Pencil, SlidersHorizontal, Trash2 } from 'lucide-static';
import type { App } from '../core/app';
import { h, toast } from '../core/ui';
import { clamp, isIOS } from '../core/util';
import type { PageView, PressTarget, Viewer } from './viewer';

/** Finger travel, in CSS px, before a press counts as a drag. */
export const SLOP = 8;
/** A second finger landing this soon after the first is a pinch, so tools wait this long before starting. */
const PINCH_WAIT_MS = 60;
/** Moving this far starts the tool at once, whatever the time. */
const SURE_MOVE = 24;
const LONG_PRESS_MS = 500;
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 30;

/** A finger, or a stylus on a touch screen. (A drawing tablet on a Mac reports 'pen' too, but acts as a mouse.) */
export function isDirect(e: { pointerType: string }): boolean {
  return e.pointerType === 'touch' || (e.pointerType === 'pen' && navigator.maxTouchPoints > 0);
}

export const touchActive = () => document.documentElement.hasAttribute('data-touch');

const isField = (el: unknown): el is HTMLElement => el instanceof HTMLElement && (el.isContentEditable || el.matches('input,textarea'));

// ------------------------------------------------------------------ document-wide setup

export function initTouch() {
  const root = document.documentElement;
  const mark = () => root.setAttribute('data-touch', '');
  if (window.matchMedia?.('(pointer: coarse)').matches) mark();
  // Laptops with a touch screen switch over at the first touch, once it is over: buttons that grow under
  // the finger would make it miss.
  document.addEventListener('pointerup', (e) => isDirect(e) && setTimeout(mark, 350), true);

  // Safari on iOS zooms the whole page when a field with small text gets focus. This stops that;
  // people can still pinch to zoom. Other browsers would honour it for pinching, so leave them alone.
  if (isIOS()) {
    const meta = document.querySelector<HTMLMetaElement>('meta[name=viewport]');
    if (meta && !/maximum-scale/.test(meta.content)) meta.content += ', maximum-scale=1';
  }
  installLongPress();
  document.addEventListener('pointerdown', () => (justFocused = null), true);
  document.addEventListener('focusin', (e) => (justFocused = isField(e.target) ? e.target : null), true);
  document.addEventListener('click', askForKeyboard);
}

/** The field that got the focus during the current tap. */
let justFocused: HTMLElement | null = null;

/**
 * Safari on iPad shows no keyboard for a field that a tap focuses while the page itself is out of focus, as it is after
 * the keyboard was closed with its own key, or on return from another tab. Asking again as the tap ends does work.
 */
function askForKeyboard() {
  if (justFocused && justFocused === document.activeElement && touchActive() && !document.hasFocus()) justFocused.focus({ preventScroll: true });
}

/** Fire `contextmenu` after a still press. Browsers that send their own keep theirs. */
function installLongPress() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let at: { id: number; x: number; y: number; due: number } | null = null;
  let firedAt = -Infinity;
  let swallowTap = false;
  const stop = () => {
    clearTimeout(timer);
    at = null;
  };
  document.addEventListener('pointerdown', (e) => {
    stop();
    swallowTap = false;
    if (!isDirect(e) || !e.isPrimary) return;
    const target = e.target as HTMLElement;
    if (target.isContentEditable || target.closest?.('input,textarea,select,[data-no-longpress]')) return;
    at = { id: e.pointerId, x: e.clientX, y: e.clientY, due: performance.now() + LONG_PRESS_MS };
    const open = () => {
      if (!at) return;
      if (performance.now() - at.due > 50) {
        // The page was busy. The finger may be up already, with that event still waiting its turn.
        at.due = Infinity;
        timer = setTimeout(open, 50);
        return;
      }
      const { x, y } = at;
      stop();
      firedAt = performance.now();
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
      // Only a handler that opened something calls preventDefault. Then lifting the finger is not a tap.
      swallowTap = !target.dispatchEvent(ev);
    };
    timer = setTimeout(open, LONG_PRESS_MS);
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (at && e.pointerId === at.id && Math.hypot(e.clientX - at.x, e.clientY - at.y) > SLOP) stop();
  }, true);
  document.addEventListener('pointerup', stop, true);
  document.addEventListener('pointercancel', stop, true);
  document.addEventListener('touchstart', (e) => e.touches.length > 1 && stop(), { capture: true, passive: true });
  document.addEventListener('contextmenu', (e) => {
    if (!e.isTrusted) return;
    if (performance.now() - firedAt < 1000) {
      // Ours already opened the menu.
      e.preventDefault();
      e.stopImmediatePropagation();
    } else stop();
  }, true);
  document.addEventListener('touchend', (e) => {
    if (swallowTap && e.cancelable) e.preventDefault();
    swallowTap = false;
  }, { capture: true, passive: false });
}

// ------------------------------------------------------------------ viewer gestures

interface Press {
  ev: PointerEvent;
  /** Null when the press is on the margin around the pages. */
  at: PressTarget | null;
  /**
   * tool: a drag drives the active tool. move: a drag moves the selection. tap: only a tap counts, and a
   * drag is left to the browser's own scrolling.
   */
  kind: 'tool' | 'move' | 'tap';
  moves: PointerEvent[];
  started: boolean;
}

interface Pinch {
  /** The two fingers, by touch identifier. A third one is ignored. */
  ids: [number, number];
  x: number;
  y: number;
  dist: number;
  scale: number;
  k: number;
  tx: number;
  ty: number;
}

/** Text position under a point, in whichever way the browser offers it. */
function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as any;
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    return p ? { node: p.offsetNode, offset: p.offset } : null;
  }
  const r = d.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

export class TouchInput {
  private press: Press | null = null;
  private pinch: Pinch | null = null;
  /** This gesture is ours: keep the browser from scrolling with it. */
  private claimed = false;
  /** The press was handled as a tap or drag, so no synthetic mouse events should follow. */
  private handled = false;
  private textFrom: { node: Node; offset: number } | null = null;
  /** What made the latest press: a finger ('touch'), a stylus ('pen') or, when empty, a mouse. */
  private dragBy = '';
  private lastTap = { t: -Infinity, x: 0, y: 0 };
  /** Once a stylus has drawn, fingers scroll instead of drawing, until a tool is picked again. */
  private fingerScrolls = false;
  /** The person asked to draw with a finger as well. */
  private fingerDraws = false;
  private penExplained = false;
  private followed = new Set<Element>();

  constructor(private app: App, private viewer: Viewer) {
    const el = viewer.el;
    document.addEventListener('pointerdown', (e) => this.fresh(e), true);
    el.addEventListener('touchstart', (e) => this.touchStart(e), { passive: false });
    el.addEventListener('touchmove', (e) => this.touchMove(e), { passive: false });
    el.addEventListener('touchend', (e) => this.touchEnd(e), { passive: false });
    el.addEventListener('touchcancel', (e) => this.touchEnd(e), { passive: false });
    // Capture on the document runs before the window listeners that tools add for a drag, so the event
    // that starts a tool also reaches it.
    document.addEventListener('pointermove', (e) => this.pointerMove(e), true);
    document.addEventListener('pointerup', (e) => this.pointerUp(e), true);
    document.addEventListener('pointercancel', (e) => this.pointerCancel(e), true);
    el.addEventListener('contextmenu', (e) => {
      // A stylus resting at the start of a stroke, or a finger on a handle, is not asking for a menu.
      if (this.press?.started || (viewer.isDragging && this.dragBy)) {
        e.preventDefault();
        e.stopPropagation();
      } else this.press = null;
    }, true);
    app.on('tool', () => (this.fingerScrolls = false));
    this.watchKeyboard();
  }

  get pinching() {
    return !!this.pinch;
  }

  /**
   * Touch events keep going to the element that was touched, even after a redraw removes it from the page.
   * They no longer reach the viewer then, so listen on the element as well.
   */
  private follow(target: EventTarget | null) {
    if (!(target instanceof Element) || this.followed.has(target)) return;
    this.followed.add(target);
    const move = (e: Event) => !target.isConnected && this.touchMove(e as TouchEvent);
    const end = (e: Event) => {
      if (!target.isConnected) this.touchEnd(e as TouchEvent);
      if ((e as TouchEvent).targetTouches?.length) return; // another finger is still on it
      this.followed.delete(target);
      target.removeEventListener('touchmove', move);
      target.removeEventListener('touchend', end);
      target.removeEventListener('touchcancel', end);
    };
    target.addEventListener('touchmove', move, { passive: false });
    target.addEventListener('touchend', end, { passive: false });
    target.addEventListener('touchcancel', end, { passive: false });
  }

  /**
   * The first finger down, or a new stylus press, anywhere in the window. Whatever came before is over, even if
   * its end got lost: the app was switched, or the page was redrawn under the finger.
   */
  private fresh(ev: PointerEvent) {
    if (!isDirect(ev) || !ev.isPrimary) return;
    const { viewer } = this;
    const by = ev.pointerType;
    if (this.press?.ev.pointerType === by) this.press = null;
    if (viewer.isDragging && this.dragBy === by) viewer.endDrag();
    if (this.pinch) this.endPinch(by === 'pen');
    // A palm often lands just before the stylus. The stylus wins unless a finger is already drawing.
    if (by === 'pen' && !this.press?.started) this.press = null;
    // Left on, these would swallow the next tap on a form field or a link.
    if (!this.press && !viewer.isDragging) this.claimed = this.handled = false;
  }

  /** Returns true when the press is taken care of here. */
  pointerDown(ev: PointerEvent, at: PressTarget | null): boolean {
    const { app, viewer } = this;
    if (!isDirect(ev)) {
      this.dragBy = '';
      return false;
    }
    this.follow(ev.target);
    if (this.press || this.pinch || viewer.isDragging) return true; // an extra finger, or a resting palm
    this.dragBy = ev.pointerType;
    const tool = app.tool();
    const drawing = !!tool?.pointerDown && tool.id !== 'select' && tool.id !== 'hand';
    this.handled = false;
    this.textFrom = null;

    if (at?.handle) {
      this.claimed = this.handled = true;
      if (at.under) this.press = { ev, at, kind: 'tool', moves: [], started: false };
      else viewer.press(ev, at);
      return true;
    }
    if (ev.pointerType === 'pen' && at && drawing) {
      if (tool!.freehand && !this.fingerScrolls && !this.fingerDraws) this.penTakesOver();
      this.claimed = true;
      this.press = { ev, at, kind: 'tool', moves: [], started: false };
      this.start(null);
      return true;
    }
    let kind: Press['kind'] = 'tap';
    if (at && drawing && !(tool!.freehand && this.fingerScrolls)) kind = 'tool';
    else if (at?.hit && !drawing && tool?.id !== 'hand' && viewer.canMove(at.hit) && app.store.selection.includes(at.hit.id)) kind = 'move';
    this.claimed = kind !== 'tap';
    this.press = { ev, at, kind, moves: [], started: false };
    return true;
  }

  private penTakesOver() {
    this.fingerScrolls = true;
    if (this.penExplained) return;
    this.penExplained = true;
    const run = () => {
      this.fingerDraws = true;
      this.fingerScrolls = false;
    };
    toast('The stylus draws and your finger scrolls.', { ms: 6000, action: { label: 'Draw with finger too', run } });
  }

  /** Hand the press to the viewer, then replay the movement that was held back. */
  private start(current: PointerEvent | null, drag = !!current) {
    const p = this.press!;
    p.started = this.handled = true;
    const { viewer } = this;
    const tool = this.app.tool();
    const onText = !!tool?.textSelect && !!p.at && !p.at.hit && viewer.isTextTarget(p.at.pv, p.ev.target);
    viewer.press(p.ev, p.at!, drag);
    if (onText) this.textFrom = this.caret(p.ev);
    for (const m of p.moves) if (m !== current) viewer.replayDrag(m);
    p.moves = [];
    if (current && this.textFrom) this.extendText(current);
  }

  private pointerMove(e: PointerEvent) {
    const p = this.press;
    if (!p || e.pointerId !== p.ev.pointerId) return;
    if (p.started) {
      if (this.textFrom) this.extendText(e);
      return;
    }
    const moved = Math.hypot(e.clientX - p.ev.clientX, e.clientY - p.ev.clientY);
    if (p.kind === 'tap') {
      if (moved > SLOP) this.press = null;
      return;
    }
    p.moves.push(e);
    if (moved > SURE_MOVE || (moved > SLOP && e.timeStamp - p.ev.timeStamp > PINCH_WAIT_MS)) this.start(e);
  }

  private pointerUp(e: PointerEvent) {
    const p = this.press;
    if (!p || e.pointerId !== p.ev.pointerId) return;
    const { started } = p;
    // A quick short stroke can be over before it counted as a drag.
    const flick = !started && p.kind !== 'tap' && Math.hypot(e.clientX - p.ev.clientX, e.clientY - p.ev.clientY) > SLOP;
    if (flick) {
      this.start(null, true);
      if (this.textFrom) this.extendText(e);
    }
    this.press = null;
    this.textFrom = null;
    if (started || !(flick || this.tap(p))) return;
    // The tool only heard about the press just now, so listeners it added on the window missed this event.
    // Send it round again: to them it is an ordinary press and release.
    e.stopImmediatePropagation();
    // Selecting an item redraws it, and an event sent to an element that has left the page goes nowhere.
    const to = (e.target as Node).isConnected ? e.target! : this.viewer.el;
    to.dispatchEvent(new PointerEvent('pointerup', e));
  }

  private pointerCancel(e: PointerEvent) {
    if (e.pointerId !== this.press?.ev.pointerId) return;
    this.press = null;
    this.textFrom = null;
  }

  /** Returns true when the tap was passed on to the viewer. */
  private tap(p: Press): boolean {
    const { app, viewer } = this;
    const tool = app.tool();
    const now = performance.now();
    const { clientX: x, clientY: y } = p.ev;
    const twice = now - this.lastTap.t < DOUBLE_TAP_MS && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) < DOUBLE_TAP_PX;
    this.lastTap = twice ? { t: -Infinity, x, y } : { t: now, x, y };
    if (!p.at) {
      viewer.commitEdits();
      app.store.clearSelection();
      return false;
    }
    if (p.at.under) p.at = { ...p.at, hit: p.at.under, handle: null, objEl: null, under: undefined };
    // With the stylus drawing, a finger tap must not leave a dot.
    if (p.kind === 'tap' && tool?.freehand) return false;
    // A tap can't select text. On a mark it selects the mark, elsewhere it does nothing.
    if (tool?.textSelect && !p.at.hit) return false;
    this.handled = true;
    if (twice && !p.at.hit && (tool?.id === 'select' || tool?.id === 'hand')) {
      if (viewer.zoomMode === 'custom') viewer.setZoom('fit-width');
      else viewer.zoomAt(viewer.scale * 2, x, y);
      return false;
    }
    viewer.press(p.ev, p.at);
    return true;
  }

  // ---------------------------------------------------------------- text under a finger

  private caret(e: PointerEvent) {
    const c = caretAt(e.clientX, e.clientY);
    return c && c.node.nodeType === Node.TEXT_NODE && this.viewer.isTextNode(c.node) ? c : null;
  }

  /** Touch browsers scroll instead of selecting, so stretch the selection from here. */
  private extendText(e: PointerEvent) {
    const to = this.caret(e);
    if (to && this.textFrom) window.getSelection()?.setBaseAndExtent(this.textFrom.node, this.textFrom.offset, to.node, to.offset);
  }

  // ---------------------------------------------------------------- pinch and scrolling

  /** The pinching fingers, or null once either has lifted. */
  private pair(e: TouchEvent): [Touch, Touch] | null {
    const [a, b] = this.pinch!.ids.map((id) => Array.from(e.touches).find((t) => t.identifier === id));
    return a && b ? [a, b] : null;
  }

  private fingers(e: TouchEvent) {
    // A finger on a page that was redrawn since still counts: its element is just no longer in the document.
    const ours = (n: Node) => this.viewer.el.contains(n) || !n.isConnected;
    return Array.from(e.touches).filter((t) => (t as any).touchType !== 'stylus' && ours(t.target as Node));
  }

  private touchStart(e: TouchEvent) {
    const f = this.fingers(e);
    // Not cancelable means the browser is already scrolling with the first finger.
    if (f.length !== 2 || !e.cancelable || this.press?.started || this.viewer.isDragging) return;
    e.preventDefault();
    this.press = null;
    this.claimed = this.handled = true;
    const [a, b] = f;
    const x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2;
    const { pagesEl } = this.viewer;
    const r = pagesEl.getBoundingClientRect();
    pagesEl.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
    pagesEl.style.willChange = 'transform';
    this.pinch = { ids: [a.identifier, b.identifier], x, y, dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), scale: this.viewer.scale, k: 1, tx: 0, ty: 0 };
    this.viewer.emit('gesture', true);
  }

  private touchMove(e: TouchEvent) {
    const p = this.pinch;
    if (p) {
      if (e.cancelable) e.preventDefault();
      const pair = this.pair(e);
      if (!pair) return;
      const [a, b] = pair;
      const k = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / p.dist;
      p.k = clamp(k, 0.1 / p.scale, 8 / p.scale);
      p.tx = (a.clientX + b.clientX) / 2 - p.x;
      p.ty = (a.clientY + b.clientY) / 2 - p.y;
      this.viewer.pagesEl.style.transform = `translate(${p.tx}px, ${p.ty}px) scale(${p.k})`;
      return;
    }
    if (this.claimed && e.cancelable) e.preventDefault();
  }

  private touchEnd(e: TouchEvent) {
    if (this.pinch && !this.pair(e)) this.endPinch();
    if (this.handled && e.cancelable) e.preventDefault();
    askForKeyboard();
    if (!e.touches.length) this.claimed = this.handled = false;
  }

  /** `cancel` puts the page back as it was before the pinch. */
  private endPinch(cancel = false) {
    const p = this.pinch!;
    this.pinch = null;
    const { viewer } = this;
    const { style } = viewer.pagesEl;
    style.transform = style.transformOrigin = style.willChange = '';
    // A steady two-finger drag is a scroll: keep the zoom exactly as it was.
    if (cancel) p.tx = p.ty = 0;
    if (cancel || Math.abs(p.k - 1) < 0.04) viewer.el.scrollBy({ left: -p.tx, top: -p.ty, behavior: 'instant' as ScrollBehavior });
    else viewer.zoomAt(p.scale * p.k, p.x, p.y, p.x + p.tx, p.y + p.ty);
    viewer.emit('gesture', false);
  }

  // ---------------------------------------------------------------- on-screen keyboard

  /**
   * The keyboard slides over the page without making the page smaller, and our editors focus without scrolling.
   * So bring whatever is being typed in above it.
   */
  private watchKeyboard() {
    const screen = window.visualViewport;
    if (!screen) return;
    const { viewer } = this;
    const { el, pagesEl } = viewer;
    let up = false;
    const update = () => {
      const focused = document.activeElement;
      let field = touchActive() && isField(focused) && el.contains(focused) ? focused : null;
      const view = el.getBoundingClientRect();
      const shown = screen.height < view.bottom;
      const closed = up && !shown;
      up = shown;
      if (closed && field && !document.hasFocus()) {
        // The keyboard's own key closed it: the person is done typing. Safari would leave the field half in focus,
        // and then show no keyboard for the next one either.
        viewer.commitEdits();
        field.blur();
        field = null;
      }
      // Safari moves the whole window up to show a field, and the toolbar out of sight. Put it back, since moving the
      // page is enough. Only a field too tall for the space that is left needs Safari's way.
      const fits = !!field && field.offsetHeight + 80 < Math.min(view.bottom, screen.height) - view.top;
      if (fits && screen.offsetTop > 0 && screen.scale === 1) window.scrollTo(0, 0);
      const r = field?.getBoundingClientRect();
      // Room below the last page, so that it can move up as well, and so can a note that hangs below it.
      const last = pagesEl.lastElementChild?.getBoundingClientRect().bottom ?? Infinity;
      pagesEl.style.paddingBottom = r && shown ? `${view.bottom - screen.height + 24 + Math.max(0, r.bottom - last)}px` : '';
      if (!r) return;
      const bottom = Math.min(view.bottom, screen.offsetTop + screen.height);
      const by = Math.min(r.bottom + 16 - bottom, r.top - view.top - 64); // never push its top out of sight
      if (by > 0) el.scrollBy({ top: by, behavior: 'instant' as ScrollBehavior });
    };
    screen.addEventListener('resize', update);
    screen.addEventListener('scroll', update);
    // The keyboard is already up when moving from one field to the next.
    el.addEventListener('focusin', () => requestAnimationFrame(update));
  }
}

// ------------------------------------------------------------------ selection bar

/** Floating actions beside the selected items. Shown on touch screens only. */
export class SelectionBar {
  readonly el = h('div', { class: 'touch-bar', role: 'toolbar', 'aria-label': 'Selection', hidden: true });
  private key = '';
  private frame = 0;
  private busy = false;

  constructor(private app: App, private stage: HTMLElement) {
    stage.append(this.el);
    const update = () => {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.update());
    };
    const { store, viewer } = app;
    store.on('selection', update);
    store.on('change', update);
    viewer.on('layout', update);
    viewer.on('gesture', (on) => {
      this.busy = on;
      update();
    });
    app.on('view', update);
    app.on('tool', update);
    viewer.el.addEventListener('scroll', update, { passive: true });
    // A laptop's first touch may have selected something just before touch mode came on.
    new MutationObserver(update).observe(document.documentElement, { attributeFilter: ['data-touch'] });
  }

  private update() {
    const { app, el } = this;
    const { store, viewer } = app;
    const box = touchActive() && !this.busy && !viewer.isEditing && app.activeView === 'pages' ? viewer.selectionBox() : null;
    const pv: PageView | undefined = box ? viewer.pageView(box.pageId) : undefined;
    if (!box || !pv) {
      el.hidden = true;
      return;
    }
    const objs = store.selectedObjs();
    const locked = objs.some((o) => o.locked);
    const type = objs.length === 1 ? app.registry.objectTypes.get(objs[0].type) : undefined;
    const canEdit = !!type?.onDoubleClick && !locked;
    const key = `${store.selection.join()}|${locked}|${canEdit}`;
    if (key !== this.key) {
      this.key = key;
      const button = (icon: string, label: string, run: () => void, cls = '') => h('button', { class: `touch-bar-btn ${cls}`, title: label, 'aria-label': label, html: icon, onclick: run });
      const more = button(Ellipsis, 'More', () => {
        const r = more.getBoundingClientRect();
        viewer.selectionMenu(r.left, r.bottom + 6);
      });
      el.replaceChildren(
        ...(canEdit ? [button(Pencil, 'Edit', () => viewer.editSelection())] : []),
        ...(locked ? [] : [
          button(SlidersHorizontal, 'Properties', () => app.shell.showRight('properties')),
          button(Copy, 'Duplicate', () => void store.duplicateObjs(store.selection)),
          button(Trash2, 'Delete', () => store.removeObjs(store.selection), 'danger'),
        ]),
        more,
      );
    }
    el.hidden = false;
    // Above the selection when there is room, otherwise below it, and always inside the stage.
    const s = this.stage.getBoundingClientRect();
    const a = viewer.pageToClient(pv, box.rect.x, box.rect.y);
    const b = viewer.pageToClient(pv, box.rect.x + box.rect.w, box.rect.y + box.rect.h);
    const top = Math.min(a.y, b.y) - s.top, bottom = Math.max(a.y, b.y) - s.top;
    const w = el.offsetWidth, hgt = el.offsetHeight, edge = 64;
    // The handles of a very small item stand further out.
    const gap = Math.min(bottom - top, Math.abs(b.x - a.x)) < 44 ? 32 : 18;
    if (bottom < 0 || top > s.height) {
      el.hidden = true;
      return;
    }
    const y = top - hgt - gap >= edge ? top - hgt - gap : bottom + gap;
    el.style.left = `${clamp((a.x + b.x) / 2 - s.left - w / 2, 8, Math.max(8, s.width - w - 8))}px`;
    el.style.top = `${clamp(y, edge, Math.max(edge, s.height - hgt - 84))}px`;
  }
}
