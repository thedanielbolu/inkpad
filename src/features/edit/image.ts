/** Images (i): pick or paste PNG / JPEG / WebP / GIF, placed as 'image' objects with 90° rotation. */
import { ImagePlus } from 'lucide-static';
import { degrees } from 'pdf-lib';
import type { App } from '../../core/app';
import type { ObjectType, PropSpec, Tool } from '../../core/registry';
import type { Asset, Obj } from '../../core/types';
import { h } from '../../core/ui';
import { bytesToDataUrl, sniffImage, uid } from '../../core/util';

export const IMAGE_TOOL = 'image';
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

export type Rot = 0 | 90 | 180 | 270;
export const normRot = (r: unknown): Rot => {
  const n = (((Math.round(Number(r) / 90) * 90) % 360) + 360) % 360;
  return (n === 90 || n === 180 || n === 270 ? n : 0) as Rot;
};

/**
 * Keep the box consistent with the rotation: when `rotation` changed by a quarter turn (e.g. from
 * the properties panel) swap width and height around the centre. Returns true when changed.
 */
export function syncImage(o: Obj): boolean {
  const r = normRot(o.rotation), applied = normRot(o.rotApplied);
  if (r === applied && o.rotation === r) return false;
  if ((r - applied) % 180 !== 0) {
    const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
    [o.w, o.h] = [o.h, o.w];
    o.x = cx - o.w / 2;
    o.y = cy - o.h / 2;
  }
  o.rotation = r;
  o.rotApplied = r;
  return true;
}

/**
 * Where pdf-lib's image origin (the image's own bottom-left corner) lands in display coordinates
 * for an image rotated clockwise by `r` inside the box, and the unrotated image size.
 */
export function imagePlacement(o: { x: number; y: number; w: number; h: number }, r: Rot) {
  const iw = r % 180 ? o.h : o.w, ih = r % 180 ? o.w : o.h;
  const origin = r === 90 ? [o.x, o.y] : r === 180 ? [o.x + o.w, o.y] : r === 270 ? [o.x + o.w, o.y + o.h] : [o.x, o.y + o.h];
  return { iw, ih, ox: origin[0], oy: origin[1] };
}

const PROPS: PropSpec[] = [
  { key: 'rotation', label: 'Rotation', kind: 'select', options: [0, 90, 180, 270].map((v) => ({ value: v, label: `${v}°` })) },
];

export const imageType: ObjectType = {
  type: 'image',
  label: 'Image',
  props: PROPS,
  resizable: 'aspect',
  render(o, el, ctx) {
    const a = ctx.app.store.asset(o.asset);
    if (!a) {
      el.classList.add('edit-image-missing');
      return;
    }
    const s = ctx.scale;
    const r = normRot(o.rotation);
    const iw = r % 180 ? o.h : o.w, ih = r % 180 ? o.w : o.h;
    const img = h('img', { class: 'edit-image', src: a.url, alt: '', draggable: false });
    Object.assign(img.style, {
      left: `${((o.w - iw) / 2) * s}px`,
      top: `${((o.h - ih) / 2) * s}px`,
      width: `${iw * s}px`,
      height: `${ih * s}px`,
      transform: r ? `rotate(${r}deg)` : '',
    });
    el.append(img);
  },
  async export(o, ctx) {
    const img = await ctx.image(o.asset);
    const r = normRot(o.rotation);
    const p = imagePlacement(o as any, r);
    const b = ctx.toPdf(p.ox, p.oy);
    ctx.pdfPage.drawImage(img, { x: b.x, y: b.y, width: p.iw, height: p.ih, opacity: o.opacity ?? 1, rotate: degrees(ctx.rotate.angle - r) });
  },
  contextItems: (o, app) => [
    { label: 'Rotate right', run: () => app.store.updateObj(o.id, { rotation: (normRot(o.rotation) + 90) % 360 }, 'Rotate image') },
    { label: 'Rotate left', run: () => app.store.updateObj(o.id, { rotation: (normRot(o.rotation) + 270) % 360 }, 'Rotate image') },
  ],
  describe: () => 'Image',
};

/** Decode image bytes into an asset (PNG, JPEG, GIF, WebP). Null when not an image. */
export async function imageAsset(app: App, bytes: Uint8Array): Promise<Asset | null> {
  const mime = sniffImage(bytes);
  if (!mime) return null;
  const url = bytesToDataUrl(bytes, mime);
  const img = new Image();
  img.src = url;
  await img.decode();
  if (!img.naturalWidth || !img.naturalHeight) return null;
  return app.store.addAsset({ mime, url, w: img.naturalWidth, h: img.naturalHeight });
}

/** Place an asset centred on the current page at about half the page width. */
export function placeImage(app: App, asset: Asset, offset = 0) {
  const st = app.store;
  const page = (app.viewer.currentPageId && st.page(app.viewer.currentPageId)) || st.pages[0];
  if (!page) return null;
  let w = page.w * 0.5;
  let hh = (w * asset.h) / asset.w;
  if (hh > page.h * 0.8) {
    hh = page.h * 0.8;
    w = (hh * asset.w) / asset.h;
  }
  const o = st.addObj(
    page.id,
    { id: uid('im'), type: 'image', asset: asset.id, x: (page.w - w) / 2 + offset, y: (page.h - hh) / 2 + offset, w, h: hh, rotation: 0, rotApplied: 0, created: Date.now() },
    { select: true, label: 'Add image' },
  );
  app.viewer.revealRect(page.id, { x: o.x, y: o.y, w: o.w, h: o.h });
  return o;
}

export async function addImagesFromBytes(app: App, list: { name?: string; bytes: Uint8Array }[]) {
  let n = 0;
  for (const f of list) {
    const a = await imageAsset(app, f.bytes).catch(() => null);
    if (!a) {
      app.ui.toast(`${f.name ? `“${f.name}”` : 'That file'} is not a PNG, JPEG, WebP or GIF image.`, { kind: 'warn' });
      continue;
    }
    placeImage(app, a, n * 12);
    n++;
  }
}

export async function pickImages(app: App) {
  if (!app.store.isOpen) {
    app.ui.toast('Open a PDF first, then add an image to it.', { kind: 'info' });
    return;
  }
  const files = await app.platform.pickFiles({ multiple: true, extensions: IMAGE_EXTENSIONS, title: 'Add image' });
  if (files.length) await addImagesFromBytes(app, files);
}

export function imageTool(): Tool {
  return {
    id: IMAGE_TOOL,
    mode: 'edit',
    label: 'Add image',
    icon: ImagePlus,
    shortcut: 'i',
    order: 20,
    hint: 'Choose a PNG, JPEG, WebP or GIF image. You can also paste an image.',
    action: (app) => pickImages(app),
  };
}

/** Clipboard images → image objects on the current page. */
export function pasteImage(e: ClipboardEvent, app: App): boolean {
  const items = Array.from(e.clipboardData?.items || []);
  const it = items.find((i) => i.kind === 'file' && /^image\/(png|jpeg|gif|webp)$/.test(i.type));
  const file = it?.getAsFile();
  if (!file) return false;
  file
    .arrayBuffer()
    .then((buf) => addImagesFromBytes(app, [{ name: file.name, bytes: new Uint8Array(buf) }]))
    .catch((err) => app.reportError('Could not paste the image', err));
  return true;
}
