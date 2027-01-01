/**
 * Comments: sticky notes (n), stamps (k), the thread popover (text, replies, resolve, delete), the
 * Comments panel (right sidebar) and "Add Comment…" on any object. Markup (highlights) and draw
 * (pen, shapes) are their own features; their objects are comments too and use this popover/panel.
 */
import { MessageSquarePlus, MessagesSquare, StickyNote, Stamp } from 'lucide-static';
import type { App } from '../../core/app';
import { ownAnnotations } from '../../core/export';
import type { Feature, MenuItem, ObjectType, PropSpec } from '../../core/registry';
import type { Obj } from '../../core/types';
import { emitObject } from './annot';
import { clampBox, stampDefaultSize } from './geometry';
import {
  CUSTOM_STAMP_COLORS,
  DYNAMIC_STAMPS,
  dynamicSubText,
  NOTE_COLORS,
  NOTE_ICONS,
  NOTE_SIZE,
  NOTE_TOOL,
  PANEL_ID,
  STAMP_TOOL,
  STANDARD_STAMPS,
} from './model';
import { CommentsPanel } from './panel';
import { attachThreadsByName, exportNote, exportStamp, noteAppearanceContent, stampText } from './pdfout';
import { deleteThread, ThreadPopover, toggleStatus } from './popover';
import { renderNote, renderStamp } from './render';
import { openThread, setPopover } from './thread';
import './style.css';

const noteProps: PropSpec[] = [
  { key: 'color', label: 'Color', kind: 'color', options: NOTE_COLORS.map((c) => ({ value: c, label: c })), default: NOTE_COLORS[0] },
  { key: 'icon', label: 'Icon', kind: 'select', options: NOTE_ICONS, default: 'Comment' },
];

const ALL_STAMPS = [...STANDARD_STAMPS, ...DYNAMIC_STAMPS];

const noteType: ObjectType = {
  type: 'note',
  label: 'Note',
  isComment: true,
  resizable: false,
  props: noteProps,
  describe: (o) => {
    const t = String(o.text ?? '').replace(/\s+/g, ' ').trim();
    return t ? `Note: “${t.length > 60 ? `${t.slice(0, 59)}…` : t}”` : 'Note';
  },
  render: renderNote,
  onDoubleClick: (o) => openThread(o.id, 'text'),
  export: (o, ctx) => exportNote(o, ctx),
};

const stampType: ObjectType = {
  type: 'stamp',
  label: 'Stamp',
  isComment: true,
  resizable: 'aspect',
  props: [{ key: 'color', label: 'Color', kind: 'color', options: CUSTOM_STAMP_COLORS.map((c) => ({ value: c, label: c })) }],
  describe: (o) => `Stamp: ${stampText(o)}`,
  render: renderStamp,
  onDoubleClick: (o) => openThread(o.id, 'text'),
  export: (o, ctx) => exportStamp(o, ctx),
};

function placeNote(app: App, pageId: string, x: number, y: number) {
  const page = app.store.page(pageId);
  if (!page) return;
  const p = clampBox(x - NOTE_SIZE / 2, y - NOTE_SIZE / 2, NOTE_SIZE, NOTE_SIZE, page.w, page.h);
  const o = app.store.addObj(pageId, {
    type: 'note', ...p, w: NOTE_SIZE, h: NOTE_SIZE,
    color: app.toolProp(NOTE_TOOL, 'color') || NOTE_COLORS[0], icon: app.toolProp(NOTE_TOOL, 'icon') || 'Comment',
    text: '', author: app.author(), modified: Date.now(), replies: [], status: 'open',
  }, { label: 'Add note' });
  app.setTool('select');
  openThread(o.id, 'text');
}

function placeStamp(app: App, pageId: string, x: number, y: number) {
  const page = app.store.page(pageId);
  if (!page) return;
  const def = ALL_STAMPS.find((s) => s.id === app.toolProp(STAMP_TOOL, 'stamp')) || ALL_STAMPS[0];
  const author = app.author();
  const sub = def.kind === 'dynamic' ? dynamicSubText(author) : undefined;
  const size = stampDefaultSize(def.label, sub);
  const p = clampBox(x - size.w / 2, y - size.h / 2, size.w, size.h, page.w, page.h);
  app.store.addObj(pageId, {
    type: 'stamp', kind: def.kind, label: def.label, sub, color: def.color, stampName: def.stampName,
    ...p, ...size, author, modified: Date.now(), status: 'open',
  }, { label: 'Add stamp' });
  app.setTool('select');
}

