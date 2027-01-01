/**
 * Interactive PDF forms.
 *
 * Filling (any mode, Select / Hand tools): pdf.js AnnotationLayer in page layer 'forms' for sources
 * that have AcroForm fields (layer.ts). Values are saved with pdf.js `saveDocument()` in the
 * `prepareSource` export hook; `opts.flattenForms` flattens all fields in `finalizeDoc`.
 * Highlight fields, Clear Form, Export / Import Form Data (JSON, XFDF) live in mode 'fill'.
 *
 * Preparing (mode 'edit', command forms-prepare): field tools add 'formfield' objects (text,
 * checkbox, radio, dropdown, list box, date, signature) that become real AcroForm fields on save.
 */
import { Download, FormInput, Highlighter, ListRestart, Upload } from 'lucide-static';
import type { App } from '../../core/app';
import type { ExportHookEntry, Feature } from '../../core/registry';
import { clearForm, exportData, importData } from './data';
import { isTyping, touchText } from '../../core/ui';
import { allFields, editFieldDialog, fieldTools, formFieldType, toolId } from './fieldtype';
import { FormsController, HIGHLIGHT_TOOL } from './layer';
import { isFormField, normalizeFields } from './model';
import { flattenForm, guardAppearances } from './pdfout';
import './style.css';

/** Export hook order: `prepareSource` must run before protect-decrypt (and every other prepareSource hook). */
export const FORMS_HOOK_ORDER = -200;

function prepareForm(app: App) {
  if (!app.store.isOpen) {
    app.ui.toast('Open a PDF first.', { kind: 'info' });
    return;
  }
  app.setMode('edit');
  app.setTool(toolId('text'));
  app.ui.toast(touchText('Prepare Form: choose a field type in the toolbar, then click or drag on a page. Fields become fillable when you save.'), { kind: 'info', ms: 7000 });
}

/** The forms export hook: writes changed field values (pdf.js), flattens or guards appearances. */
export function formsExportHook(app: App, forms: FormsController): ExportHookEntry {
  return {
    id: 'forms',
    // Before protect-decrypt: pdf.js writes the values as an incremental update of the
    // ORIGINAL bytes (still encrypted, with the original /Encrypt), and protect then decrypts
    // whatever bytes it receives. Running after it would throw the decrypted bytes away, and the
    // export would rasterise every page of a protected form.
    order: FORMS_HOOK_ORDER,
    beforeExport(opts) {
      // Field values changed in the editor change widget appearances (cleared fields draw fewer
      // operators), which the export self-check would mistake for lost page content.
      if ([...forms.changed].some((id) => app.store.sources.has(id))) opts.skipVerify = true;
    },
    async prepareSource(src, bytes) {
      if (!forms.changed.has(src.id)) return;
      if (bytes !== src.bytes) {
        // An earlier hook already transformed the source: pdf.js output (built on the original
        // bytes) would silently drop that transform, so keep it and lose only the values.
        console.warn('[inkpad] forms: source was transformed before the form values could be written', src.name);
        app.ui.toast(`The form values of “${src.name}” could not be written, so the saved file keeps its previous values.`, { kind: 'error', ms: 9000 });
        return;
      }
      try {
        return await src.pdf.saveDocument();
      } catch (err) {
        console.error('[inkpad] forms: could not write form values', err);
        app.ui.toast(`The form values of “${src.name}” could not be written, so the saved file keeps its previous values.`, { kind: 'error', ms: 9000 });
        return;
      }
    },
    finalizeDoc(pdf, opts) {
      if (!opts.flattenForms) {
        guardAppearances(pdf);
        return;
      }
      const failed = flattenForm(pdf);
      if (failed) console.warn(`[inkpad] forms: ${failed} field(s) could not be flattened`);
    },
  };
}

