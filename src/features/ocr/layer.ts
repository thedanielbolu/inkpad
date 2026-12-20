/**
 * Page layer 'ocr': while a text-selecting tool is active, recognised words become transparent,
 * selectable spans stretched over their boxes, so text on scanned pages can be selected and
 * copied like real text. Built lazily (only for visible pages, only while selecting text).
 */
import type { App } from '../../core/app';
import { h } from '../../core/ui';
import type { PageLayer } from '../../core/registry';
import type { PageView } from '../../ui/viewer';
import { normRot, ocrOf, redactionRects, textFrame, visibleWords } from './geom';

const FONT = 'sans-serif';
/** Font size as a fraction of the word height (the line box keeps the full height). */
const FONT_RATIO = 0.86;

let measureCtx: CanvasRenderingContext2D | null | undefined;
function measure(text: string, px: number): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return text.length * px * 0.5;
  measureCtx.font = `${px}px ${FONT}`;
  return measureCtx.measureText(text).width;
}

interface Mounted {
  el: HTMLElement;
  pv: PageView;
  sig: string;
}

export function installLayer(app: App) {
  const mounted = new Map<string, Mounted>();
  const active = () => !!app.tool()?.textSelect;

  const signature = (pageId: string, scale: number) => {
    const page = app.store.page(pageId);
    const data = ocrOf(page);
    if (!page || !data || !active()) return 'off';
    const reds = redactionRects(page);
    return `${data.at}:${data.words.length}:${data.rot ?? 0}:${scale}:${reds.length}:${reds.reduce((s, r) => s + r.x + r.y * 3 + r.w * 7 + r.h * 11, 0).toFixed(1)}`;
  };

  const build = (m: Mounted) => {
    const { el, pv } = m;
    const page = app.store.page(pv.id);
    const s = pv.scale;
    m.sig = signature(pv.id, s);
    el.replaceChildren();
    const data = ocrOf(page);
    if (!page || !data || !data.words.length || !active()) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const rot = normRot(data.rot ?? 0);
    const frag = document.createDocumentFragment();
    const words = visibleWords(page);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const f = textFrame(w, rot);
      const hpx = f.height * s;
      const px = Math.max(1, hpx * FONT_RATIO);
      const span = document.createElement('span');
      span.className = 'ocr-word';
      const next = words[i + 1];
      span.textContent = w.e || !next ? w.t : `${w.t} `;
      const natural = measure(w.t, px);
      const sx = natural > 0 ? (f.len * s) / natural : 1;
      span.style.cssText = `left:${f.tlx * s}px;top:${f.tly * s}px;font-size:${px}px;line-height:${hpx}px;height:${hpx}px;transform:${f.angle ? `rotate(${f.angle}rad) ` : ''}scaleX(${sx})`;
      frag.append(span);
      if (w.e) frag.append(document.createElement('br'));
    }
    // Like pdf.js: while selecting, a backdrop under the words keeps drags over gaps from
    // jumping to the start of the layer.
    frag.append(h('div', { class: 'ocr-end' }));
    el.append(frag);
  };

  const layer: PageLayer = {
    id: 'ocr',
    z: 21,
    interactive: false,
    selectableText: true,
    render(el, pv) {
      if (!el.classList.contains('ocr-layer')) {
        el.classList.add('ocr-layer');
        el.addEventListener('pointerdown', () => {
          el.classList.add('ocr-selecting');
          document.addEventListener('pointerup', () => el.classList.remove('ocr-selecting'), { once: true });
        });
      }
      let m = mounted.get(pv.id);
      if (!m || m.el !== el) mounted.set(pv.id, (m = { el, pv, sig: '' }));
      m.pv = pv;
      if (m.sig !== signature(pv.id, pv.scale) || m.sig === 'off') build(m);
    },
    destroy(el, pv) {
      const m = mounted.get(pv.id);
      if (m?.el === el) mounted.delete(pv.id);
      el.replaceChildren();
    },
  };
  app.registerPageLayer(layer);

  const refresh = (ids?: string[]) => {
    for (const [id, m] of mounted) {
      if (ids && !ids.includes(id)) continue;
      if (!m.el.isConnected) {
        mounted.delete(id);
        continue;
      }
      if (m.sig !== signature(id, m.pv.scale)) build(m);
    }
  };

  app.on('tool', () => refresh());
  app.store.on('change', (c) => {
    if (c.live) return;
    refresh(c.pages === 'all' || !c.pages ? undefined : c.pages);
  });
  app.store.on('doc', () => mounted.clear());
}