/** Comments of objects owned by other features, written as threads on their annotations or as notes. */
async function exportForeignComments(app: App, ctx: Parameters<NonNullable<import('../../core/registry').ExportHooks['decoratePage']>>[0]) {
  if (ctx.flatten) return;
  const objs = ctx.page.objs.filter((o) => {
    const t = app.registry.objectTypes.get(o.type);
    return t && !t.isComment && ((o.comment && String(o.comment).trim()) || (Array.isArray(o.replies) && o.replies.length));
  });
  if (!objs.length) return;
  // An annotation of the opened file can have the name of an object, if the file was saved with InkPad before. If such
  // ones are to be removed, a thread on it would be lost.
  const own = ownAnnotations(ctx.out);
  const matched = attachThreadsByName(objs, ctx, (ref, subtype) => !own.has(ref) && !!ctx.opts.removedAnnotations?.(subtype));
  for (const o of objs) {
    if (matched.has(o.id)) continue;
    // No annotation of its own: attach a sticky note at the object's top-right corner.
    const box = { x: Math.min(ctx.w - NOTE_SIZE, o.x + o.w), y: Math.max(0, o.y - NOTE_SIZE), w: NOTE_SIZE, h: NOTE_SIZE };
    const note: Obj = { ...o, ...box, type: 'note', color: '#ffd43b', icon: 'Comment', text: String(o.comment || '') };
    emitObject(ctx, note, {
      box,
      content: noteAppearanceContent({ ...box, icon: 'Comment', color: '#ffd43b' }),
      color: '#ffd43b',
      contents: String(o.comment || ''),
      dict: { Subtype: 'Text', Name: 'Comment', Open: false },
    });
  }
}

const feature: Feature = {
  id: 'comments',
  install(app) {
    const pop = new ThreadPopover(app);
    setPopover(pop);
    const panel = new CommentsPanel(app);

    app.registerObjectType(noteType);
    app.registerObjectType(stampType);

    app.registerTool({
      id: NOTE_TOOL,
      mode: 'comment',
      label: 'Sticky note',
      icon: StickyNote,
      order: 10,
      shortcut: 'n',
      cursor: 'copy',
      hint: 'Click where the note should go, then type.',
      props: noteProps,
      pointerDown(e) {
        placeNote(e.app, e.page.id, e.x, e.y);
        return true;
      },
      keyDown(ev, a) {
        // Enter places a note in the middle of the current page (keyboard access).
        if (ev.key !== 'Enter' || !a.store.isOpen) return false;
        const id = a.viewer.currentPageId;
        const page = id && a.store.page(id);
        if (!page) return false;
        placeNote(a, page.id, page.w / 2, page.h / 3);
        return true;
      },
    });

    app.registerTool({
      id: STAMP_TOOL,
      mode: 'comment',
      label: 'Stamp',
      icon: Stamp,
      order: 30,
      shortcut: 'k',
      cursor: 'copy',
      hint: 'Pick a stamp, then click the page to place it.',
      props: [{ key: 'stamp', label: 'Stamp', kind: 'select', options: ALL_STAMPS.map((s) => ({ value: s.id, label: s.kind === 'dynamic' ? `${s.label} (with name and date)` : s.label })), default: STANDARD_STAMPS[0].id }],
      pointerDown(e) {
        placeStamp(e.app, e.page.id, e.x, e.y);
        return true;
      },
    });

    app.registerPanel({
      id: PANEL_ID,
      side: 'right',
      title: 'Comments',
      icon: MessagesSquare,
      order: 10,
      mount: (el) => panel.mount(el),
      onShow: () => panel.onShow(),
    });

    app.registerCommand({
      id: 'comments-show',
      label: 'Show Comments List',
      menu: 'view',
      icon: MessagesSquare,
      keywords: 'comments annotations notes review panel',
      run: (a) => a.shell.showRight(PANEL_ID),
    });

    app.registerObjectMenu((objs, a): MenuItem[] => {
      if (objs.length !== 1) return [];
      const o = objs[0];
      const has = o.type === 'note' || !!(o.comment && String(o.comment).trim());
      return [
        { label: o.type === 'note' ? 'Open Note' : has ? 'Edit Comment…' : 'Add Comment…', icon: MessageSquarePlus, run: () => openThread(o.id, 'text') },
        ...(has || o.replies?.length ? [
          { label: 'Reply…', run: () => openThread(o.id, 'reply') },
          { label: o.status === 'resolved' ? 'Reopen' : 'Mark Resolved', run: () => toggleStatus(a, o.id) },
        ] : []),
        ...(o.comment && o.type !== 'note' && !a.registry.objectTypes.get(o.type)?.isComment ? [{ label: 'Delete Comment', run: () => deleteThread(a, o.id) } as MenuItem] : []),
      ];
    });

    app.registerExportHook({ id: 'comments', decoratePage: (ctx) => exportForeignComments(app, ctx) });

    // A plain click (no drag) on a note opens its popover.
    let pending: { id: string; x: number; y: number } | null = null;
    let downInPages = false;
    document.addEventListener('pointerdown', (e) => (downInPages = !!(e.target as Element | null)?.closest?.('.pv')), true);
    document.addEventListener('pointerup', () => setTimeout(() => (downInPages = false), 0), true);
    app.store.on('selection', (ids) => {
      const o = ids.length === 1 ? app.store.obj(ids[0]) : undefined;
      if (!o || o.type !== 'note' || pop.isOpen(o.id) || !downInPages) return;
      pending = { id: o.id, x: o.x, y: o.y };
      const up = () => {
        window.removeEventListener('pointerup', up, true);
        setTimeout(() => {
          const cur = pending && app.store.obj(pending.id);
          if (cur && pending && cur.x === pending.x && cur.y === pending.y && app.store.selection.length === 1 && app.store.selection[0] === cur.id) pop.open(cur.id);
          pending = null;
        }, 0);
      };
      window.addEventListener('pointerup', up, true);
    });

  },
};

export default feature;