const feature: Feature = {
  id: 'forms',
  install(app) {
    const forms = new FormsController(app);
    app.formRecovery = {
      capture: src => forms.capture(src),
      restore(src, values) {
        forms.apply(src, values);
        forms.refresh([src.id]);
      },
    };

    // ---------------------------------------------------------------- filling
    app.registerPageLayer(forms.layer);
    app.registerRenderParams(forms.renderParams);
    app.on('ready', () => {
      app.viewer.on('rendered', (id) => forms.onRendered(id));
      forms.applyHighlight();
    });
    app.on('annotations', () => forms.showCanvasHosts());
    // The strip is rebuilt on these events: keep the toggle's pressed state.
    for (const ev of ['mode', 'tool', 'registry'] as const) app.on(ev, () => forms.applyHighlight());
    app.store.on('doc', () => {
      forms.reset();
      if (app.store.isOpen) forms.scan();
    });

    // ---------------------------------------------------------------- prepared fields
    app.registerObjectType(formFieldType(app));
    const takenNames = () => new Set([...allFields(app).map((f) => f.name), ...forms.pdfNames()]);
    for (const t of fieldTools(app, takenNames)) app.registerTool(t);

    // Names stay valid and unique; one default per radio group (after any change, undo included).
    app.store.on('change', (c) => {
      if (c.structure) forms.scan();
      if (c.live || !app.store.isOpen) return;
      const fields = allFields(app);
      if (!fields.length) return;
      const { renames, changed } = normalizeFields(fields, forms.pdfNames());
      if (!changed.length) return;
      const listed = new Set(c.pages === 'all' ? app.store.pages.map((p) => p.id) : c.pages || []);
      const extra = [...new Set(changed.map((o) => app.store.find(o.id)?.page.id).filter((id): id is string => !!id && !listed.has(id)))];
      if (extra.length) queueMicrotask(() => app.store.touch({ pages: extra }));
      const r = renames[0];
      if (r && r.from) app.ui.toast(`The name “${r.from}” is already used by another field, so it was renamed “${r.to}”.`, { kind: 'info', ms: 6000 });
    });

    // Enter / F2 on one selected prepared field opens its properties (keyboard access).
    document.addEventListener('keydown', (e) => {
      if ((e.key !== 'Enter' && e.key !== 'F2') || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTyping(e.target) || document.querySelector('.ui-backdrop') || !app.viewer) return;
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && !app.viewer.el.contains(t)) return;
      const sel = app.store.selectedObjs();
      if (sel.length !== 1 || !isFormField(sel[0]) || sel[0].locked) return;
      e.preventDefault();
      void editFieldDialog(app, sel[0].id);
    });

    // ---------------------------------------------------------------- saving
    app.registerExportHook(formsExportHook(app, forms));

    // ---------------------------------------------------------------- commands
    const toggleHighlight = () => {
      forms.setHighlight(!forms.highlight);
      app.ui.toast(forms.highlight ? 'Form fields are highlighted.' : 'Field highlighting is off.', { kind: 'info', ms: 2000 });
    };
    app.registerCommand({ id: 'forms-prepare', label: 'Prepare Form', menu: 'tools', icon: FormInput, keywords: 'create fillable form fields text box checkbox radio dropdown signature acroform', run: () => prepareForm(app) });
    app.registerCommand({ id: 'forms-clear', label: 'Clear Form…', menu: 'tools', icon: ListRestart, keywords: 'reset form fields values empty', run: () => clearForm(app, forms) });
    app.registerCommand({ id: 'forms-export-data', label: 'Export Form Data…', menu: 'tools', icon: Download, keywords: 'json form values fields save', run: () => exportData(app, forms, 'json') });
    app.registerCommand({ id: 'forms-export-xfdf', label: 'Export Form Data as XFDF…', menu: 'tools', icon: Download, keywords: 'xfdf xml acrobat form values', run: () => exportData(app, forms, 'xfdf') });
    app.registerCommand({ id: 'forms-import-data', label: 'Import Form Data…', menu: 'tools', icon: Upload, keywords: 'json xfdf load fill form values', run: () => importData(app, forms) });
    app.registerCommand({ id: 'forms-highlight', label: 'Highlight Form Fields', menu: 'view', icon: Highlighter, enabled: () => true, keywords: 'fields blue fillable show', run: toggleHighlight });

    // ---------------------------------------------------------------- action tools
    const act = (id: string, mode: string, label: string, icon: string, order: number, run: () => unknown, hint?: string) =>
      app.registerTool({ id, mode, label, icon, order, hint, action: async () => void (await run()) });
    act(HIGHLIGHT_TOOL, 'fill', 'Highlight fields', Highlighter, 80, toggleHighlight, 'Show or hide the light blue highlight on fillable form fields');
    act('forms-clear-form', 'fill', 'Clear form', ListRestart, 81, () => clearForm(app, forms), 'Reset every form field to its default value');
    act('forms-export', 'fill', 'Export data', Download, 82, () => exportData(app, forms, 'json'), 'Save the form’s values as JSON');
    act('forms-import', 'fill', 'Import data', Upload, 83, () => importData(app, forms), 'Fill the form from a JSON or XFDF file');

    act('forms-launch-prepare', 'tools', 'Prepare form', FormInput, 24, () => prepareForm(app));
    act('forms-launch-clear', 'tools', 'Clear form', ListRestart, 25, () => clearForm(app, forms));
    act('forms-launch-export', 'tools', 'Export form data', Download, 26, () => exportData(app, forms, 'json'));
    act('forms-launch-import', 'tools', 'Import form data', Upload, 27, () => importData(app, forms));
  },
};

export default feature;
