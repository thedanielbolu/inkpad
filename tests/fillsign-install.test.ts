import { describe, expect, it } from 'vitest';
import { App } from '../src/core/app';
import feature from '../src/features/fillsign';
import type { Obj } from '../src/core/types';

describe('fillsign feature wiring', () => {
  const app = new App();
  app.registerMode({ id: 'fill', label: 'Fill & Sign', order: 20 });
  feature.install(app);
  const reg = app.registry;

  it('registers tools with the agreed shortcuts', () => {
    const byShortcut = Object.fromEntries(reg.tools.filter((t) => t.shortcut).map((t) => [t.shortcut, t.id]));
    expect(byShortcut).toMatchObject({ s: 'fillsign-signature', 'Shift+I': 'fillsign-initials', f: 'fillsign-text', x: 'fillsign-check', d: 'fillsign-date' });
    expect(reg.tools.filter((t) => t.mode === 'fill').length).toBeGreaterThanOrEqual(8);
    for (const t of ['signature', 'filltext', 'mark']) expect(reg.objectTypes.has(t)).toBe(true);
    expect(reg.pageLayers.map((l) => l.id)).toEqual(expect.arrayContaining(['fillsign-ghost', 'fillsign-edit']));
  });

  it('renders fill text without chrome using the export box model', () => {
    const type = reg.objectTypes.get('filltext')!;
    const o = { id: 'o1', type: 'filltext', x: 10, y: 20, w: 1, h: 1, text: 'Jane <b>Doe</b>', size: 12, family: 'times', color: '#1d4ed8', lineHeight: 1.2, padding: 2, autoSize: true } as Obj;
    const el = document.createElement('div');
    type.render(o, el, { app, page: {} as any, pv: {} as any, scale: 2, selected: false });
    const t = el.querySelector<HTMLElement>('.fillsign-text')!;
    expect(t.textContent).toBe('Jane <b>Doe</b>');
    expect(t.querySelector('b')).toBeNull();
    expect(t.style.fontSize).toBe('24px');
    expect(t.style.padding).toBe('4px');
    expect(t.style.lineHeight).toBe('1.2');
    expect(o.h).toBeCloseTo(12 * 1.2 + 4);
    expect(o.w).toBeGreaterThan(40);
  });

  it('renders marks and signatures', () => {
    const mark = reg.objectTypes.get('mark')!;
    const el = document.createElement('div');
    mark.render({ id: 'm', type: 'mark', kind: 'check', x: 0, y: 0, w: 14, h: 14, color: '#000000', lineWidth: 2 } as Obj, el, { app, page: {} as any, pv: {} as any, scale: 1.5, selected: false });
    expect(el.querySelector('svg polyline')).not.toBeNull();
    const a = app.store.addAsset({ mime: 'image/png', url: 'data:image/png;base64,iVBORw0KGgo=', w: 300, h: 100 });
    const sig = reg.objectTypes.get('signature')!;
    const el2 = document.createElement('div');
    sig.render({ id: 's', type: 'signature', asset: a.id, kind: 'signature', x: 0, y: 0, w: 150, h: 50, rot: 90 } as Obj, el2, { app, page: {} as any, pv: {} as any, scale: 1, selected: false });
    const wrap = el2.querySelector<HTMLElement>('.fillsign-center')!;
    expect(wrap.style.transform).toContain('rotate(90deg)');
    expect(el2.querySelector('img')!.getAttribute('src')).toBe(a.url);
  });
});
