/**
 * Edit PDF content: text boxes (t), images (i), white-out (w), editing the PDF's own text (Shift+E)
 * and links (Shift+L). See ARCHITECTURE.md for the extension points used here.
 */
import { ImagePlus, TextCursorInput, Type } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import { isTyping } from '../../core/ui';
import { abortEditing, editingId, startEditing, trackPointer } from './editor';
import { imageTool, imageType, pasteImage, pickImages, syncImage } from './image';
import { linkExportHook, linkTool, linkType } from './link';
import { resetMeasureCaches } from './measure';
import { isTextObj, syncTextSize } from './text';
import { textboxTool, textboxType, TEXTBOX_TOOL } from './textbox';
import { EDIT_TEXT_TOOL, editTextTool, linesLayer, refreshLineLayers, texteditType } from './textedit';
import { whiteoutTool, whiteoutType } from './whiteout';
import './style.css';

/** Keep derived geometry right after any change (properties panel, undo, resize...). */
function normalize(app: App, pages: string[] | 'all' | undefined) {
  const st = app.store;
  const list = pages === 'all' ? st.pages : (pages || []).map((id) => st.page(id)).filter((p) => !!p);
  for (const p of list) {
    for (const o of p!.objs) {
      if (isTextObj(o)) syncTextSize(o);
      else if (o.type === 'image') syncImage(o);
    }
  }
}

const feature: Feature = {
  id: 'edit',
  install(app) {
    app.registerObjectType(textboxType);
    app.registerObjectType(texteditType);
    app.registerObjectType(imageType);
    app.registerObjectType(whiteoutType);
    app.registerObjectType(linkType);

    app.registerTool(editTextTool());
    app.registerTool(textboxTool());
    app.registerTool(imageTool());
    app.registerTool(whiteoutTool());
    app.registerTool(linkTool());

    // "All tools" launchers.
    const inEdit = (tool: string) => (a: App) => {
      if (!a.store.isOpen) {
        a.ui.toast('Open a PDF first.', { kind: 'info' });
        return;
      }
      a.setMode('edit');
      a.setTool(tool);
    };
    app.registerTool({ id: 'edit-launch-text', mode: 'tools', label: 'Edit text', icon: TextCursorInput, order: 30, action: inEdit(EDIT_TEXT_TOOL) });
    app.registerTool({ id: 'edit-launch-textbox', mode: 'tools', label: 'Add text', icon: Type, order: 31, action: inEdit(TEXTBOX_TOOL) });
    app.registerTool({ id: 'edit-launch-image', mode: 'tools', label: 'Add image', icon: ImagePlus, order: 32, action: (a) => pickImages(a) });
    app.registerCommand({ id: 'edit-add-image', label: 'Add image…', menu: 'tools', icon: ImagePlus, keywords: 'picture photo logo insert', run: (a) => pickImages(a) });
    app.registerCommand({ id: 'edit-edit-text', label: 'Edit text', menu: 'tools', icon: TextCursorInput, keywords: 'change modify typo', run: (a) => inEdit(EDIT_TEXT_TOOL)(a) });

    app.registerPageLayer(linesLayer);
    app.registerPasteHandler(pasteImage);
    app.registerExportHook(linkExportHook);
    app.registerExportHook({ id: 'edit-commit', order: 0, beforeExport: (_o, a) => a.viewer?.commitEdits() });

    // Registered before the viewer's listener, so it renders normalised objects.
    app.store.on('change', (c) => {
      normalize(app, c.pages);
      if (!c.live && app.activeTool === EDIT_TEXT_TOOL && app.viewer) refreshLineLayers(app);
    });
    app.store.on('doc', () => abortEditing(app));
    trackPointer();
    app.on('tool', () => app.viewer?.commitEdits());

    // Enter / F2 on a selected text object starts editing it.
    document.addEventListener('keydown', (e) => {
      if ((e.key !== 'Enter' && e.key !== 'F2') || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTyping(e.target) || document.querySelector('.ui-backdrop') || editingId() || !app.viewer) return;
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && !app.viewer.el.contains(t)) return;
      const sel = app.store.selectedObjs();
      if (sel.length !== 1 || !isTextObj(sel[0]) || sel[0].locked) return;
      e.preventDefault();
      startEditing(app, sel[0].id, { caret: 'end' });
    });

    // System fonts can finish loading after the first measurement.
    document.fonts?.addEventListener?.('loadingdone', () => {
      resetMeasureCaches();
      if (app.store.isOpen) normalize(app, 'all');
    });
  },
};

export default feature;
