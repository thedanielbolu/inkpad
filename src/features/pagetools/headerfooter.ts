/** Header & footer and Bates numbering dialogs, with live previews. */
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import { currentPage, decorInput, docInfo, needDoc, unit } from './context';
import { checkbox, colorInput, field, layout, lengthInput, numberInput, PagePreview, pageSelInput, readNumber, row, section, selectInput, textInput, unitLabel } from './form';
import {
  type BatesSettings,
  FAMILIES,
  type HeaderFooterSettings,
  KEY_BATES,
  KEY_HEADERFOOTER,
  SLOTS,
  SLOT_LABEL,
  type SlotId,
  batesItems,
  hasHeaderText,
  headerFooterItems,
  normBates,
  normHeaderFooter,
  pageFrame,
} from './model';
import { renderItems } from './render';
import { TOKENS, formatBates, previewApplies, selectPages } from './tokens';

function styleControls(s: { family: HeaderFooterSettings['family']; size: number; color: string; bold: boolean }) {
  const family = selectInput(FAMILIES, s.family, 'Font');
  const size = numberInput(s.size, { min: 4, max: 72, label: 'Font size' });
  const color = colorInput(s.color, 'Text color');
  const bold = checkbox('Bold', s.bold);
  return {
    els: [family, size, color, bold.input] as HTMLElement[],
    ui: h('div', { class: 'pagetools-group' }, row(field('Font', family), field('Size', size, undefined, 'pagetools-narrow')), row(bold.el, field('Color', color, undefined, 'pagetools-inline'))),
    read: () => ({ family: family.value, size: readNumber(size, s.size, 4, 72), color: color.value, bold: bold.input.checked }),
  };
}

function errorLine() {
  return h('p', { class: 'ui-error', hidden: true, role: 'alert' });
}

function showError(el: HTMLElement, msg: string) {
  el.textContent = msg;
  el.hidden = false;
}

// ---------------------------------------------------------------- header & footer

export function removeHeaderFooter(app: App) {
  if (!app.store.state.extras[KEY_HEADERFOOTER]) return;
  app.store.setExtra(KEY_HEADERFOOTER, undefined, 'Remove header & footer');
  app.ui.toast('Header & footer removed.', { kind: 'success' });
}

