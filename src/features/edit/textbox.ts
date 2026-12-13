/** Text box tool (t) and the 'textbox' object type. */
import { Type } from 'lucide-static';
import type { App } from '../../core/app';
import type { ObjectType, Tool } from '../../core/registry';
import { uid } from '../../core/util';
import { dragRect } from './drag';
import { attachEditor, lastPointerPos, startEditing } from './editor';
import { minBoxWidth } from './layout';
import { describeText, exportTextContent, isTextObj, metricsOf, renderTextContent, syncTextSize, TEXT_PROPS, TEXT_TOOL_PROPS, textHandleDrag, textHandles, type TextObj } from './text';

export const TEXTBOX_TOOL = 'textbox';

export const textboxType: ObjectType<TextObj> = {
  type: 'textbox',
  label: 'Text box',
  props: TEXT_PROPS,
  render(o, el, ctx) {
    if (attachEditor(o, el, ctx)) return;
    renderTextContent(o, el, ctx.scale);
  },
  export: (o, ctx) => exportTextContent(o, ctx),
  handles: textHandles,
  onHandleDrag: (o, id, x) => textHandleDrag(o, id, x),
  onDoubleClick(o, _el, ctx) {
    startEditing(ctx.app, o.id, { caret: lastPointerPos() });
  },
  contextItems: (o, app) => [{ label: 'Edit text', run: () => startEditing(app, o.id) }],
  describe: describeText('Text'),
};

/** A new text box with the tool's settings. `width` set = fixed width (wrapping). */
export function newTextBox(app: App, x: number, y: number, width?: number): TextObj {
  const p = <T>(k: string) => app.toolProp<T>(TEXTBOX_TOOL, k);
  const o: TextObj = {
    id: uid('tb'),
    type: 'textbox',
    x,
    y,
    w: width || 10,
    h: 10,
    text: '',
    family: p('family') || 'helvetica',
    size: Number(p('size')) || 12,
    bold: !!p('bold'),
    italic: !!p('italic'),
    underline: false,
    color: p('color') || '#111111',
    align: p('align') || 'left',
    lineHeight: 1.2,
    padding: 2,
    backgroundOn: false,
    background: '#ffffff',
    borderOn: false,
    border: '#111111',
    borderWidth: 1,
    widthMode: width ? 'fixed' : 'auto',
    author: app.author(),
    created: Date.now(),
  };
  if (width) o.w = Math.max(minBoxWidth(metricsOf(o)), width);
  syncTextSize(o);
  return o;
}

export function textboxTool(): Tool {
  return {
    id: TEXTBOX_TOOL,
    mode: 'edit',
    label: 'Add text',
    icon: Type,
    shortcut: 't',
    order: 10,
    cursor: 'text',
    hint: 'Click to type, or drag to set the width so the text wraps.',
    props: TEXT_TOOL_PROPS,
    pointerDown(e) {
      const { app, page } = e;
      if (e.hit) {
        if (isTextObj(e.hit) && !e.hit.locked) {
          app.setTool('select');
          startEditing(app, e.hit.id, { caret: { x: e.ev.clientX, y: e.ev.clientY } });
          return true;
        }
        return false;
      }
      dragRect(e, 'edit-drag-text', (r, dragged) => {
        const size = Number(app.toolProp(TEXTBOX_TOOL, 'size')) || 12;
        const inset = 2;
        // Click: the first line is centred on the pointer. Drag: the box covers the dragged width.
        const width = dragged && r.w * app.viewer.scale > 6 ? r.w : 0;
        const left = width ? r.x : e.x - inset;
        const top = width ? r.y : e.y - inset - (size * 1.2) / 2;
        const o = newTextBox(app, left, top, width || undefined);
        o.x = Math.max(0, Math.min(o.x, page.w - Math.min(o.w, page.w)));
        o.y = Math.max(0, Math.min(o.y, page.h - Math.min(o.h, page.h)));
        const st = app.store;
        const before = st.checkpoint();
        (st.page(page.id) || page).objs.push(o);
        app.setTool('select');
        startEditing(app, o.id, { isNew: true, before });
      });
      return true;
    },
  };
}
