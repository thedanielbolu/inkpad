/** DOM rendering of decoration items and crop shading (page layers and dialog previews). */
import { h } from '../../core/ui';
import type { Rect } from '../../core/types';
import { type Frame, frameCss } from './geometry';
import { type DrawItem, LH, fontCss } from './model';

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

/**
 * Fill `host` (a layer covering the unrotated page box) with `items` laid out in frame `f`.
 * `scale` is CSS px per point. Untrusted text only ever goes through text nodes.
 */
export function renderItems(host: HTMLElement, f: Frame, scale: number, items: DrawItem[], assetUrl: (id: string) => string | undefined) {
  if (!items.length) {
    host.replaceChildren();
    return;
  }
  const css = frameCss(f, scale);
  const frame = h('div', { class: 'pagetools-frame' });
  Object.assign(frame.style, { left: px(css.left), top: px(css.top), width: px(css.width), height: px(css.height), transform: css.transform });
  for (const it of items) {
    const box = {
      left: px((it.cx - it.w / 2) * scale),
      top: px((it.cy - it.h / 2) * scale),
      width: px(it.w * scale),
      height: px(it.h * scale),
      opacity: String(it.opacity),
      transform: it.angle ? `rotate(${-it.angle}deg)` : '',
    };
    if (it.kind === 'text') {
      const el = h('div', { class: 'pagetools-text' }, it.text);
      Object.assign(el.style, box, {
        font: `${it.bold ? '700 ' : ''}${px(it.size * scale)}/${LH} ${fontCss(it.family)}`,
        color: it.color,
        justifyContent: it.align === 'left' ? 'flex-start' : it.align === 'right' ? 'flex-end' : 'center',
      });
      frame.append(el);
    } else {
      const url = assetUrl(it.asset);
      if (!url) continue;
      const img = h('img', { class: 'pagetools-img', alt: '', draggable: false, src: url });
      Object.assign(img.style, box);
      frame.append(img);
    }
  }
  host.replaceChildren(frame);
}

/** Shade everything outside `crop` (display coordinates); `draft` is a crop being dragged. */
export function renderCrop(host: HTMLElement, scale: number, crop: Rect | null | undefined, draft?: Rect | null) {
  const r = draft || crop;
  if (!r) {
    host.replaceChildren();
    return;
  }
  const el = h('div', { class: `pagetools-crop${draft ? ' pagetools-crop-draft' : ''}` });
  Object.assign(el.style, { left: px(r.x * scale), top: px(r.y * scale), width: px(r.w * scale), height: px(r.h * scale) });
  host.replaceChildren(el);
}