export async function openHeaderFooterDialog(app: App) {
  if (!needDoc(app)) return;
  const existing = app.store.state.extras[KEY_HEADERFOOTER];
  const s = normHeaderFooter(existing);
  const u = unit(app);
  const total = app.store.pages.length;

  const slotInputs = {} as Record<SlotId, HTMLInputElement>;
  let lastSlot: SlotId = 'fc';
  for (const id of SLOTS) {
    const i = textInput(s.slots[id], { label: SLOT_LABEL[id], placeholder: id[1] === 'l' ? 'Left' : id[1] === 'c' ? 'Center' : 'Right' });
    i.addEventListener('focus', () => (lastSlot = id));
    slotInputs[id] = i;
  }
  const slotGrid = (prefix: 'h' | 'f', label: string) =>
    h('div', { class: 'pagetools-slots', role: 'group', 'aria-label': label }, (['l', 'c', 'r'] as const).map((c) => slotInputs[`${prefix}${c}` as SlotId]));

  const insertToken = (token: string) => {
    const i = slotInputs[lastSlot];
    const a = i.selectionStart ?? i.value.length, b = i.selectionEnd ?? i.value.length;
    i.value = i.value.slice(0, a) + token + i.value.slice(b);
    i.focus();
    i.setSelectionRange(a + token.length, a + token.length);
    changed();
  };
  const tokens = h('div', { class: 'pagetools-chips', role: 'group', 'aria-label': 'Insert' },
    TOKENS.map((t) => h('button', { type: 'button', class: 'ui-btn pagetools-chip', title: `Insert ${t.token}`, onmousedown: (e: Event) => e.preventDefault(), onclick: () => insertToken(t.token) }, t.label)),
  );

  const preset = (label: string, slots: Partial<Record<SlotId, string>>) =>
    h('button', { type: 'button', class: 'ui-btn pagetools-chip', onclick: () => {
      for (const id of SLOTS) slotInputs[id].value = slots[id] ?? '';
      changed();
    } }, label);
  const presets = h('div', { class: 'pagetools-chips' },
    preset('Page 1 of N', { fc: 'Page {page} of {pages}' }),
    preset('Page number bottom center', { fc: '{page}' }),
    preset('Clear all', {}),
  );

  const style = styleControls(s);
  const top = lengthInput(s.margins.top, u, 'Top margin');
  const bottom = lengthInput(s.margins.bottom, u, 'Bottom margin');
  const left = lengthInput(s.margins.left, u, 'Left margin');
  const right = lengthInput(s.margins.right, u, 'Right margin');
  const start = numberInput(s.start, { min: 0, label: 'Start number' });
  const pages = pageSelInput(s.pages, () => changed());
  const error = errorLine();

  const read = (): HeaderFooterSettings =>
    normHeaderFooter({
      slots: Object.fromEntries(SLOTS.map((id) => [id, slotInputs[id].value])),
      ...style.read(),
      margins: { top: top.get(), bottom: bottom.get(), left: left.get(), right: right.get() },
      start: readNumber(start, 1, 0),
      pages: pages.get(),
    });

  const preview = new PagePreview(app, (host, page, index, sc) => {
    const v = read();
    const sel = selectPages(v.pages, total) ? v.pages : { which: 'all' as const, range: '' };
    const f = pageFrame(page);
    const items = previewApplies(v.pages, total, index) ? headerFooterItems({ ...decorInput(app, page, index, total), extras: { [KEY_HEADERFOOTER]: { ...v, pages: sel } } }, f) : [];
    renderItems(host, f, sc, items, () => undefined);
  }, currentPage(app));
  function changed() {
    error.hidden = true;
    preview.update();
  }
  for (const el of [...Object.values(slotInputs), ...style.els, top.input, bottom.input, left.input, right.input, start]) {
    el.addEventListener('input', changed);
    el.addEventListener('change', changed);
  }

  const info = docInfo(app);
  const body = layout(
    preview.el,
    section('Presets', presets),
    section('Header', slotGrid('h', 'Header')),
    section('Footer', slotGrid('f', 'Footer')),
    section('Insert', tokens, h('p', { class: 'pagetools-note' }, `Click a box above, then insert. Today is ${info.date}.`)),
    section('Text', style.ui),
    section(`Margins (${unitLabel(u)})`, h('div', { class: 'pagetools-grid4' }, field('Top', top.input), field('Bottom', bottom.input), field('Left', left.input), field('Right', right.input))),
    section('Pages', row(field('Start number', start, undefined, 'pagetools-narrow')), pages.el, h('p', { class: 'pagetools-note' }, 'The first page you choose shows the start number.')),
    error,
  );

  const label = existing ? 'Update header & footer' : 'Add header & footer';
  const d = app.ui.dialog({
    title: 'Header & footer',
    body,
    width: 880,
    className: 'pagetools-dialog',
    focus: slotInputs.fc,
    actions: [
      { label: 'Cancel', value: '' },
      ...(existing ? [{ label: 'Remove header & footer', danger: true, value: 'remove' }] : []),
      {
        label,
        primary: true,
        value: 'ok',
        run: () => {
          const v = read();
          const msg = !hasHeaderText(v) ? 'Type text in at least one header or footer box, or choose a preset.' : pages.validate(total);
          if (msg) return (showError(error, msg), false);
          app.store.setExtra(KEY_HEADERFOOTER, v, label);
        },
      },
    ],
  });
  const r = await d.result;
  preview.destroy();
  if (r === 'remove') removeHeaderFooter(app);
}

// ---------------------------------------------------------------- Bates numbering

