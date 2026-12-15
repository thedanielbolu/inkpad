/** Watermark dialog: text or image, appearance, position and pages, with a live preview. */
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import { bytesToDataUrl, sniffImage } from '../../core/util';
import { assetSize, assetUrl, currentPage, needDoc, unit } from './context';
import { checkbox, colorInput, field, layout, lengthInput, numberInput, PagePreview, pageSelInput, rangeInput, readNumber, row, section, segmented, selectInput, textInput, unitLabel } from './form';
import { GRID, GRID_LABEL, type GridPos } from './geometry';
import { FAMILIES, KEY_WATERMARK, type WatermarkSettings, layoutWatermark, normWatermark, pageFrame } from './model';
import { renderItems } from './render';
import { previewApplies } from './tokens';

/** Pick a PNG/JPEG and store it as an asset. */
async function pickImage(app: App): Promise<{ id: string; name: string } | null> {
  const files = await app.platform.pickFiles({ extensions: ['.png', '.jpg', '.jpeg'], title: 'Choose image' });
  const f = files[0];
  if (!f) return null;
  const mime = sniffImage(f.bytes);
  if (mime !== 'image/png' && mime !== 'image/jpeg') {
    app.ui.toast(`“${f.name}” is not a PNG or JPEG image.`, { kind: 'error' });
    return null;
  }
  const url = bytesToDataUrl(f.bytes, mime);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    app.ui.toast(`“${f.name}” could not be read.`, { kind: 'error' });
    return null;
  }
  const a = app.store.addAsset({ mime, url, w: img.naturalWidth, h: img.naturalHeight });
  return { id: a.id, name: f.name };
}

export async function removeWatermark(app: App) {
  if (!app.store.state.extras[KEY_WATERMARK]) return;
  app.store.setExtra(KEY_WATERMARK, undefined, 'Remove watermark');
  app.ui.toast('Watermark removed.', { kind: 'success' });
}

