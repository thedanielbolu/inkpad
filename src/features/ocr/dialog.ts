/**
 * "Recognize text" options: which pages, which languages, and whether to skip pages that already
 * have text. Remembers the last choices.
 */
import type { App } from '../../core/app';
import { parsePageRanges } from '../../core/util';
import { MB_PER_LANGUAGE } from './engine';
import { LANGUAGES, languageLabel } from './geom';

export interface OcrOptions {
  pageIds: string[];
  langs: string[];
  skipText: boolean;
}

const K_LANGS = 'ocr.langs';
const K_SKIP = 'ocr.skipText';
export const K_DOWNLOADED = 'ocr.downloaded';

/** Languages whose data has been downloaded on this device (as far as InkPad knows). */
export function downloadedLangs(app: App): string[] {
  const v = app.settings.get<string[]>(K_DOWNLOADED, []);
  return Array.isArray(v) ? v : [];
}

export function rememberDownloaded(app: App, langs: string[]) {
  const set = new Set([...downloadedLangs(app), ...langs]);
  app.settings.set(K_DOWNLOADED, [...set]);
}

/** Ask for the options. `pageId` preselects that page ("Current page"). Null when cancelled. */
export async function ocrDialog(app: App, o: { pageId?: string } = {}): Promise<OcrOptions | null> {
  const { h } = app.ui;
  const store = app.store;
  const total = store.pages.length;
  const currentId = o.pageId || app.viewer.currentPageId || store.pages[0]?.id;
  const currentNo = Math.max(0, store.pageIndex(currentId!)) + 1;
  const selected = (app.shell?.selectedPageIds?.() || []).filter((id) => store.page(id));

  // ---- pages
  const name = `ocr-pages-${Math.random().toString(36).slice(2)}`;
  const radio = (value: string, label: string, checked: boolean) => {
    const input = h('input', { type: 'radio', name, value, checked });
    return { input, el: h('label', { class: 'ocr-choice' }, input, h('span', null, label)) };
  };
  const initial = o.pageId ? 'current' : selected.length > 1 ? 'selected' : 'all';
  const rAll = radio('all', total === 1 ? 'The page' : `All ${total} pages`, initial === 'all');
  const rCur = radio('current', `Current page (${currentNo})`, initial === 'current');
  const rSel = selected.length > 1 ? radio('selected', `Selected pages (${selected.length})`, initial === 'selected') : null;
  const rRange = radio('range', 'Pages', false);
  const rangeInput = h('input', { class: 'ui-input ocr-range', type: 'text', placeholder: `e.g. 1-3, 8 (of ${total})`, 'aria-label': 'Page range', autocomplete: 'off' });
  rangeInput.addEventListener('focus', () => (rRange.input.checked = true));
  const pagesBox = h(
    'div',
    { class: 'ocr-choices', role: 'radiogroup', 'aria-label': 'Pages' },
    rAll.el,
    total > 1 ? rCur.el : null,
    rSel?.el,
    total > 1 ? h('div', { class: 'ocr-range-row' }, rRange.el, rangeInput) : null,
  );

  // ---- languages
  const saved = app.settings.get<string[]>(K_LANGS, ['eng']);
  const chosen = new Set((Array.isArray(saved) ? saved : ['eng']).filter((c) => LANGUAGES.some((l) => l.code === c)));
  if (!chosen.size) chosen.add('eng');
  const boxes = new Map<string, HTMLInputElement>();
  const langGrid = h(
    'div',
    { class: 'ocr-langs', role: 'group', 'aria-label': 'Languages' },
    LANGUAGES.map((l) => {
      const c = h('input', { type: 'checkbox', checked: chosen.has(l.code), value: l.code });
      boxes.set(l.code, c);
      return h('label', { class: 'ocr-lang' }, c, h('span', null, l.label));
    }),
  );
  const note = h('p', { class: 'ui-help ocr-note' });
  const updateNote = () => {
    const have = new Set(downloadedLangs(app));
    const missing = [...boxes].filter(([code, c]) => c.checked && !have.has(code)).map(([code]) => code);
    note.textContent = missing.length
      ? `The first run downloads about ${missing.length * MB_PER_LANGUAGE} MB of language data (${missing.map(languageLabel).join(', ')}). It is kept on this device for next time. Pages never leave your device.`
      : 'Recognition runs on this device. Pages never leave it.';
  };
  langGrid.addEventListener('change', updateNote);
  updateNote();

  // ---- options
  const skip = h('input', { type: 'checkbox', checked: app.settings.get<boolean>(K_SKIP, true) });
  const err = h('p', { class: 'ui-error', hidden: true, role: 'alert' });

  const body = h(
    'div',
    { class: 'ui-form ocr-dialog' },
    h('div', { class: 'ui-field' }, h('span', null, 'Pages'), pagesBox),
    h('div', { class: 'ui-field' }, h('span', null, 'Languages'), langGrid, note),
    h('label', { class: 'ui-check' }, skip, h('span', null, 'Skip pages that already have text')),
    err,
  );

  let result: OcrOptions | null = null;
  const fail = (msg: string, focus?: HTMLElement) => {
    err.textContent = msg;
    err.hidden = false;
    focus?.focus();
    return false;
  };
  const d = app.ui.dialog({
    title: 'Recognize text',
    body,
    width: 480,
    className: 'ocr-dialog-box',
    actions: [
      { label: 'Cancel', value: '' },
      {
        label: 'Recognize text',
        primary: true,
        run: () => {
          const mode = rRange.input.checked ? 'range' : rSel?.input.checked ? 'selected' : rCur.input.checked ? 'current' : 'all';
          let pageIds: string[];
          if (mode === 'all') pageIds = store.pages.map((p) => p.id);
          else if (mode === 'current') pageIds = currentId ? [currentId] : [];
          else if (mode === 'selected') pageIds = store.pages.filter((p) => selected.includes(p.id)).map((p) => p.id);
          else {
            const idx = rangeInput.value.trim() ? parsePageRanges(rangeInput.value, total) : null;
            if (!idx || !idx.length) return fail(`Enter pages between 1 and ${total}, for example 1-3, 8.`, rangeInput);
            pageIds = idx.map((i) => store.pages[i].id);
          }
          if (!pageIds.length) return fail('Choose at least one page.');
          const langs = LANGUAGES.map((l) => l.code).filter((c) => boxes.get(c)!.checked);
          if (!langs.length) return fail('Choose at least one language.', boxes.get('eng'));
          if (langs.length > 4) return fail('Choose up to 4 languages. Each extra language makes recognition slower.');
          app.settings.set(K_LANGS, langs);
          app.settings.set(K_SKIP, skip.checked);
          result = { pageIds, langs, skipText: skip.checked };
        },
      },
    ],
  });
  return (await d.result) ? result : null;
}
