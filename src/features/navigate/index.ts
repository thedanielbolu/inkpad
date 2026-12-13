/**
 * Navigation, search and document info: page thumbnails, bookmarks (view + edit), find bar,
 * search results panel + hit layer, go to page, document properties and attachments.
 */
import { Bookmark, BookmarkPlus, GalleryVerticalEnd, Hash, Info, Paperclip, Search, TextSearch } from 'lucide-static';
import type { Feature } from '../../core/registry';
import { Bookmarks } from './bookmarks';
import { goToPage, mountAttachments, showProperties } from './docinfo';
import { FindBar, mountSearchPanel } from './findui';
import { SearchController } from './search';
import { PageLabels } from './shared';
import { mountThumbnails } from './thumbs';
import './style.css';

const feature: Feature = {
  id: 'navigate',
  install(app) {
    const search = new SearchController(app);
    const labels = new PageLabels(app);
    const bookmarks = new Bookmarks(app);
    let searchPanel: { focus(): void } | null = null;
    let thumbs: { onShow(): void } | null = null;
    let atts: { onShow(): void } | null = null;
    let findBar: FindBar | null = null;

    const showSearchPanel = () => {
      app.shell.showLeft('search');
      searchPanel?.focus();
    };
    const bar = () => (findBar ??= new FindBar(app, search, showSearchPanel));
    const selectedText = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return '';
      const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
      return node?.closest('.viewer') ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    };

    // ---------------------------------------------------------------- panels

    app.registerPanel({
      id: 'thumbnails',
      side: 'left',
      title: 'Pages',
      icon: GalleryVerticalEnd,
      order: 0,
      mount: (el) => {
        thumbs = mountThumbnails(el, app, labels);
      },
      onShow: () => thumbs?.onShow(),
    });
    app.registerPanel({
      id: 'bookmarks',
      side: 'left',
      title: 'Bookmarks',
      icon: Bookmark,
      order: 10,
      mount: (el) => bookmarks.mount(el),
    });
    app.registerPanel({
      id: 'search',
      side: 'left',
      title: 'Search',
      icon: Search,
      order: 20,
      mount: (el) => {
        searchPanel = mountSearchPanel(el, app, search);
      },
    });
    app.registerPanel({
      id: 'attachments',
      side: 'left',
      title: 'Attachments',
      icon: Paperclip,
      order: 30,
      mount: (el) => {
        atts = mountAttachments(el, app);
      },
      onShow: () => atts?.onShow(),
    });

    // ---------------------------------------------------------------- search hits layer

    app.registerPageLayer({
      id: 'search',
      z: 15,
      render: (el, pv) => search.layerRender(el, pv),
      destroy: (_el, pv) => search.layerDestroy(pv),
    });

    // ---------------------------------------------------------------- commands

    app.registerCommand({
      id: 'find',
      label: 'Find…',
      menu: 'edit',
      shortcut: 'Mod+F',
      icon: Search,
      keywords: 'search text look up',
      run: () => bar().show(selectedText()),
    });
    app.registerCommand({
      id: 'go-to-page',
      label: 'Go to Page…',
      menu: 'view',
      shortcut: 'Mod+G',
      icon: Hash,
      keywords: 'jump page number label',
      run: () => goToPage(app, labels),
    });
    app.registerCommand({
      id: 'properties',
      label: 'Document Properties…',
      menu: 'file',
      shortcut: 'Mod+I',
      icon: Info,
      keywords: 'metadata title author info',
      run: () => showProperties(app),
    });
    app.registerCommand({
      id: 'navigate-add-bookmark',
      label: 'Add Bookmark',
      menu: 'document',
      icon: BookmarkPlus,
      keywords: 'outline',
      run: () => bookmarks.addBookmark(),
    });
    app.registerCommand({
      id: 'navigate-search-panel',
      label: 'Search Panel',
      menu: 'edit',
      icon: TextSearch,
      keywords: 'find all results',
      run: () => showSearchPanel(),
    });

    // ---------------------------------------------------------------- All tools launcher

    app.registerTool({ id: 'navigate-find', mode: 'tools', label: 'Find', icon: Search, order: 80, action: (a) => void a.run('find') });
    app.registerTool({ id: 'navigate-goto', mode: 'tools', label: 'Go to Page', icon: Hash, order: 81, action: (a) => void a.run('go-to-page') });
    app.registerTool({ id: 'navigate-bookmark', mode: 'tools', label: 'Bookmark', icon: BookmarkPlus, order: 82, action: (a) => void a.run('navigate-add-bookmark') });
    app.registerTool({ id: 'navigate-props', mode: 'tools', label: 'Properties', icon: Info, order: 83, action: (a) => void a.run('properties') });
  },
};

export default feature;
