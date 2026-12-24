/**
 * About InkPad (command id 'about'). The Mac menu uses the native About panel; this serves the web
 * and Windows builds.
 */
import { ChevronRight, CodeXml } from 'lucide-static';
import { version } from '../../../package.json';
import type { App } from '../../core/app';
import { h, svgEl } from '../../core/ui';
import { row, section } from './kit';

export const REPO_URL = 'https://github.com/thedanielbolu/inkpad';
export const APP_VERSION: string = version;

export const LICENCES: { name: string; licence: string }[] = [
  { name: 'pdf.js', licence: 'Apache-2.0' },
  { name: 'pdf-lib', licence: 'MIT' },
  { name: 'tesseract.js', licence: 'Apache-2.0' },
  { name: 'bidi-js', licence: 'MIT' },
  { name: 'qpdf', licence: 'Apache-2.0' },
  { name: 'node-forge', licence: 'BSD-3-Clause or GPL-2.0 (dual)' },
  { name: 'Electron', licence: 'MIT' },
];

export function openAbout(app: App) {
  const github = h('button', { type: 'button', class: 'm-row home-row home-row-link', onclick: () => app.platform.openExternal(REPO_URL) },
    h('span', { class: 'm-tile home-about-tile', html: CodeXml }),
    h('span', { class: 'm-row-title home-row-title' }, 'View InkPad on GitHub'),
    svgEl(ChevronRight, 'ui-icon m-chevron'),
  );
  const body = h('div', { class: 'home-stack home-about' },
    h('div', { class: 'home-about-head' },
      h('img', { class: 'home-about-icon', src: './icon.svg', alt: '' }),
      h('h1', { class: 'home-about-name' }, 'InkPad'),
      h('p', { class: 'm-detail home-about-by' }, 'by Nidelabs'),
      h('p', { class: 'm-detail home-about-version' }, `Version ${APP_VERSION}`),
    ),
    h('p', { class: 'home-about-desc' }, 'A fast, private PDF editor and signer. Read, comment, fill, sign, edit and organize PDFs. Everything stays on your device.'),
    section(null, [github]),
    section('Open source licences', LICENCES.map((l) => row(l.name, h('span', null, l.licence)))),
  );
  return app.ui.dialog({ title: 'About InkPad', body, width: 420, className: 'home-dlg home-about-dlg', actions: [{ label: 'Done', primary: true }] });
}
