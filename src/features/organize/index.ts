/**
 * Organize: the page grid view (mode 'organize'), page operations (insert, blank, rotate,
 * delete, duplicate, extract, split, replace, reverse) and Combine files.
 */
import { ArrowDownUp, Combine, CopyPlus, FileOutput, FilePlus, FilePlusCorner, LayoutGrid, Replace, RotateCcw, RotateCw, Scissors, Trash2 } from 'lucide-static';
import type { App } from '../../core/app';
import type { Command, Feature } from '../../core/registry';
import { isTyping } from '../../core/ui';
import { Organizer } from './actions';
import { combineFiles } from './combine';
import { OrganizeView } from './view';
import './style.css';

const feature: Feature = {
  id: 'organize',
  install(app) {
    const org = new Organizer(app);
    const view = new OrganizeView(app, org);
    org.host = view;

    app.registerView({ id: 'organize', mount: (el) => view.mount(el), show: () => view.show(), hide: () => view.hide() });

    const doc = () => app.store.isOpen;
    const inOrganize = () => app.activeView === 'organize' && app.store.isOpen && !isTyping();

    // ---------------------------------------------------------------- commands (ids wired to the desktop menu)
    const cmd = (c: Command) => app.registerCommand(c);
    cmd({ id: 'combine', label: 'Combine Files…', menu: 'file', icon: Combine, enabled: () => true, keywords: 'merge join append binder', run: () => combineFiles(app, org) });
    cmd({ id: 'insert-pages', label: 'Insert Pages from File…', menu: 'document', icon: FilePlus, enabled: doc, keywords: 'add append import', run: () => org.insertFromFile() });
    cmd({ id: 'insert-blank', label: 'Insert Blank Page…', menu: 'document', icon: FilePlusCorner, enabled: doc, keywords: 'empty new page', run: () => org.insertBlank() });
    cmd({ id: 'delete-pages', label: 'Delete Pages…', menu: 'document', icon: Trash2, enabled: doc, keywords: 'remove pages', run: () => org.deletePages() });
    cmd({ id: 'extract-pages', label: 'Extract Pages…', menu: 'document', icon: FileOutput, enabled: doc, keywords: 'save pages copy', run: () => org.extract() });
    cmd({ id: 'split', label: 'Split Document…', menu: 'document', icon: Scissors, enabled: doc, keywords: 'divide separate parts', run: () => org.split() });
    cmd({ id: 'organize-duplicate-pages', label: 'Duplicate Pages', menu: 'document', icon: CopyPlus, enabled: doc, keywords: 'copy page', run: () => org.duplicate() });
    cmd({ id: 'organize-replace-pages', label: 'Replace Pages…', menu: 'document', icon: Replace, enabled: doc, keywords: 'swap substitute', run: () => org.replace() });
    cmd({ id: 'organize-reverse-pages', label: 'Reverse Page Order', menu: 'document', icon: ArrowDownUp, enabled: doc, keywords: 'flip order backwards', run: () => org.reverse() });
    cmd({ id: 'organize-pages', label: 'Organize Pages', menu: 'view', icon: LayoutGrid, enabled: () => true, keywords: 'thumbnails grid reorder', run: () => app.setMode('organize') });

    // Core edit commands act on pages while the grid is shown (the desktop menu sends these ids).
    const wrap = (id: string, run: () => unknown, enabled: () => boolean = () => true) => {
      const orig = app.registry.commands.get(id);
      if (!orig) return;
      app.registerCommand({
        ...orig,
        run: (a: App) => (inOrganize() ? run() : orig.run(a)),
        enabled: (a: App) => (inOrganize() ? enabled() : orig.enabled ? orig.enabled(a) : a.store.isOpen),
      });
    };
    wrap('select-all', () => view.selectAll());
    wrap('duplicate', () => org.duplicate(view.selected()), () => view.selected().length > 0);
    wrap('delete', () => org.deletePages(view.selected()), () => view.selected().length > 0);
    wrap('zoom-in', () => view.zoom(1));
    wrap('zoom-out', () => view.zoom(-1));

    // ---------------------------------------------------------------- action tools in the Organize strip
    const run = (id: string) => async () => {
      if (!app.commandEnabled(id)) {
        app.ui.toast('Open a PDF first.', { kind: 'info' });
        return;
      }
      await app.run(id);
    };
    const tool = (id: string, label: string, icon: string, action: () => unknown, order: number, hint?: string) =>
      app.registerTool({ id, mode: 'organize', label, icon, order, hint, action: async () => void (await action()) });
    tool('organize-insert', 'Insert', FilePlus, run('insert-pages'), 10, 'Insert pages from PDFs or images after the selected page');
    tool('organize-blank', 'Blank page', FilePlusCorner, run('insert-blank'), 11);
    tool('organize-rotate-left', 'Rotate left', RotateCcw, () => doc() && org.rotate(-90), 20);
    tool('organize-rotate-right', 'Rotate right', RotateCw, () => doc() && org.rotate(90), 21);
    tool('organize-duplicate', 'Duplicate', CopyPlus, () => doc() && org.duplicate(), 22);
    tool('organize-delete', 'Delete', Trash2, run('delete-pages'), 23);
    tool('organize-extract', 'Extract', FileOutput, run('extract-pages'), 30);
    tool('organize-split', 'Split', Scissors, run('split'), 31);
    tool('organize-replace', 'Replace', Replace, run('organize-replace-pages'), 32);
    tool('organize-reverse', 'Reverse', ArrowDownUp, () => doc() && org.reverse(), 33);
    tool('organize-combine', 'Combine', Combine, run('combine'), 40);

    // ---------------------------------------------------------------- launchers in the "All tools" mode
    const launch = (id: string, label: string, icon: string, action: () => unknown, order: number) =>
      app.registerTool({ id, mode: 'tools', label, icon, order, action: async () => void (await action()) });
    launch('organize-launch', 'Organize pages', LayoutGrid, () => (doc() ? app.setMode('organize') : app.ui.toast('Open a PDF first.', { kind: 'info' })), 40);
    launch('organize-launch-combine', 'Combine files', Combine, run('combine'), 41);
    launch('organize-launch-split', 'Split PDF', Scissors, run('split'), 42);
    launch('organize-launch-extract', 'Extract pages', FileOutput, run('extract-pages'), 43);
    launch('organize-launch-insert', 'Insert pages', FilePlus, run('insert-pages'), 44);
  },
};

export default feature;
