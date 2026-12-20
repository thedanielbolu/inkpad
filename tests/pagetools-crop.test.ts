import { expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import { openCropDialog } from '../src/features/pagetools/crop';

vi.mock('../src/core/pdf', () => ({ renderToCanvas: async () => false }));

it('removing a crop on an uncropped page leaves the other pages alone', async () => {
  const app = new App();
  const crop = { x: 20, y: 30, w: 440, h: 560 };
  app.store.source = vi.fn();
  app.store.state.pages = [0, 1].map(index => ({
    id: String(index), src: 'source', index, w: 612, h: 792, rotate: 0, objs: [],
    data: index ? { crop } : {},
  }));
  const done = openCropDialog(app);
  const remove = [...document.querySelectorAll('button')].find(b => b.textContent === 'Remove crop')!;
  remove.click();
  await done;
  expect(app.store.pages[1].data?.crop).toEqual(crop);
  expect(app.store.dirty).toBe(false);
});