export async function openWatermarkDialog(app: App) {
  if (!needDoc(app)) return;
  const existing = app.store.state.extras[KEY_WATERMARK];
  const s: WatermarkSettings = normWatermark(existing);
  const u = unit(app);
  const total = app.store.pages.length;

  // ---------------------------------------------------------------- controls
  const kind = segmented([{ value: 'text', label: 'Text' }, { value: 'image', label: 'Image' }], s.kind, 'Watermark type', () => changed());
  const text = textInput(s.text, { placeholder: 'e.g. CONFIDENTIAL', label: 'Text' });
  const family = selectInput(FAMILIES, s.family, 'Font');
  const size = numberInput(s.size, { min: 4, max: 400, label: 'Font size' });
  const bold = checkbox('Bold', s.bold);
  const color = colorInput(s.color, 'Text color');

  let asset = s.asset;
  const imgName = h('span', { class: 'ui-file-name' }, asset ? 'Image chosen' : 'No image chosen');
  const chooseBtn = h('button', { type: 'button', class: 'ui-btn' }, asset ? 'Replace image…' : 'Choose image…');
  chooseBtn.addEventListener('click', async () => {
    const r = await pickImage(app);
    if (!r) return;
    asset = r.id;
    imgName.textContent = r.name;
    chooseBtn.textContent = 'Replace image…';
    changed();
  });
  const scale = rangeInput(s.scale, 5, 100, 1, (v) => `${v}%`, 'Image width');

  const opacity = rangeInput(Math.round(s.opacity * 100), 5, 100, 1, (v) => `${v}%`, 'Opacity');
  let diagonal = s.diagonal;
  const rotation = rangeInput(s.rotation, -90, 90, 1, (v) => (diagonal ? 'Diagonal' : `${v}°`), 'Rotation');
  const presetBtn = (label: string, run: () => void) => h('button', { type: 'button', class: 'ui-btn pagetools-chip', onclick: () => { run(); rotation.sync(); changed(); } }, label);
  const presets = h('div', { class: 'pagetools-chips' },
    presetBtn('0°', () => { diagonal = false; rotation.input.value = '0'; }),
    presetBtn('45°', () => { diagonal = false; rotation.input.value = '45'; }),
    presetBtn('−45°', () => { diagonal = false; rotation.input.value = '-45'; }),
    presetBtn('Diagonal', () => { diagonal = true; }),
  );
  rotation.input.addEventListener('input', () => {
    diagonal = false;
    rotation.sync();
  });

  let pos: GridPos = s.pos;
  const gridBtns = GRID.map((g) =>
    h('button', { type: 'button', class: 'pagetools-grid-btn', 'aria-label': GRID_LABEL[g], title: GRID_LABEL[g], 'aria-pressed': String(g === pos), onclick: () => setPos(g) }),
  );
  const grid = h('div', { class: 'pagetools-grid', role: 'group', 'aria-label': 'Position' }, gridBtns);
  grid.addEventListener('keydown', (e) => {
    const i = GRID.indexOf(pos);
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key];
    if (d === undefined) return;
    const n = i + d;
    if (n < 0 || n > 8 || (Math.abs(d) === 1 && Math.floor(n / 3) !== Math.floor(i / 3))) return;
    e.preventDefault();
    setPos(GRID[n]);
    gridBtns[n].focus();
  });
  function setPos(g: GridPos) {
    pos = g;
    gridBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(GRID[i] === g)));
    changed();
  }
  const dx = lengthInput(s.dx, u, 'Horizontal offset', -Infinity);
  const dy = lengthInput(s.dy, u, 'Vertical offset', -Infinity);
  const pages = pageSelInput(s.pages, () => changed());

  // ---------------------------------------------------------------- groups
  const textGroup = h('div', { class: 'pagetools-group' },
    field('Text', text),
    row(field('Font', family), field('Size', size, undefined, 'pagetools-narrow')),
    row(bold.el, field('Color', color, undefined, 'pagetools-inline')),
  );
  const imageGroup = h('div', { class: 'pagetools-group' },
    h('div', { class: 'ui-file' }, chooseBtn, imgName),
    field('Width (% of page)', scale.el),
  );

  const read = (): WatermarkSettings =>
    normWatermark({
      kind: kind.get(),
      text: text.value,
      family: family.value,
      size: readNumber(size, s.size, 4, 400),
      bold: bold.input.checked,
      color: color.value,
      asset,
      scale: Number(scale.input.value),
      opacity: Number(opacity.input.value) / 100,
      rotation: Number(rotation.input.value),
      diagonal,
      pos,
      dx: dx.get(0),
      dy: dy.get(0),
      pages: pages.get(),
    });

  const preview = new PagePreview(app, (host, page, index, sc) => {
    const v = read();
    const f = pageFrame(page);
    const items = previewApplies(v.pages, total, index) ? layoutWatermark(v, f, assetSize(app)) : [];
    renderItems(host, f, sc, items, assetUrl(app));
  }, currentPage(app));

  function changed() {
    error.hidden = true;
    const isText = kind.get() === 'text';
    textGroup.hidden = !isText;
    imageGroup.hidden = isText;
    preview.update();
  }
  for (const el of [text, family, size, bold.input, color, scale.input, opacity.input, rotation.input, dx.input, dy.input]) {
    el.addEventListener('input', changed);
    el.addEventListener('change', changed);
  }

  const error = h('p', { class: 'ui-error', hidden: true, role: 'alert' });
  const body = layout(
    preview.el,
    section('Watermark', kind.el, textGroup, imageGroup),
    section('Appearance', field('Opacity', opacity.el), field('Rotation', rotation.el), presets),
    section('Position', h('div', { class: 'pagetools-posrow' }, grid, h('div', { class: 'pagetools-group' }, field(`Horizontal offset (${unitLabel(u)})`, dx.input), field(`Vertical offset (${unitLabel(u)})`, dy.input)))),
    section('Pages', pages.el),
    error,
  );
  changed();

  const d = app.ui.dialog({
    title: existing ? 'Update watermark' : 'Add watermark',
    body,
    width: 860,
    className: 'pagetools-dialog',
    focus: kind.get() === 'text' ? text : chooseBtn,
    actions: [
      { label: 'Cancel', value: '' },
      ...(existing ? [{ label: 'Remove watermark', danger: true, value: 'remove' }] : []),
      {
        label: existing ? 'Update watermark' : 'Add watermark',
        primary: true,
        value: 'ok',
        run: () => {
          const v = read();
          const msg = v.kind === 'text' && !v.text.trim() ? 'Enter the watermark text.' : v.kind === 'image' && !v.asset ? 'Choose an image for the watermark.' : pages.validate(total);
          if (msg) {
            error.textContent = msg;
            error.hidden = false;
            return false;
          }
          app.store.setExtra(KEY_WATERMARK, v, existing ? 'Update watermark' : 'Add watermark');
        },
      },
    ],
  });
  const r = await d.result;
  preview.destroy();
  if (r === 'remove') await removeWatermark(app);
}
