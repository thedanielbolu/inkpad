/** Built-in modes, tools and commands that every build has (features add the rest). */
import { BookOpen, FolderOpen, Hand, LayoutGrid, MessageSquare, MousePointer2, Redo2, RotateCcw, RotateCw, Save, Shield, Signature, SquarePen, TextCursor, Trash2, Undo2, Wrench, ZoomIn, ZoomOut } from 'lucide-static';
import type { App } from './app';
import { isTyping } from './ui';

export function installBuiltins(app: App) {
  // Modes (toolbar tabs). Features add tools to them by `mode` id.
  app.registerMode({ id: 'view', label: 'View', order: 0, icon: BookOpen });
  app.registerMode({ id: 'comment', label: 'Comment', order: 10, icon: MessageSquare });
  app.registerMode({ id: 'fill', label: 'Fill & Sign', order: 20, icon: Signature });
  app.registerMode({ id: 'edit', label: 'Edit', order: 30, icon: SquarePen });
  app.registerMode({ id: 'organize', label: 'Organize', order: 40, view: 'organize', icon: LayoutGrid });
  app.registerMode({ id: 'protect', label: 'Protect', order: 50, icon: Shield });
  app.registerMode({ id: 'tools', label: 'Tools', order: 60, icon: Wrench });

  app.registerTool({ id: 'select', mode: 'all', label: 'Select', icon: MousePointer2, shortcut: 'v', order: 0, cursor: 'default', hint: 'Click an item to select it. Drag to move; drag on empty space to select several.', touchHint: 'Tap an item to select it, then drag to move it. Pinch to zoom.' });
  app.registerTool({ id: 'hand', mode: 'all', label: 'Hand', icon: Hand, shortcut: 'h', order: 1, cursor: 'grab', hint: 'Drag to scroll. Hold Space with any tool for the hand.', touchHint: 'Drag to scroll. Pinch to zoom.' });
  app.registerTool({ id: 'text-select', mode: 'view', label: 'Select text', icon: TextCursor, shortcut: 'Shift+T', order: 2, cursor: 'text', textSelect: true, hint: 'Drag across text to select and copy it.', touchHint: 'Touch and hold text to select and copy it.' });

  const doc = () => app.store.isOpen;
  const notTyping = () => app.store.isOpen && !isTyping();

  app.registerCommand({ id: 'open', label: 'Open…', menu: 'file', shortcut: 'Mod+O', icon: FolderOpen, enabled: () => true, run: () => app.openDialog() });
  app.registerCommand({ id: 'save', label: 'Save', menu: 'file', shortcut: 'Mod+S', icon: Save, enabled: doc, run: () => app.save() });
  app.registerCommand({ id: 'save-as', label: 'Save As…', menu: 'file', shortcut: 'Mod+Shift+S', enabled: doc, run: () => app.saveAs() });
  app.registerCommand({
    id: 'close-document',
    label: 'Close Document',
    menu: 'file',
    enabled: doc,
    run: async () => {
      if (await app.confirmDiscard()) app.closeDocument();
    },
  });

  app.registerCommand({
    id: 'undo',
    label: 'Undo',
    menu: 'edit',
    shortcut: 'Mod+Z',
    icon: Undo2,
    enabled: () => true,
    run: () => {
      if (isTyping()) document.execCommand('undo');
      else {
        app.viewer.commitEdits();
        app.store.undo();
      }
    },
  });
  app.registerCommand({
    id: 'redo',
    label: 'Redo',
    menu: 'edit',
    shortcut: 'Mod+Shift+Z',
    icon: Redo2,
    enabled: () => true,
    run: () => (isTyping() ? document.execCommand('redo') : app.store.redo()),
  });
  app.registerCommand({
    id: 'delete',
    label: 'Delete',
    menu: 'edit',
    icon: Trash2,
    enabled: () => true,
    run: () => {
      if (isTyping()) document.execCommand('delete');
      else if (app.store.selection.length) app.store.removeObjs(app.store.selection);
    },
  });
  app.registerCommand({
    id: 'select-all',
    label: 'Select All',
    menu: 'edit',
    shortcut: 'Mod+A',
    enabled: () => true,
    run: () => {
      if (isTyping()) document.execCommand('selectAll');
      else app.viewer.selectAll();
    },
  });
  app.registerCommand({ id: 'duplicate', label: 'Duplicate', menu: 'edit', shortcut: 'Mod+D', enabled: () => notTyping() && app.store.selection.length > 0, run: () => void app.store.duplicateObjs(app.store.selection) });

  app.registerCommand({ id: 'zoom-in', label: 'Zoom In', menu: 'view', shortcut: 'Mod+Plus', icon: ZoomIn, enabled: doc, run: () => app.viewer.zoomBy(1.25) });
  app.registerCommand({ id: 'zoom-out', label: 'Zoom Out', menu: 'view', shortcut: 'Mod+Minus', icon: ZoomOut, enabled: doc, run: () => app.viewer.zoomBy(0.8) });
  app.registerCommand({ id: 'zoom-actual', label: 'Actual Size', menu: 'view', shortcut: 'Mod+0', enabled: doc, run: () => app.viewer.setZoom(1) });
  app.registerCommand({ id: 'zoom-fit-width', label: 'Fit Width', menu: 'view', shortcut: 'Mod+1', enabled: doc, run: () => app.viewer.setZoom('fit-width') });
  app.registerCommand({ id: 'zoom-fit-page', label: 'Fit Page', menu: 'view', shortcut: 'Mod+2', enabled: doc, run: () => app.viewer.setZoom('fit-page') });
  app.registerCommand({ id: 'toggle-sidebar', label: 'Show/Hide Sidebar', menu: 'view', shortcut: 'Mod+Alt+S', enabled: () => true, run: () => app.shell.toggleLeft() });
  app.registerCommand({ id: 'toggle-properties', label: 'Show/Hide Properties', menu: 'view', shortcut: 'Mod+Alt+P', enabled: () => true, run: () => app.shell.toggleRight() });
  app.registerCommand({ id: 'next-page', label: 'Next Page', menu: 'view', enabled: doc, run: () => app.viewer.goToPage(app.viewer.currentPageIndex() + 1) });
  app.registerCommand({ id: 'prev-page', label: 'Previous Page', menu: 'view', enabled: doc, run: () => app.viewer.goToPage(app.viewer.currentPageIndex() - 1) });
  app.registerCommand({ id: 'first-page', label: 'First Page', menu: 'view', enabled: doc, run: () => app.viewer.goToPage(0) });
  app.registerCommand({ id: 'last-page', label: 'Last Page', menu: 'view', enabled: doc, run: () => app.viewer.goToPage(app.store.pages.length - 1) });

  const targetPages = () => {
    const sel = app.shell?.selectedPageIds?.() || [];
    return sel.length ? sel : app.viewer.currentPageId ? [app.viewer.currentPageId] : [];
  };
  app.registerCommand({ id: 'rotate-cw', label: 'Rotate Page Right', menu: 'document', shortcut: 'Mod+Shift+Plus', icon: RotateCw, enabled: doc, run: () => app.store.rotatePages(targetPages(), 90) });
  app.registerCommand({ id: 'rotate-ccw', label: 'Rotate Page Left', menu: 'document', shortcut: 'Mod+Shift+Minus', icon: RotateCcw, enabled: doc, run: () => app.store.rotatePages(targetPages(), -90) });
}