export function removeBates(app: App) {
  if (!app.store.state.extras[KEY_BATES]) return;
  app.store.setExtra(KEY_BATES, undefined, 'Remove Bates numbering');
  app.ui.toast('Bates numbering removed.', { kind: 'success' });
}

export async function openBatesDialog(app: App) {
  if (!needDoc(app)) return;
  const existing = app.store.state.extras[KEY_BATES];
  const s = normBates(existing);
  const u = unit(app);
  const total = app.store.pages.length;

  const prefix = textInput(s.prefix, { label: 'Prefix', placeholder: 'e.g. ACME-', maxLength: 60 });
  const suffix = textInput(s.suffix, { label: 'Suffix', maxLength: 60 });
  const start = numberInput(s.start, { min: 0, label: 'Start number' });
  const digits = numberInput(s.digits, { min: 1, max: 15, label: 'Digits' });
  const slot = selectInput(SLOTS.map((id) => ({ value: id, label: SLOT_LABEL[id] })), s.slot, 'Position');
  const style = styleControls(s);
  const margin = lengthInput(s.margin, u, 'Margin');
  const pages = pageSelInput(s.pages, () => changed());
  const sample = h('p', { class: 'pagetools-sample', 'aria-live': 'polite' });
  const error = errorLine();

  const read = (): BatesSettings =>
    normBates({
      prefix: prefix.value,
      suffix: suffix.value,
      start: readNumber(start, 1, 0),
      digits: readNumber(digits, 6, 1, 15),
      slot: slot.value,
      ...style.read(),
      margin: margin.get(),
      pages: pages.get(),
    });

  const preview = new PagePreview(app, (host, page, index, sc) => {
    const v = read();
    const sel = selectPages(v.pages, total) ? v.pages : { which: 'all' as const, range: '' };
    const f = pageFrame(page);
    const items = previewApplies(v.pages, total, index) ? batesItems({ ...decorInput(app, page, index, total), extras: { [KEY_BATES]: { ...v, pages: sel } } }, f) : [];
    renderItems(host, f, sc, items, () => undefined);
  }, currentPage(app));
  function changed() {
    error.hidden = true;
    const v = read();
    const n = selectPages(v.pages, total)?.length ?? 0;
    sample.textContent = n ? `${formatBates(v.start, v)} to ${formatBates(v.start + n - 1, v)} (${n} ${n === 1 ? 'page' : 'pages'})` : 'Check the page range.';
    preview.update();
  }
  for (const el of [prefix, suffix, start, digits, slot, ...style.els, margin.input]) {
    el.addEventListener('input', changed);
    el.addEventListener('change', changed);
  }
  changed();

  const body = layout(
    preview.el,
    section('Number', row(field('Prefix', prefix), field('Suffix', suffix)), row(field('Start number', start), field('Digits', digits, undefined, 'pagetools-narrow')), sample),
    section('Position', row(field('Place in', slot), field(`Margin (${unitLabel(u)})`, margin.input, undefined, 'pagetools-narrow'))),
    section('Text', style.ui),
    section('Pages', pages.el, h('p', { class: 'pagetools-note' }, 'Pages are numbered in their order in the saved file.')),
    error,
  );

  const label = existing ? 'Update Bates numbers' : 'Add Bates numbers';
  const d = app.ui.dialog({
    title: 'Bates numbering',
    body,
    width: 860,
    className: 'pagetools-dialog',
    focus: prefix,
    actions: [
      { label: 'Cancel', value: '' },
      ...(existing ? [{ label: 'Remove Bates numbers', danger: true, value: 'remove' }] : []),
      {
        label,
        primary: true,
        value: 'ok',
        run: () => {
          const msg = pages.validate(total);
          if (msg) return (showError(error, msg), false);
          app.store.setExtra(KEY_BATES, read(), label);
        },
      },
    ],
  });
  const r = await d.result;
  preview.destroy();
  if (r === 'remove') removeBates(app);
}
