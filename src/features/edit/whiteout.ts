/** White-out (w): opaque rectangles that hide page content, burned into the saved page. */
import { RectangleHorizontal } from 'lucide-static';
import type { ObjectType, PropSpec, Tool } from '../../core/registry';
import type { Obj } from '../../core/types';
import { uid } from '../../core/util';
import { dragRect, rectAround } from './drag';

export const WHITEOUT_TOOL = 'whiteout';

const FILL_OPTIONS = ['#ffffff', '#fafaf7', '#f2f2f2', '#e6e6e6', '#000000'].map((v) => ({ value: v, label: v }));

const PROPS: PropSpec[] = [{ key: 'color', label: 'Fill', kind: 'color', options: FILL_OPTIONS, default: '#ffffff' }];

export const whiteoutType: ObjectType = {
  type: 'whiteout',
  label: 'White-out',
  props: PROPS,
  render(o, el) {
    el.classList.add('edit-whiteout');
    el.style.background = o.color || '#ffffff';
  },
  export(o, ctx) {
    ctx.drawRect(o.x, o.y, o.w, o.h, { fill: o.color || '#ffffff', opacity: o.opacity ?? 1 });
  },
  describe: () => 'White-out',
};

export function whiteoutTool(): Tool {
  return {
    id: WHITEOUT_TOOL,
    mode: 'edit',
    label: 'White-out',
    icon: RectangleHorizontal,
    shortcut: 'w',
    order: 30,
    sticky: true,
    cursor: 'crosshair',
    hint: 'Drag over content to cover it. The covered area is saved as part of the page.',
    props: PROPS,
    pointerDown(e) {
      if (e.hit?.type === 'whiteout') return false;
      const { app, page } = e;
      dragRect(e, 'edit-drag-whiteout', (r, dragged) => {
        const rect = dragged && r.w > 1 && r.h > 1 ? r : rectAround(e.x, e.y, 96, 18, page.w, page.h);
        const o: Partial<Obj> & { type: string } = {
          id: uid('wo'),
          type: 'whiteout',
          ...rect,
          color: app.toolProp(WHITEOUT_TOOL, 'color') || '#ffffff',
          created: Date.now(),
        };
        app.store.addObj(page.id, o, { select: true, label: 'Add white-out' });
      });
      return true;
    },
  };
}
