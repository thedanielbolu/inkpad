/** Save a flattened copy: comments and/or form fields burned into the page content. */
import type { App } from '../../core/app';
import { needDoc } from './context';

export interface FlattenChoice {
  comments: boolean;
  forms: boolean;
}

/** Export options for a flattened copy. */
export const flattenOptions = (c: FlattenChoice) => ({ purpose: 'export' as const, flattenAnnotations: c.comments, flattenForms: c.forms });

export async function saveFlattenedCopy(app: App) {
  if (!needDoc(app)) return;
  const v = await app.ui.formDialog({
    title: 'Save flattened copy',
    intro: 'Flattening turns the chosen items into ordinary page content so they can no longer be edited. Your open document does not change.',
    ok: 'Save copy',
    fields: [
      { key: 'comments', label: 'Flatten comments and markup', kind: 'checkbox', value: true, help: 'Notes, highlights, drawings, stamps, signatures and added text.' },
      { key: 'forms', label: 'Flatten form fields', kind: 'checkbox', value: true, help: 'Fields keep their current values but can no longer be filled in.' },
    ],
    validate: (x) => (!x.comments && !x.forms ? 'Choose at least one thing to flatten.' : undefined),
  });
  if (!v) return;
  app.viewer?.commitEdits();
  const res = await app.exportPdf(flattenOptions({ comments: !!v.comments, forms: !!v.forms }), 'Flattening');
  if (!res) return;
  await app.saveCopy(res.bytes, app.outputName(' (flattened)'), 'Save flattened copy');
}
