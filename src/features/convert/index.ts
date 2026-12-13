/**
 * Convert: Print, Export as Images / Text / Word, Create PDF from Images (plus opening image files
 * directly), and Reduce File Size.
 */
import { FileImage, FileText, FileType, Images, Printer, Shrink } from 'lucide-static';
import type { App } from '../../core/app';
import type { Feature } from '../../core/registry';
import { compressDocument } from './compress';
import { exportImages } from './exportimg';
import { exportText, exportWord } from './exporttext';
import { IMAGE_EXTS, createFromImages, imageFileToPdf } from './images';
import { printDocument } from './print';
import './style.css';

/** Ignore re-entry while a run is in progress (double clicks, repeated shortcuts). */
function guarded(fn: (app: App) => Promise<void>) {
  let busy = false;
  return async (app: App) => {
    if (busy) return;
    busy = true;
    try {
      await fn(app);
    } finally {
      busy = false;
    }
  };
}

const feature: Feature = {
  id: 'convert',
  install(app) {
    const doc = () => app.store.isOpen && app.store.pages.length > 0;
    const actions = {
      print: guarded(printDocument),
      images: guarded(exportImages),
      text: guarded(exportText),
      word: guarded(exportWord),
      fromImages: guarded((a) => createFromImages(a)),
      compress: guarded(compressDocument),
    };

    app.registerImporter({ id: 'convert-images', extensions: IMAGE_EXTS, label: 'Images', toPdf: (file) => imageFileToPdf(file) });

    app.registerCommand({ id: 'create-from-images', label: 'Create PDF from Images…', menu: 'file', icon: Images, enabled: () => true, keywords: 'new photo picture scan jpg png convert', run: (a) => actions.fromImages(a) });
    app.registerCommand({ id: 'print', label: 'Print…', menu: 'file', shortcut: 'Mod+P', icon: Printer, enabled: doc, keywords: 'printer paper', run: (a) => actions.print(a) });
    app.registerCommand({ id: 'export-images', label: 'Export as Images…', menu: 'file', icon: FileImage, enabled: doc, keywords: 'png jpg jpeg picture convert save as', run: (a) => actions.images(a) });
    app.registerCommand({ id: 'export-text', label: 'Export as Text…', menu: 'file', icon: FileText, enabled: doc, keywords: 'txt plain convert save as', run: (a) => actions.text(a) });
    app.registerCommand({ id: 'export-word', label: 'Export to Word…', menu: 'file', icon: FileType, enabled: doc, keywords: 'docx microsoft pages convert save as', run: (a) => actions.word(a) });
    app.registerCommand({ id: 'compress', label: 'Reduce File Size…', menu: 'tools', icon: Shrink, enabled: doc, keywords: 'compress optimize shrink smaller size', run: (a) => actions.compress(a) });

    const launch = (id: string, label: string, icon: string, run: (a: App) => Promise<void>, order: number, hint: string) =>
      app.registerTool({ id, mode: 'tools', label, icon, order, hint, action: (a) => run(a) });
    launch('convert-launch-from-images', 'Create PDF', Images, actions.fromImages, 50, 'Create a PDF from images');
    launch('convert-launch-print', 'Print', Printer, actions.print, 51, 'Print the document');
    launch('convert-launch-images', 'Export images', FileImage, actions.images, 52, 'Save pages as PNG or JPEG images');
    launch('convert-launch-text', 'Export text', FileText, actions.text, 53, 'Save the text as a .txt file');
    launch('convert-launch-word', 'Export to Word', FileType, actions.word, 54, 'Save as an editable Word document');
    launch('convert-launch-compress', 'Compress', Shrink, actions.compress, 55, 'Reduce the file size');
  },
};

export default feature;
