/**
 * The drawing pad of the signature dialog: a wide "paper" area with a baseline, smooth
 * pressure-sensitive ink (real pressure for pens, speed-simulated for mice and fingers), undo and clear.
 */
import { h } from '../../core/ui';
import { drawInk, drawInkDot, drawInkSegment, inkWidth, type InkStroke } from './ink';
import { inkToPng, type PngResult } from './raster';

export class SignaturePad {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private placeholder: HTMLElement;
  private strokes: InkStroke[] = [];
  private current: InkStroke | null = null;
  private pointerId: number | null = null;
  private last = { x: 0, y: 0, t: 0, v: 0 };
  private dpr = 1;
  private cssW = 0;
  private cssH = 0;
  private ro: ResizeObserver | null = null;
  color: string;
  width: number;
  /** Called after every finished stroke, undo or clear. */
  onChange: () => void = () => {};

  constructor(o: { color: string; width: number; placeholder: string; label: string }) {
    this.color = o.color;
    this.width = o.width;
    this.canvas = h('canvas', { class: 'fillsign-pad-canvas', role: 'img', 'aria-label': o.label });
    this.placeholder = h('div', { class: 'fillsign-pad-placeholder' }, o.placeholder);
    this.el = h('div', { class: 'fillsign-pad' },
      h('div', { class: 'fillsign-pad-line', 'aria-hidden': 'true' }, h('span', null, '×')),
      this.placeholder,
      this.canvas,
    );
    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    this.canvas.addEventListener('pointerup', (e) => this.up(e));
    this.canvas.addEventListener('pointercancel', (e) => this.up(e));
    this.canvas.addEventListener('lostpointercapture', (e) => this.up(e));
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(this.el);
    }
  }

  get isEmpty() {
    return this.strokes.length === 0;
  }

  /** Size the canvas to its box (call once it is in the document). */
  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (Math.round(r.width) === this.cssW && Math.round(r.height) === this.cssH && dpr === this.dpr) return;
    this.cssW = Math.round(r.width);
    this.cssH = Math.round(r.height);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(this.cssH * dpr);
    this.redraw();
  }

  private ctx() {
    const x = this.canvas.getContext('2d');
    if (!x) throw new Error('Canvas is not available');
    x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    x.strokeStyle = this.color;
    x.fillStyle = this.color;
    return x;
  }

  redraw() {
    const x = this.canvas.getContext('2d');
    if (!x) return;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, this.canvas.width, this.canvas.height);
    x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    drawInk(x, this.strokes, this.color);
    this.placeholder.hidden = !this.isEmpty || !!this.current;
  }

  setColor(c: string) {
    this.color = c;
    this.redraw();
  }

  clear() {
    this.strokes = [];
    this.current = null;
    this.redraw();
    this.onChange();
  }

  undo() {
    this.strokes.pop();
    this.redraw();
    this.onChange();
  }

  /** High-resolution, trimmed transparent PNG of the drawing (null when empty). */
  toPng(): PngResult | null {
    return inkToPng(this.strokes, this.color);
  }

  destroy() {
    this.ro?.disconnect();
  }

  // ------------------------------------------------------------------ pointer input

  private pos(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private down(e: PointerEvent) {
    if (this.pointerId !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    this.resize();
    this.pointerId = e.pointerId;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const p = this.pos(e);
    const w = inkWidth(this.width, e.pointerType, e.pressure, 0);
    this.current = [{ x: p.x, y: p.y, w }];
    this.strokes.push(this.current);
    this.last = { x: p.x, y: p.y, t: e.timeStamp, v: 0 };
    this.placeholder.hidden = true;
    drawInkDot(this.ctx(), this.current[0]);
  }

  private move(e: PointerEvent) {
    if (e.pointerId !== this.pointerId || !this.current) return;
    e.preventDefault();
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const list = events.length ? events : [e];
    const x = this.ctx();
    for (const ev of list) {
      const p = this.pos(ev);
      const d = Math.hypot(p.x - this.last.x, p.y - this.last.y);
      if (d < 0.75) continue;
      const dt = Math.max(1, ev.timeStamp - this.last.t);
      const v = this.last.v * 0.6 + (d / dt) * 0.4;
      const prevW = this.current[this.current.length - 1].w;
      const w = inkWidth(this.width, ev.pointerType, ev.pressure, v, prevW);
      this.current.push({ x: p.x, y: p.y, w });
      this.last = { x: p.x, y: p.y, t: ev.timeStamp, v };
      const n = this.current.length;
      if (n === 2) {
        // Replace the initial dot with the start of the line.
        this.redraw();
      } else if (n >= 3) drawInkSegment(x, this.current, n - 3);
    }
  }

  private up(e: PointerEvent) {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.current = null;
    // The final segment was waiting for a following point; a full redraw completes the stroke.
    this.redraw();
    this.onChange();
  }
}
