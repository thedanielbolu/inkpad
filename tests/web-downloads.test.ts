import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../src/core/app';
import { Shell } from '../src/ui/shell';
import readme from '../README.md?raw';

afterEach(() => { vi.unstubAllGlobals(); });

function startScreen() {
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} });
  const app = new App();
  app.registerPanel({ id: 'pages', side: 'left', title: 'Pages', icon: '<svg></svg>', mount() {} });
  app.shell = new Shell(app);
  app.shell.mount(document.createElement('div'));
  return app.shell;
}

it('links each Mac chip to its published disk image from the web start screen and README', () => {
  const shell = startScreen();
  const section = shell.home.querySelector<HTMLElement>('[aria-label="Mac downloads"]')!;
  expect(section.textContent).toContain('unsigned');
  const links = [...section.querySelectorAll('a')];
  const release = links.find(a => a.textContent?.includes('GitHub'))!;
  const base = 'https://github.com/thedanielbolu/inkpad/releases';
  const version = release.href.split('/tag/mac-')[1];
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(readme).toContain(release.href);
  for (const [chip, suffix] of [['Apple silicon', '-arm64'], ['Intel', '']]) {
    const url = `${base}/download/mac-${version}/InkPad-${version}${suffix}.dmg`;
    expect(links.find(a => a.textContent?.trim() === chip)?.href).toBe(url);
    expect(readme.split('\n').find(line => line.startsWith(`| ${chip}`))).toContain(url);
  }
});

it('offers no Mac downloads on an iPad', () => {
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
  try {
    const { home } = startScreen();
    expect(home.textContent).toContain('Open a PDF');
    expect(home.querySelector('[aria-label="Mac downloads"]')).toBeNull();
    expect(home.textContent).not.toContain('drop files');
  } finally {
    for (const k of ['platform', 'maxTouchPoints']) delete (navigator as any)[k];
  }
});

it('keeps the page visible on a phone until the reader opens a side panel', () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
  const shell = startScreen();
  expect(shell.left.hidden).toBe(true);
  expect(shell.right.hidden).toBe(true);
  shell.toggleLeft();
  expect(shell.left.hidden).toBe(false);
  shell.toggleRight();
  expect(shell.right.hidden).toBe(false);
});
