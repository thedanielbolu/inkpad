/**
 * "Create signature / initials" dialog (Draw, Type, Image) and the "Saved signatures" manager.
 * Every method produces a trimmed, transparent, high-resolution PNG.
 */
import '@fontsource/caveat/400.css';
import '@fontsource/caveat/700.css';
import '@fontsource/dancing-script/400.css';
import '@fontsource/dancing-script/700.css';
import '@fontsource/homemade-apple/400.css';
import { Eraser, ImageUp, PenLine, Plus, Trash2, Type, Undo2 } from 'lucide-static';
import type { App } from '../../core/app';
import { dialog, h, svgEl, toast } from '../../core/ui';
import { sniffImage } from '../../core/util';
import { initialsOf } from './format';
import { MAX_PER_KIND, type SavedSig, type SigKind, type SigLibrary } from './library';
import { SignaturePad } from './pad';
import { cleanImageCanvas, cropCanvasToPng, imageToCanvas, loadImage, textToSignaturePng, type PngResult } from './raster';
import { INKS } from './shared';

export interface ScriptFont {
  id: string;
  label: string;
  family: string;
  weight: number;
  /** Relative preview size (some script fonts run much larger than others). */
  scale: number;
}

export const SCRIPT_FONTS: ScriptFont[] = [
  { id: 'homemade-apple', label: 'Homemade Apple', family: '"Homemade Apple"', weight: 400, scale: 0.6 },
  { id: 'dancing-script', label: 'Dancing Script', family: '"Dancing Script"', weight: 700, scale: 1 },
  { id: 'caveat', label: 'Caveat', family: 'Caveat', weight: 400, scale: 1.18 },
  { id: 'caveat-bold', label: 'Caveat Bold', family: 'Caveat', weight: 700, scale: 1.18 },
];

type Method = 'draw' | 'type' | 'image';

export interface CreatedSig {
  png: PngResult;
  method: Method;
  save: boolean;
}

interface Prefs {
  tab: Method;
  ink: string;
  width: number;
  font: string;
  save: boolean;
  strength: number;
}

const PREFS_KEY = 'fillsign.prefs';
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

function loadPrefs(app: App): Prefs {
  const p = app.settings.get<Partial<Prefs>>(PREFS_KEY, {}) || {};
  return {
    tab: p.tab === 'type' || p.tab === 'image' ? p.tab : 'draw',
    ink: INKS.some((i) => i.value === p.ink) ? p.ink! : INKS[0].value,
    width: Number.isFinite(p.width) ? Math.min(8, Math.max(1, Number(p.width))) : 2.6,
    font: SCRIPT_FONTS.some((f) => f.id === p.font) ? p.font! : SCRIPT_FONTS[0].id,
    save: p.save !== false,
    strength: Number.isFinite(p.strength) ? Math.min(100, Math.max(0, Number(p.strength))) : 35,
  };
}

/** Background removal strength (0 gentle .. 100 strong) → lightness threshold for removeWhiteBackground. */
export const strengthToThreshold = (s: number) => Math.round(250 - Math.min(100, Math.max(0, s)) * 1.5);

/** Wait (briefly) for a web font so canvas text uses it rather than a fallback. */
async function ensureFont(f: ScriptFont, text: string) {
  const fonts = (document as any).fonts as FontFaceSet | undefined;
  if (!fonts?.load) return;
  try {
    await Promise.race([fonts.load(`${f.weight} 64px ${f.family}`, text || 'Signature'), new Promise((r) => setTimeout(r, 2500))]);
  } catch {
    /* fall back to whatever is available */
  }
}

