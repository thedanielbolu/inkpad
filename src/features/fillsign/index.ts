/**
 * Fill & Sign (mode 'fill'): signatures and initials (drawn, typed or from an image, saved on this
 * device), fill text, dates and marks (check, cross, circle, line, dot). Everything is flattened into
 * the page content on save.
 */
import type { Feature } from '../../core/registry';
import { installFillText } from './filltext';
import { SigLibrary } from './library';
import { installMarks } from './marks';
import { FEATURE_ID, Ghost } from './shared';
import { SignatureTools, closeSigMenu } from './signature';
import './style.css';

const feature: Feature = {
  id: FEATURE_ID,
  install(app) {
    const ghost = new Ghost();
    // Placement previews live in a page layer so they are scaled and rotated exactly like objects.
    app.registerPageLayer({
      id: 'fillsign-ghost',
      z: 48,
      render(el) {
        if (ghost.el.parentElement === el) ghost.hide(); // zoom changed: wait for the next pointer move
      },
      destroy(el) {
        if (ghost.el.parentElement === el) ghost.destroy();
      },
    });

    const lib = new SigLibrary(app);
    new SignatureTools(app, lib, ghost).install();
    installFillText(app, ghost);
    installMarks(app, ghost);

    app.on('tool', () => ghost.hide());
    app.on('mode', () => closeSigMenu());
    app.store.on('doc', () => {
      ghost.destroy();
      closeSigMenu();
    });
    app.on('ready', () => {
      const v = app.viewer?.el;
      if (!v) return;
      v.addEventListener('pointerleave', () => ghost.hide());
      v.addEventListener('pointermove', (e) => {
        if (!(e.target as HTMLElement | null)?.closest?.('.pv')) ghost.hide();
      });
    });
  },
};

export default feature;
