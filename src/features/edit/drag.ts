/** Rubber-band rectangle for rectangle-creating tools (white-out, link). */
import type { ToolEvent } from '../../core/registry';
import type { Rect } from '../../core/types';
import { h } from '../../core/ui';
import { rectFromPoints } from '../../core/util';

/**
 * Track a drag from the tool event; `done(rect, dragged)` gets the rectangle clamped to the page and
 * whether the pointer moved enough to count as a drag (otherwise it was a click).
 */
export function dragRect(e: ToolEvent, cls: string, done: (r: Rect, dragged: boolean) => void) {
  const s = e.app.viewer.scale;
  const { page } = e;
  const box = h('div', { class: `edit-drag-box ${cls}` });
  let r: Rect = { x: e.x, y: e.y, w: 0, h: 0 };
  let shown = false;
  const clampPt = (v: number, max: number) => Math.min(max, Math.max(0, v));
  e.drag(
    (x, y) => {
      r = rectFromPoints(clampPt(e.x, page.w), clampPt(e.y, page.h), clampPt(x, page.w), clampPt(y, page.h));
      if (!shown && (r.w + r.h) * s > 6) {
        e.pv.objLayer.append(box);
        shown = true;
      }
      Object.assign(box.style, { left: `${r.x * s}px`, top: `${r.y * s}px`, width: `${r.w * s}px`, height: `${r.h * s}px` });
    },
    () => {
      box.remove();
      done(r, shown);
    },
  );
}

/** A default-size rectangle centred on a click, kept inside the page. */
export function rectAround(x: number, y: number, w: number, h: number, pw: number, ph: number): Rect {
  return { x: Math.min(Math.max(0, x - w / 2), Math.max(0, pw - w)), y: Math.min(Math.max(0, y - h / 2), Math.max(0, ph - h)), w, h };
}
