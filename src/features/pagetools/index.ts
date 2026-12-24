/**
 * Page tools: watermark, header & footer, Bates numbering, crop and flatten.
 *
 * Settings live in the undoable document state: `extras['pagetools.watermark' | 'pagetools.headerfooter' |
 * 'pagetools.bates']` and `page.data.crop` ({x,y,w,h} in display coordinates). Decorations are
 * previewed in page layers and drawn into the PDF by the `decoratePage` export hook from the same
 * layout (see model.ts), laid out upright on the page as viewed (crop and rotation aware).
 */
import { Crop, Droplets, Hash, Layers2, PanelTop } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import { installExport, installLayers, needDoc } from './context';
import { CROP_TOOL, anyCrop, cropTool, openCropDialog, removeCrop } from './crop';
import { saveFlattenedCopy } from './flatten';
import { openBatesDialog, openHeaderFooterDialog, removeBates, removeHeaderFooter } from './headerfooter';
import { KEY_BATES, KEY_HEADERFOOTER, KEY_WATERMARK } from './model';
import { openWatermarkDialog, removeWatermark } from './watermark';
import './style.css';

const has = (key: string) => (a: App) => a.store.isOpen && !!a.store.state.extras[key];

const feature: Feature = {
  id: 'pagetools',
  install(app) {
    installLayers(app);
    installExport(app);
    app.registerTool(cropTool(app));

    // ---------------------------------------------------------------- commands (Document menu)
    app.registerCommand({ id: 'watermark', label: 'Watermark…', menu: 'document', icon: Droplets, keywords: 'watermark stamp confidential draft background text image', run: () => openWatermarkDialog(app) });
    app.registerCommand({ id: 'header-footer', label: 'Header & Footer…', menu: 'document', icon: PanelTop, keywords: 'header footer page numbers date title author', run: () => openHeaderFooterDialog(app) });
    app.registerCommand({ id: 'bates', label: 'Bates Numbering…', menu: 'document', icon: Hash, keywords: 'bates legal numbering stamp prefix', run: () => openBatesDialog(app) });
    app.registerCommand({ id: 'crop-pages', label: 'Crop Pages…', menu: 'document', icon: Crop, keywords: 'crop trim margins white space cropbox', run: () => openCropDialog(app) });
    app.registerCommand({ id: 'flatten', label: 'Save Flattened Copy…', menu: 'document', icon: Layers2, keywords: 'flatten annotations comments form fields burn', run: () => saveFlattenedCopy(app) });

    app.registerCommand({ id: 'pagetools-remove-watermark', label: 'Remove Watermark', menu: 'document', enabled: has(KEY_WATERMARK), run: () => removeWatermark(app) });
    app.registerCommand({ id: 'pagetools-remove-header-footer', label: 'Remove Header & Footer', menu: 'document', enabled: has(KEY_HEADERFOOTER), run: () => removeHeaderFooter(app) });
    app.registerCommand({ id: 'pagetools-remove-bates', label: 'Remove Bates Numbering', menu: 'document', enabled: has(KEY_BATES), run: () => removeBates(app) });
    app.registerCommand({ id: 'pagetools-remove-crop', label: 'Remove Crop', menu: 'document', enabled: (a) => a.store.isOpen && anyCrop(a), run: () => removeCrop(app) });

    // ---------------------------------------------------------------- action tools
    const run = (id: string) => (a: App) => {
      if (needDoc(a)) void a.run(id);
    };
    const launch = (id: string, mode: string, label: string, icon: string, order: number, cmd: string, hint?: string) =>
      app.registerTool({ id, mode, label, icon, order, hint, action: run(cmd) });

    // "All tools" launcher (grouped by the "pagetools" id prefix).
    app.registerTool({
      id: 'pagetools-launch-crop',
      mode: 'tools',
      label: 'Crop pages',
      icon: Crop,
      order: 50,
      action: (a) => {
        if (!needDoc(a)) return;
        a.setMode('edit');
        a.setTool(CROP_TOOL);
      },
    });
    launch('pagetools-launch-watermark', 'tools', 'Add watermark', Droplets, 51, 'watermark');
    launch('pagetools-launch-header-footer', 'tools', 'Header & footer', PanelTop, 52, 'header-footer');
    launch('pagetools-launch-bates', 'tools', 'Bates numbering', Hash, 53, 'bates');
    launch('pagetools-launch-flatten', 'tools', 'Save flattened copy', Layers2, 54, 'flatten');

    // Edit mode strip (after the editing tools).
    launch('pagetools-edit-watermark', 'edit', 'Watermark', Droplets, 71, 'watermark', 'Add a text or image watermark to pages');
    launch('pagetools-edit-header-footer', 'edit', 'Header & footer', PanelTop, 72, 'header-footer', 'Add page numbers, dates and titles at the top or bottom of pages');
    launch('pagetools-edit-bates', 'edit', 'Bates', Hash, 73, 'bates', 'Number pages with a Bates prefix and suffix');

    // Right-click on a cropped page.
    app.registerPageMenu((page, _x, _y, a) =>
      page.data?.crop || a.store.page(page.id)?.data?.crop
        ? [{ label: 'Remove crop from this page', icon: Crop, run: () => removeCrop(a, [a.store.page(page.id)!].filter(Boolean)) }]
        : [],
    );
  },
};

export default feature;
