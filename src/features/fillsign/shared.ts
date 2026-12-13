/** Shared constants and small DOM helpers for the Fill & Sign feature. */
import type { App } from '../../core/app';
import type { Obj, Page } from '../../core/types';
import type { PageView } from '../../ui/viewer';
import { clamp, type Rot } from './geometry';

export const FEATURE_ID = 'fillsign';

export const TYPE_SIGNATURE = 'signature';
export const TYPE_FILLTEXT = 'filltext';
export const TYPE_MARK = 'mark';
export const OWN_TYPES = new Set([TYPE_SIGNATURE, TYPE_FILLTEXT, TYPE_MARK]);

export const TOOL = {
  text: 'fillsign-text',
  date: 'fillsign-date',
  check: 'fillsign-check',
  cross: 'fillsign-cross',
  circle: 'fillsign-circle',
  line: 'fillsign-line',
  dot: 'fillsign-dot',
  signature: 'fillsign-signature',
  initials: 'fillsign-initials',
} as const;

/** Ink colours offered for signatures, fill text and marks. */
export const INKS: { value: string; label: string }[] = [
  { value: '#000000', label: 'Black' },
  { value: '#1d4ed8', label: 'Blue' },
  { value: '#1e3a8a', label: 'Dark blue' },
  { value: '#c81e1e', label: 'Red' },
];

export const isOwn = (o: Obj | null | undefined): boolean => !!o && OWN_TYPES.has(o.type);

/**
 * Page and point at the centre of the visible part of the current page (keyboard placement).
 * Null when no page is visible.
 */
export function visibleCenter(app: App): { page: Page; pv: PageView; x: number; y: number } | null {
  const v = app.viewer;
  const id = v?.currentPageId;
  const pv = id ? v.pageView(id) : undefined;
  if (!pv) return null;
  const vr = v.el.getBoundingClientRect();
  const pr = pv.el.getBoundingClientRect();
  const cx = (Math.max(vr.left, pr.left) + Math.min(vr.right, pr.right)) / 2;
  const cy = (Math.max(vr.top, pr.top) + Math.min(vr.bottom, pr.bottom)) / 2;
  const p = v.clientToPage(pv, cx, cy);
  return { page: pv.page, pv, x: clamp(p.x, 0, pv.page.w), y: clamp(p.y, 0, pv.page.h) };
}

/** CSS transform that rotates content clockwise by `rot` about its centre (after centring it). */
export function centredRotation(rot: Rot): string {
  return rot ? `translate(-50%, -50%) rotate(${rot}deg)` : 'translate(-50%, -50%)';
}

/**
 * A translucent preview that follows the pointer over a page (placing signatures, marks, dates).
 * It lives in the 'fillsign-ghost' page layer, so it is rotated and scaled exactly like real objects.
 */
export class Ghost {
  readonly el: HTMLElement;
  private key = '';

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'fillsign-ghost';
    this.el.setAttribute('aria-hidden', 'true');
  }

  /**
   * Show at a page position. `left/top/width/height` are page points; `build` fills the element
   * (called only when `key` or the scale changes). `origin` is the CSS transform-origin.
   */
  show(pv: PageView, r: { x: number; y: number; w: number; h: number }, key: string, build: (el: HTMLElement, scale: number) => void, transform = '', origin = '50% 50%') {
    const layer = pv.layers.get('fillsign-ghost');
    if (!layer) return;
    const s = pv.scale;
    if (this.el.parentElement !== layer) layer.append(this.el);
    const k = `${key}|${s}`;
    if (k !== this.key) {
      this.key = k;
      this.el.replaceChildren();
      build(this.el, s);
    }
    const st = this.el.style;
    st.left = `${r.x * s}px`;
    st.top = `${r.y * s}px`;
    st.width = `${r.w * s}px`;
    st.height = `${r.h * s}px`;
    st.transform = transform;
    st.transformOrigin = origin;
    this.el.hidden = false;
  }

  hide() {
    this.el.hidden = true;
  }

  destroy() {
    this.el.remove();
    this.key = '';
  }
}
