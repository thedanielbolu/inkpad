/**
 * Compare two PDFs: text (word-level, side by side) or visual (pixel overlay).
 * The other file is loaded only for the comparison; it never joins the open document.
 */
import { FileDiff } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import type { OpenedFile, Source } from '../../core/types';
import { type Side, currentSide, releaseSide, sourceSide } from './sides';
import { CompareView } from './view';
import './style.css';

/** Load a file only for the comparison, with progress for long documents. */
async function loadSide(app: App, file: OpenedFile): Promise<Side | null> {
  const src = await app.loadSource(file);
  if (!src) return null;
  return sideOf(app, src);
}

async function sideOf(app: App, src: Source): Promise<Side | null> {
  const prog = app.ui.progress('Opening file', { cancellable: true });
  try {
    const side = await sourceSide(src, async (i, n) => {
      if (prog.cancelled) return false;
      if (i % 25 === 24) {
        prog.set((i + 1) / n, `Page ${i + 1} of ${n}`);
        await new Promise((r) => setTimeout(r, 0));
      }
    });
    if (!side) releaseSide({ name: src.name, pages: [], owned: src });
    return side;
  } catch (err) {
    releaseSide({ name: src.name, pages: [], owned: src });
    app.reportError(`Could not read ${src.name}`, err);
    return null;
  } finally {
    prog.close();
  }
}

async function startCompare(app: App, view: CompareView) {
  if (app.busy) return;
  const extensions = ['.pdf', ...app.registry.importers.flatMap((i) => i.extensions)];
  if (app.store.isOpen) {
    const [file] = await app.platform.pickFiles({ extensions, title: 'Choose a file to compare with' });
    if (!file) return;
    const other = await loadSide(app, file);
    if (other) view.open(currentSide(app), other);
    return;
  }
  // No document open: compare two files.
  let files = await app.platform.pickFiles({ multiple: true, extensions, title: 'Choose two files to compare' });
  if (!files.length) return;
  if (files.length === 1) {
    const more = await app.platform.pickFiles({ extensions, title: 'Choose the second file' });
    if (!more.length) return;
    files = [files[0], more[0]];
  } else if (files.length > 2) app.ui.toast('Comparing the first two files you chose.');
  const a = await loadSide(app, files[0]);
  if (!a) return;
  const b = await loadSide(app, files[1]);
  if (!b) {
    releaseSide(a);
    return;
  }
  view.open(a, b);
}

const feature: Feature = {
  id: 'compare',
  install(app) {
    const view = new CompareView(app);
    app.registerView({ id: 'compare', wide: true, mount: (el) => view.mount(el), show: () => view.show(), hide: () => view.hide() });
    app.registerCommand({
      id: 'compare',
      label: 'Compare files…',
      menu: 'tools',
      icon: FileDiff,
      keywords: 'compare diff differences versions changes visual text',
      enabled: (a) => !a.busy,
      run: (a) => startCompare(a, view),
    });
    app.registerTool({
      id: 'compare-files',
      mode: 'tools',
      label: 'Compare files',
      icon: FileDiff,
      order: 90,
      hint: 'See what changed between two versions of a PDF',
      action: (a) => void a.run('compare'),
    });
    // While two files are compared, the View menu's zoom commands zoom the comparison (not the hidden pages).
    const zoom: [string, number][] = [['zoom-in', 1.25], ['zoom-out', 0.8], ['zoom-actual', 0], ['zoom-fit-width', 0], ['zoom-fit-page', 0]];
    for (const [id, f] of zoom) {
      const orig = app.registry.commands.get(id);
      if (!orig) continue;
      app.registerCommand({
        ...orig,
        enabled: (a) => (view.zoomable ? true : orig.enabled ? orig.enabled(a) : a.store.isOpen),
        run: (a) => (view.zoomable ? view.zoomBy(f) : orig.run(a)),
      });
    }
  },
};

export default feature;
