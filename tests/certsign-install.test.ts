import { describe, expect, it } from 'vitest';
import { App } from '../src/core/app';
import feature from '../src/features/certsign';
import home from '../src/features/home';
import protect from '../src/features/protect';

describe('certsign feature wiring', () => {
  const app = new App();
  for (const id of ['fill', 'protect', 'tools']) app.registerMode({ id, label: id, order: 10 });
  feature.install(app);
  const reg = app.registry;

  it('registers the menu commands, launcher and mode tools, and the signatures panel', () => {
    expect(reg.commands.has('sign-certificate')).toBe(true);
    expect(reg.commands.has('validate-signatures')).toBe(true);
    const ids = (mode: string) => reg.tools.filter((t) => t.mode === mode).map((t) => t.id);
    expect(ids('tools').every((id) => id.startsWith('certsign-'))).toBe(true);
    expect(ids('tools')).toEqual(expect.arrayContaining(['certsign-sign', 'certsign-validate']));
    expect(ids('fill')).toContain('certsign-fill-sign');
    expect(ids('protect')).toEqual(expect.arrayContaining(['certsign-protect-sign', 'certsign-protect-validate']));
    for (const t of reg.tools.filter((t) => t.id.startsWith('certsign-'))) expect(t.shortcut).toBeUndefined();
    const panel = (reg as any).panels.find((p: any) => p.id === 'signatures');
    expect(panel?.side).toBe('right');
  });

  it('signs last, and only when a signing save is in progress', async () => {
    const integrated = new App();
    feature.install(integrated);
    protect.install(integrated);
    home.install(integrated);
    const hooks = integrated.registry.sortedHooks().filter((h) => h.postProcess);
    expect(hooks.map(h => h.id)).toContain('protect-encrypt');
    const mine = hooks.find((h) => h.id === 'certsign-sign')!;
    expect(mine.order).toBe(1000);
    expect(hooks[hooks.length - 1]).toBe(mine);
    const bytes = new TextEncoder().encode('%PDF-1.7\n%%EOF\n');
    expect(await mine.postProcess!(bytes, { purpose: 'save' }, app)).toBe(bytes);
  });

  it('does nothing without a document', async () => {
    await app.run('sign-certificate');
    await app.run('validate-signatures');
    expect(app.activeTool).not.toBe('certsign-place');
  });
});