/** Ask the user to draw, type or upload a signature (or initials). Resolves null when cancelled. */
export async function createSignatureDialog(app: App, lib: SigLibrary, kind: SigKind): Promise<CreatedSig | null> {
  const prefs = loadPrefs(app);
  const noun = kind === 'initials' ? 'initials' : 'signature';
  const savePrefs = () => app.settings.set(PREFS_KEY, { ...prefs });
  let tab: Method = prefs.tab;

  // ---------------------------------------------------------------- shared ink picker
  const inkPickers: HTMLElement[] = [];
  const inkPicker = (onPick: () => void) => {
    const group = h('div', { class: 'fillsign-inks', role: 'radiogroup', 'aria-label': 'Ink colour' });
    const paint = () => {
      group.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
        const on = b.dataset.ink === prefs.ink;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
    };
    for (const ink of INKS) {
      group.append(h('button', {
        class: 'swatch', type: 'button', role: 'radio', style: `--c:${ink.value}`, title: ink.label, 'aria-label': ink.label, dataset: { ink: ink.value },
        onclick: () => {
          prefs.ink = ink.value;
          inkPickers.forEach((g) => (g as any).paint());
          onPick();
        },
      }));
    }
    group.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const i = INKS.findIndex((x) => x.value === prefs.ink);
      const next = INKS[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + INKS.length) % INKS.length];
      prefs.ink = next.value;
      inkPickers.forEach((g) => (g as any).paint());
      (group.querySelector(`[data-ink="${next.value}"]`) as HTMLElement | null)?.focus();
      onPick();
    });
    (group as any).paint = paint;
    inkPickers.push(group);
    paint();
    return group;
  };

  // ---------------------------------------------------------------- Draw
  const pad = new SignaturePad({
    color: prefs.ink,
    width: prefs.width,
    placeholder: kind === 'initials' ? 'Draw your initials here' : 'Sign here',
    label: kind === 'initials' ? 'Initials drawing area' : 'Signature drawing area',
  });
  if (kind === 'initials') pad.el.classList.add('fillsign-pad-initials');
  const undoBtn = h('button', { class: 'ui-btn', type: 'button', onclick: () => pad.undo() }, svgEl(Undo2), 'Undo stroke');
  const clearBtn = h('button', { class: 'ui-btn', type: 'button', onclick: () => pad.clear() }, svgEl(Eraser), 'Clear');
  const syncPadButtons = () => {
    undoBtn.disabled = pad.isEmpty;
    clearBtn.disabled = pad.isEmpty;
  };
  pad.onChange = () => {
    syncPadButtons();
    err.hidden = true;
  };
  syncPadButtons();
  const widthOut = h('output', null, prefs.width.toFixed(1));
  const widthInput = h('input', { type: 'range', min: 1, max: 8, step: 0.2, value: prefs.width, 'aria-label': 'Pen width' });
  widthInput.addEventListener('input', () => {
    prefs.width = Number(widthInput.value);
    pad.width = prefs.width;
    widthOut.textContent = prefs.width.toFixed(1);
  });
  const drawPanel = h('div', { class: 'fillsign-panel', role: 'tabpanel' },
    pad.el,
    h('div', { class: 'fillsign-row' },
      inkPicker(() => pad.setColor(prefs.ink)),
      h('label', { class: 'fillsign-width' }, h('span', null, 'Pen'), widthInput, widthOut),
      h('div', { class: 'fillsign-spacer' }),
      undoBtn,
      clearBtn,
    ),
  );

  // ---------------------------------------------------------------- Type
  const author = String(app.settings.get('author', '') || '').trim();
  const nameInput = h('input', {
    class: 'ui-input fillsign-name',
    type: 'text',
    maxlength: kind === 'initials' ? 8 : 80,
    autocomplete: kind === 'initials' ? 'off' : 'name',
    spellcheck: false,
    placeholder: kind === 'initials' ? 'Your initials' : 'Your full name',
    value: kind === 'initials' ? initialsOf(author) : author,
  });
  const fontGroup = h('div', { class: 'fillsign-fonts', role: 'radiogroup', 'aria-label': 'Handwriting style' });
  const fontPreviews: { f: ScriptFont; text: HTMLElement; btn: HTMLButtonElement }[] = [];
  const paintFonts = () => {
    for (const p of fontPreviews) {
      const on = p.f.id === prefs.font;
      p.btn.classList.toggle('on', on);
      p.btn.setAttribute('aria-checked', on ? 'true' : 'false');
      p.btn.tabIndex = on ? 0 : -1;
      p.text.textContent = nameInput.value.trim() || (kind === 'initials' ? 'AB' : 'Your Name');
      p.text.style.color = prefs.ink;
    }
  };
  for (const f of SCRIPT_FONTS) {
    const text = h('span', { class: 'fillsign-font-sample', style: `font-family:${f.family};font-weight:${f.weight};font-size:${Math.round(34 * f.scale)}px` });
    const btn = h('button', { class: 'fillsign-font', type: 'button', role: 'radio', 'aria-label': f.label, title: f.label, onclick: () => { prefs.font = f.id; paintFonts(); err.hidden = true; } }, text);
    fontPreviews.push({ f, text, btn });
    fontGroup.append(btn);
  }
  fontGroup.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = SCRIPT_FONTS.findIndex((f) => f.id === prefs.font);
    const next = SCRIPT_FONTS[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + SCRIPT_FONTS.length) % SCRIPT_FONTS.length];
    prefs.font = next.id;
    paintFonts();
    fontPreviews.find((p) => p.f.id === next.id)?.btn.focus();
  });
  nameInput.addEventListener('input', () => {
    paintFonts();
    err.hidden = true;
  });
  const typePanel = h('div', { class: 'fillsign-panel', role: 'tabpanel' },
    h('label', { class: 'ui-field' }, h('span', null, kind === 'initials' ? 'Initials' : 'Name'), nameInput),
    fontGroup,
    h('div', { class: 'fillsign-row' }, inkPicker(paintFonts)),
  );
  paintFonts();
  // Start loading the script fonts so previews switch to them quickly.
  for (const f of SCRIPT_FONTS) void ensureFont(f, nameInput.value);

  // ---------------------------------------------------------------- Image
  let srcCanvas: HTMLCanvasElement | null = null;
  let cleaned: ReturnType<typeof cleanImageCanvas> | null = null;
  const preview = h('canvas', { class: 'fillsign-img-canvas', role: 'img', 'aria-label': 'Preview of the cleaned signature' });
  const previewMsg = h('p', { class: 'fillsign-img-msg' }, `Choose a photo or scan of your ${noun}. White paper is removed automatically.`);
  const removeBg = h('input', { type: 'checkbox', checked: true });
  const strength = h('input', { type: 'range', min: 0, max: 100, step: 1, value: prefs.strength, 'aria-label': 'Background removal strength' });
  const imageControls = h('div', { class: 'fillsign-row fillsign-img-controls', hidden: true },
    h('label', { class: 'ui-check' }, removeBg, h('span', null, 'Remove background')),
    h('label', { class: 'fillsign-width fillsign-strength' }, h('span', null, 'Gentle'), strength, h('span', null, 'Strong')),
  );
  const chooseBtn = h('button', { class: 'ui-btn', type: 'button', onclick: () => void pickImage() }, svgEl(ImageUp), 'Choose image…');
  const dropZone = h('div', { class: 'fillsign-drop' },
    h('div', { class: 'fillsign-img-box' }, preview, previewMsg),
    h('div', { class: 'fillsign-row' }, chooseBtn, h('span', { class: 'fillsign-muted' }, 'or drop a PNG or JPEG here')),
  );
  const imagePanel = h('div', { class: 'fillsign-panel', role: 'tabpanel' }, dropZone, imageControls);

  let processQueued = false;
  const process = () => {
    if (processQueued) return;
    processQueued = true;
    requestAnimationFrame(() => {
      processQueued = false;
      if (!srcCanvas) return;
      if (cleaned) cleaned.canvas.width = cleaned.canvas.height = 0;
      cleaned = cleanImageCanvas(srcCanvas, { removeBackground: removeBg.checked, threshold: strengthToThreshold(Number(strength.value)) });
      strength.disabled = !removeBg.checked;
      paintPreview();
    });
  };
  const paintPreview = () => {
    const x = preview.getContext('2d');
    const box = preview.parentElement!.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round((box.width || 520) - 16)), H = Math.max(1, Math.round((box.height || 160) - 16));
    preview.width = W * dpr;
    preview.height = H * dpr;
    preview.style.width = `${W}px`;
    preview.style.height = `${H}px`;
    if (!x) return;
    x.clearRect(0, 0, preview.width, preview.height);
    const b = cleaned?.bounds;
    preview.hidden = !b;
    if (!cleaned || !b) {
      previewMsg.hidden = false;
      previewMsg.textContent = srcCanvas ? 'Nothing is left after removing the background. Move the slider towards Gentle.' : `Choose a photo or scan of your ${noun}.`;
      return;
    }
    previewMsg.hidden = true;
    const k = Math.min((W * dpr) / b.w, (H * dpr) / b.h, 4 * dpr);
    const dw = b.w * k, dh = b.h * k;
    x.imageSmoothingQuality = 'high';
    x.drawImage(cleaned.canvas, b.x, b.y, b.w, b.h, (preview.width - dw) / 2, (preview.height - dh) / 2, dw, dh);
  };
  removeBg.addEventListener('change', process);
  strength.addEventListener('input', () => {
    prefs.strength = Number(strength.value);
    process();
  });

  const useImageBytes = async (bytes: Uint8Array, name: string) => {
    err.hidden = true;
    if (bytes.length > MAX_IMAGE_BYTES) return showError(`“${name}” is too large. Choose an image under 40 MB.`);
    const mime = sniffImage(bytes);
    if (!mime) return showError(`“${name}” isn’t a PNG or JPEG image.`);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    try {
      const img = await loadImage(url);
      if (srcCanvas) srcCanvas.width = srcCanvas.height = 0;
      srcCanvas = imageToCanvas(img, 1800);
      imageControls.hidden = false;
      chooseBtn.lastChild!.textContent = 'Choose another…';
      process();
    } catch (e) {
      showError(e instanceof Error ? e.message : 'This image could not be read.');
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  const pickImage = async () => {
    const files = await app.platform.pickFiles({ extensions: IMAGE_EXTS, title: `Choose ${noun} image` });
    if (files[0]) await useImageBytes(files[0].bytes, files[0].name);
  };
  dropZone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    dropZone.classList.add('over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
  dropZone.addEventListener('drop', async (e) => {
    const f = e.dataTransfer?.files?.[0];
    dropZone.classList.remove('over');
    if (!f) return;
    e.preventDefault();
    (e as any).inkpadHandled = true; // the shell must not open it as a document
    await useImageBytes(new Uint8Array(await f.arrayBuffer()), f.name);
  });

  // ---------------------------------------------------------------- tabs
  const panels: Record<Method, HTMLElement> = { draw: drawPanel, type: typePanel, image: imagePanel };
  const tabDefs: { id: Method; label: string; icon: string }[] = [
    { id: 'draw', label: 'Draw', icon: PenLine },
    { id: 'type', label: 'Type', icon: Type },
    { id: 'image', label: 'Image', icon: ImageUp },
  ];
  const baseId = `fillsign-dlg-${Math.random().toString(36).slice(2, 8)}`;
  const tabs = h('div', { class: 'fillsign-tabs', role: 'tablist', 'aria-label': `How to create your ${noun}` });
  const tabBtns = tabDefs.map((t) => {
    const b = h('button', { class: 'fillsign-tab', type: 'button', role: 'tab', id: `${baseId}-${t.id}`, 'aria-controls': `${baseId}-${t.id}-panel`, onclick: () => select(t.id, true) }, svgEl(t.icon), t.label);
    panels[t.id].id = `${baseId}-${t.id}-panel`;
    panels[t.id].setAttribute('aria-labelledby', b.id);
    tabs.append(b);
    return b;
  });
  tabs.addEventListener('keydown', (e) => {
    const i = tabDefs.findIndex((t) => t.id === tab);
    let j = -1;
    if (e.key === 'ArrowRight') j = (i + 1) % tabDefs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabDefs.length) % tabDefs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabDefs.length - 1;
    if (j < 0) return;
    e.preventDefault();
    select(tabDefs[j].id, true);
    tabBtns[j].focus();
  });
  function select(id: Method, focusPanel = false) {
    tab = id;
    prefs.tab = id;
    err.hidden = true;
    tabDefs.forEach((t, i) => {
      const on = t.id === id;
      tabBtns[i].classList.toggle('on', on);
      tabBtns[i].setAttribute('aria-selected', on ? 'true' : 'false');
      tabBtns[i].tabIndex = on ? 0 : -1;
      panels[t.id].hidden = !on;
    });
    if (id === 'draw') requestAnimationFrame(() => pad.resize());
    if (id === 'image') requestAnimationFrame(paintPreview);
    if (focusPanel && id === 'type') requestAnimationFrame(() => nameInput.focus());
  }

  // ---------------------------------------------------------------- footer
  const saveBox = h('input', { type: 'checkbox', checked: prefs.save });
  const full = lib.isFull(kind);
  const saveRow = h('div', { class: 'fillsign-save' },
    h('label', { class: 'ui-check' }, saveBox, h('span', null, kind === 'initials' ? 'Save to my initials' : 'Save to my signatures')),
    full ? h('small', { class: 'fillsign-muted' }, `You have ${MAX_PER_KIND} saved. Saving this one replaces the oldest.`) : null,
  );
  saveBox.addEventListener('change', () => (prefs.save = saveBox.checked));
  const err = h('p', { class: 'ui-error', role: 'alert', hidden: true });
  const showError = (msg: string) => {
    err.textContent = msg;
    err.hidden = false;
    return false as const;
  };

  const body = h('div', { class: 'fillsign-dlg' }, tabs, drawPanel, typePanel, imagePanel, saveRow, err);
  let result: CreatedSig | null = null;
  const d = dialog({
    title: kind === 'initials' ? 'Create initials' : 'Create signature',
    body,
    width: 640,
    className: 'fillsign-dialog',
    actions: [
      { label: 'Cancel', value: '' },
      {
        label: kind === 'initials' ? 'Use initials' : 'Use signature',
        primary: true,
        run: async () => {
          let png: PngResult | null = null;
          try {
            if (tab === 'draw') {
              if (pad.isEmpty) return showError(kind === 'initials' ? 'Draw your initials in the box first.' : 'Draw your signature in the box first.');
              png = pad.toPng();
            } else if (tab === 'type') {
              const text = nameInput.value.trim();
              if (!text) {
                nameInput.focus();
                return showError(kind === 'initials' ? 'Type your initials first.' : 'Type your name first.');
              }
              const f = SCRIPT_FONTS.find((x) => x.id === prefs.font) || SCRIPT_FONTS[0];
              await ensureFont(f, text);
              png = textToSignaturePng(text, f.family, f.weight, prefs.ink);
            } else {
              if (!srcCanvas || !cleaned) return showError(`Choose an image of your ${noun} first.`);
              if (!cleaned.bounds) return showError('Nothing is left after removing the background. Move the slider towards Gentle.');
              png = cropCanvasToPng(cleaned.canvas, cleaned.bounds, 2);
            }
          } catch (e) {
            console.error('[fillsign] could not create signature', e);
            return showError(`Your ${noun} could not be created. ${e instanceof Error ? e.message : ''}`.trim());
          }
          if (!png) return showError(`Your ${noun} is empty.`);
          result = { png, method: tab, save: saveBox.checked };
        },
      },
    ],
  });
  select(tab);
  requestAnimationFrame(() => {
    pad.resize();
    if (tab === 'type') nameInput.focus();
  });
  const onResize = () => {
    pad.resize();
    if (tab === 'image') paintPreview();
  };
  window.addEventListener('resize', onResize);
  const r = await d.result;
  window.removeEventListener('resize', onResize);
  pad.destroy();
  const leftover = [srcCanvas as HTMLCanvasElement | null, (cleaned as ReturnType<typeof cleanImageCanvas> | null)?.canvas];
  for (const c of leftover) if (c) c.width = c.height = 0;
  savePrefs();
  return r ? result : null;
}

// ------------------------------------------------------------------ manager

const METHOD_LABEL: Record<SavedSig['method'], string> = { draw: 'Drawn', type: 'Typed', image: 'From image' };

/**
 * "Saved signatures" dialog: review and delete saved signatures and initials, or add new ones.
 * Resolves with the kind the user wants to add (the caller opens the create dialog), or null.
 */
export async function manageSignaturesDialog(app: App, lib: SigLibrary): Promise<SigKind | null> {
  let addKind: SigKind | null = null;
  const body = h('div', { class: 'fillsign-manage' });
  let d: ReturnType<typeof dialog> | null = null;
  const render = () => {
    body.replaceChildren();
    for (const kind of ['signature', 'initials'] as SigKind[]) {
      const items = lib.list(kind);
      const title = kind === 'initials' ? 'Initials' : 'Signatures';
      const grid = h('div', { class: 'fillsign-manage-grid', role: 'list' });
      items.forEach((it, i) => {
        grid.append(h('div', { class: 'fillsign-manage-card', role: 'listitem' },
          h('div', { class: 'fillsign-paper' }, h('img', { src: it.url, alt: `${title.slice(0, -1)} ${i + 1}`, draggable: false })),
          h('div', { class: 'fillsign-manage-meta' },
            h('span', { class: 'fillsign-muted' }, `${METHOD_LABEL[it.method]} · ${new Date(it.created || Date.now()).toLocaleDateString()}`),
            h('button', {
              class: 'ui-btn ui-btn-danger fillsign-icon-btn', type: 'button', title: 'Delete', 'aria-label': `Delete ${title.toLowerCase().slice(0, -1)} ${i + 1}`,
              onclick: () => {
                const removed = lib.remove(it.id);
                render();
                if (removed) toast(`${kind === 'initials' ? 'Initials' : 'Signature'} deleted`, { action: { label: 'Undo', run: () => { lib.restore(removed.item, removed.index); render(); } } });
              },
            }, svgEl(Trash2)),
          ),
        ));
      });
      if (!items.length) grid.append(h('p', { class: 'fillsign-muted fillsign-manage-empty' }, kind === 'initials' ? 'No saved initials yet.' : 'No saved signatures yet.'));
      body.append(
        h('div', { class: 'fillsign-manage-head' },
          h('h3', null, title, h('span', { class: 'fillsign-muted' }, ` ${items.length} of ${MAX_PER_KIND}`)),
          h('button', { class: 'ui-btn', type: 'button', onclick: () => { addKind = kind; d?.close('add'); } }, svgEl(Plus), kind === 'initials' ? 'Add initials' : 'Add signature'),
        ),
        grid,
      );
    }
    body.append(h('p', { class: 'fillsign-muted fillsign-manage-note' }, 'Saved signatures stay on this device and are never uploaded.'));
  };
  render();
  d = dialog({ title: 'Saved signatures', body, width: 620, className: 'fillsign-dialog', actions: [{ label: 'Done', primary: true }] });
  const r = await d.result;
  return r === 'add' ? addKind : null;
}
