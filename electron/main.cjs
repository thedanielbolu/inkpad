// InkPad desktop shell (Electron main process).
// One window per document. The renderer is the same web app as the browser build; this file adds
// native menus, file dialogs, "Open with" / Finder integration, recent files and safe saving.
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, net, protocol, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const DEV_URL = process.env.INKPAD_DEV_URL || '';
const DIST = path.join(__dirname, '..', 'dist');
const isMac = process.platform === 'darwin';
const OPENABLE = /\.(pdf|png|jpe?g|webp|gif|bmp|tiff?)$/i;

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

/** @type {Map<number, {win: BrowserWindow, ready: boolean, pending: any[], dirty: boolean, hasDoc: boolean, allowClose: boolean, path: string|null}>} */
const windows = new Map();
let launchFiles = [];

// ------------------------------------------------------------------ files

async function readEntry(p) {
  try {
    const bytes = await fs.readFile(p);
    return { name: path.basename(p), path: p, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  } catch {
    return null;
  }
}

/** Write atomically: temp file next to the target, then rename. */
async function writeFileSafe(target, bytes) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.inkpad-${process.pid}-${Date.now()}.tmp`);
  await fs.writeFile(tmp, Buffer.from(bytes.buffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes));
  try {
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

const RECENT_FILE = () => path.join(app.getPath('userData'), 'recent.json');
async function getRecent() {
  try {
    const list = JSON.parse(await fs.readFile(RECENT_FILE(), 'utf8'));
    const out = [];
    for (const r of list) {
      try {
        await fs.access(r.path);
        out.push(r);
      } catch {
        /* moved or deleted */
      }
    }
    return out;
  } catch {
    return [];
  }
}
// File opens, saves and Clear can come from different windows. Serialize modifications so
// an earlier read-modify-write cannot put a cleared list back.
let recentWrite = Promise.resolve();
function updateRecent(fn) {
  const next = recentWrite.then(fn);
  recentWrite = next.catch(() => {});
  return next;
}
function addRecent(p) {
  if (!p) return;
  app.addRecentDocument(p);
  return updateRecent(async () => {
    const list = (await getRecent()).filter((r) => r.path !== p);
    list.unshift({ name: path.basename(p), path: p });
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(RECENT_FILE(), JSON.stringify(list.slice(0, 15), null, 2));
  }).catch(() => {});
}

// ------------------------------------------------------------------ windows

function stateOf(sender) {
  for (const s of windows.values()) if (s.win.webContents === sender) return s;
  return null;
}

function createWindow(files = []) {
  const win = new BrowserWindow({
    ...(process.env.INKPAD_SMOKE && !process.env.INKPAD_SHOT ? { x: -4000, y: -4000 } : {}),
    width: 1320,
    height: 900,
    minWidth: 820,
    minHeight: 500,
    show: false,
    title: 'InkPad',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    // Traffic lights centred in the 52 px top strip (Mercury `size-top`).
    trafficLightPosition: { x: 20, y: 19 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#010002' : '#f0f0f5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  const s = { win, ready: false, pending: files, dirty: false, hasDoc: false, allowClose: false, path: null };
  windows.set(win.id, s);
  win.once('ready-to-show', () => {
    if (!process.env.INKPAD_SMOKE) win.show();
    else if (process.env.INKPAD_SHOT) {
      // Capture needs a painted window: show it fully transparent and without focus.
      win.setOpacity(0);
      win.showInactive();
    }
  });
  if (process.env.INKPAD_SMOKE) {
    win.webContents.on('console-message', (e) => {
      if (e.level === 'error') console.log('[renderer error]', e.message);
    });
  }
  win.loadURL(DEV_URL || 'app://inkpad/index.html');

  win.on('close', (e) => {
    if (s.allowClose || !s.dirty) return;
    e.preventDefault();
    win.webContents.send('close:request');
  });
  win.on('closed', () => windows.delete(win.id));

  // Links open in the default browser; the app never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const internal = url.startsWith('app://inkpad/') || (DEV_URL && url.startsWith(DEV_URL));
    if (!internal) {
      e.preventDefault();
      if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    }
  });
  return win;
}

function focusedState() {
  const w = BrowserWindow.getFocusedWindow();
  return w ? windows.get(w.id) : [...windows.values()].at(-1);
}

/** Open files from Finder / command line / second instance. */
async function openPaths(paths) {
  const entries = (await Promise.all(paths.filter((p) => OPENABLE.test(p)).map(readEntry))).filter(Boolean);
  if (!entries.length) return;
  if (!app.isReady()) {
    launchFiles.push(...entries);
    return;
  }
  for (const entry of entries) {
    const s = [...windows.values()].find((w) => !w.hasDoc && !w.pending.length);
    if (s) {
      s.pending.push(entry);
      if (s.ready) flush(s);
      s.win.focus();
    } else createWindow([entry]);
  }
}

function flush(s) {
  if (!s.pending.length) return;
  const files = s.pending;
  s.pending = [];
  s.hasDoc = true;
  s.win.webContents.send('files:open', files);
}

function send(id) {
  const s = focusedState();
  if (s) s.win.webContents.send('menu', id);
  else if (id === 'open') createWindow();
}

// ------------------------------------------------------------------ IPC

function filtersFor(exts) {
  const list = (exts && exts.length ? exts : ['.pdf']).map((e) => e.replace(/^\./, ''));
  return [{ name: 'Supported files', extensions: list }, { name: 'All files', extensions: ['*'] }];
}

ipcMain.handle('files:pick', async (e, o = {}) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, {
    title: o.title || 'Open',
    properties: ['openFile', ...(o.multiple ? ['multiSelections'] : [])],
    filters: filtersFor(o.extensions),
  });
  if (r.canceled) return [];
  return (await Promise.all(r.filePaths.map(readEntry))).filter(Boolean);
});

ipcMain.handle('files:read', (_e, p) => (typeof p === 'string' ? readEntry(p) : null));

ipcMain.handle('files:save', async (e, o) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  let target = !o.saveAs && o.path ? o.path : null;
  if (!target) {
    const dir = o.path ? path.dirname(o.path) : app.getPath('documents');
    const ext = (path.extname(o.name) || '.pdf').slice(1);
    const r = await dialog.showSaveDialog(win, {
      title: o.title || 'Save',
      defaultPath: path.join(dir, o.name),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
  }
  await writeFileSafe(target, o.bytes);
  if (/\.pdf$/i.test(target)) await addRecent(target);
  const s = stateOf(e.sender);
  if (s && /\.pdf$/i.test(target) && !o.copy) s.path = target;
  return { name: path.basename(target), path: target };
});

ipcMain.handle('files:save-many', async (e, { files, title }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title: title || 'Choose a folder', properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Save Here' });
  if (r.canceled || !r.filePaths[0]) return 0;
  const dir = r.filePaths[0];
  let n = 0;
  for (const f of files) {
    const ext = path.extname(f.name);
    const base = path.basename(f.name, ext);
    let target = path.join(dir, f.name);
    for (let i = 2; ; i++) {
      try {
        await fs.access(target);
        target = path.join(dir, `${base} ${i}${ext}`);
      } catch {
        break;
      }
    }
    await writeFileSafe(target, f.bytes);
    n++;
  }
  shell.showItemInFolder(path.join(dir, files[0]?.name || ''));
  return n;
});

ipcMain.on('doc:state', (e, o) => {
  const s = stateOf(e.sender);
  if (!s) return;
  s.dirty = !!o.dirty;
  s.hasDoc = !!o.title || s.pending.length > 0;
  s.win.setTitle(o.title ? `${o.title}${!isMac && o.dirty ? ' •' : ''} — InkPad` : 'InkPad');
  if (isMac) {
    s.win.setDocumentEdited(!!o.dirty);
    s.win.setRepresentedFilename(o.path || '');
  }
});

ipcMain.on('close:reply', (e, ok) => {
  const s = stateOf(e.sender);
  if (!s || !ok) return;
  s.allowClose = true;
  s.win.close();
});

ipcMain.handle('window:new', (_e, files) => {
  createWindow(files || []);
  return true;
});

ipcMain.on('recent:add', (_e, p) => void addRecent(p));
ipcMain.handle('recent:get', () => recentWrite.then(getRecent));
ipcMain.handle('recent:clear', () => updateRecent(() => fs.rm(RECENT_FILE(), { force: true })));
ipcMain.handle('shell:open', (_e, url) => {
  if (typeof url === 'string' && /^(https?|mailto):/i.test(url)) shell.openExternal(url);
});
ipcMain.handle('shell:reveal', (_e, p) => {
  if (typeof p === 'string') shell.showItemInFolder(p);
});
ipcMain.on('renderer:ready', (e) => {
  const s = stateOf(e.sender);
  if (!s) return;
  s.ready = true;
  flush(s);
  if (SMOKE) void smokeCheck(s);
});

// `INKPAD_SMOKE=1 electron .` loads the app hidden, checks the UI booted (and opened any file passed
// on the command line), prints SMOKE OK / SMOKE FAIL and exits. Used by CI and local checks.
const SMOKE = !!process.env.INKPAD_SMOKE;
async function smokeCheck(s) {
  try {
    const expectFile = s.hasDoc; // flush() sets this before the renderer starts opening the file.
    const deadline = Date.now() + 15000;
    let res;
    for (;;) {
      res = await s.win.webContents.executeJavaScript(`(() => {
        const pages = window.inkpad?.store.pages || [];
        const painted = (page) => {
          const view = window.inkpad.viewer.pageView(page.id);
          return view?.renderedScale > 0 && view.canvas.isConnected && view.canvas.width > 0 && view.canvas.height > 0;
        };
        return {
          app: !!document.querySelector('.app'), pages: pages.length, canvases: pages.filter(painted).length,
          firstPainted: !!pages.length && painted(pages[0]), title: document.title, errors: window.__inkpadErrors || [],
        };
      })()`);
      if (res.app && (!expectFile || res.firstPainted)) break;
      if (Date.now() >= deadline) throw new Error('Timed out waiting for the viewer ' + JSON.stringify(res));
      await new Promise((r) => setTimeout(r, 100));
    }
    // INKPAD_SHOT=/path.png captures the window (after running INKPAD_SHOT_JS, if given) for visual checks.
    if (process.env.INKPAD_SHOT) {
      if (process.env.INKPAD_SHOT_JS) await s.win.webContents.executeJavaScript(process.env.INKPAD_SHOT_JS);
      await new Promise((r) => setTimeout(r, Number(process.env.INKPAD_SHOT_WAIT || 1500)));
      const img = await s.win.webContents.capturePage();
      await fs.writeFile(process.env.INKPAD_SHOT, img.toPNG());
      console.log('SHOT', process.env.INKPAD_SHOT, JSON.stringify(img.getSize()));
    }
    console.log('SMOKE OK', JSON.stringify(res));
    app.exit(0);
  } catch (err) {
    console.log('SMOKE FAIL', err && err.message);
    app.exit(1);
  }
}

// ------------------------------------------------------------------ menu

function item(label, id, accelerator, extra = {}) {
  return { label, accelerator, click: () => send(id), ...extra };
}

function buildMenu() {
  const template = [
    ...(isMac
      ? [{
          label: 'InkPad',
          submenu: [
            { role: 'about', label: 'About InkPad' },
            { type: 'separator' },
            item('Settings…', 'preferences', 'Cmd+,'),
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        item('Open…', 'open', 'CmdOrCtrl+O'),
        ...(isMac ? [{ role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] }] : []),
        { type: 'separator' },
        item('Combine Files…', 'combine'),
        item('Create PDF from Images…', 'create-from-images'),
        { type: 'separator' },
        item('Save', 'save', 'CmdOrCtrl+S'),
        item('Save As…', 'save-as', 'CmdOrCtrl+Shift+S'),
        {
          label: 'Export',
          submenu: [item('Pages as Images…', 'export-images'), item('Text…', 'export-text'), item('Word Document…', 'export-word')],
        },
        { type: 'separator' },
        item('Document Properties…', 'properties', 'CmdOrCtrl+I'),
        item('Print…', 'print', 'CmdOrCtrl+P'),
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        item('Undo', 'undo', 'CmdOrCtrl+Z'),
        item('Redo', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        item('Duplicate', 'duplicate', 'CmdOrCtrl+D'),
        item('Delete', 'delete'),
        item('Select All', 'select-all', 'CmdOrCtrl+A'),
        { type: 'separator' },
        item('Find…', 'find', 'CmdOrCtrl+F'),
        ...(isMac ? [] : [{ type: 'separator' }, item('Settings…', 'preferences', 'Ctrl+,')]),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Zoom In', 'zoom-in', 'CmdOrCtrl+='),
        item('Zoom Out', 'zoom-out', 'CmdOrCtrl+-'),
        item('Actual Size', 'zoom-actual', 'CmdOrCtrl+0'),
        item('Fit Width', 'zoom-fit-width', 'CmdOrCtrl+1'),
        item('Fit Page', 'zoom-fit-page', 'CmdOrCtrl+2'),
        { type: 'separator' },
        item('Go to Page…', 'go-to-page', 'CmdOrCtrl+G'),
        item('Next Page', 'next-page', 'CmdOrCtrl+Down'),
        item('Previous Page', 'prev-page', 'CmdOrCtrl+Up'),
        { type: 'separator' },
        item('View', 'mode-view', 'CmdOrCtrl+Alt+1'),
        item('Comment', 'mode-comment', 'CmdOrCtrl+Alt+2'),
        item('Fill & Sign', 'mode-fill', 'CmdOrCtrl+Alt+3'),
        item('Edit', 'mode-edit', 'CmdOrCtrl+Alt+4'),
        item('Organize Pages', 'mode-organize', 'CmdOrCtrl+Alt+5'),
        item('Protect', 'mode-protect', 'CmdOrCtrl+Alt+6'),
        item('All Tools', 'mode-tools', 'CmdOrCtrl+Alt+7'),
        { type: 'separator' },
        item('Show/Hide Sidebar', 'toggle-sidebar', 'CmdOrCtrl+Alt+S'),
        item('Show/Hide Properties', 'toggle-properties', 'CmdOrCtrl+Alt+P'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { label: 'Developer Tools', accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => BrowserWindow.getFocusedWindow()?.webContents.toggleDevTools() },
      ],
    },
    {
      label: 'Document',
      submenu: [
        item('Rotate Right', 'rotate-cw', 'CmdOrCtrl+Shift+='),
        item('Rotate Left', 'rotate-ccw', 'CmdOrCtrl+Shift+-'),
        { type: 'separator' },
        item('Insert Pages from File…', 'insert-pages'),
        item('Insert Blank Page', 'insert-blank'),
        item('Delete Pages…', 'delete-pages'),
        item('Extract Pages…', 'extract-pages'),
        item('Split Document…', 'split'),
        item('Crop Pages…', 'crop-pages'),
        { type: 'separator' },
        item('Watermark…', 'watermark'),
        item('Header & Footer…', 'header-footer'),
        item('Bates Numbering…', 'bates'),
        item('Flatten…', 'flatten'),
      ],
    },
    {
      label: 'Tools',
      submenu: [
        item('Recognize Text (OCR)…', 'ocr'),
        item('Compress PDF…', 'compress'),
        item('Compare Files…', 'compare'),
        { type: 'separator' },
        item('Find and Redact…', 'redact-search'),
        item('Apply Redactions', 'redact-apply'),
        item('Protect with Password…', 'protect-password'),
        item('Remove Password…', 'remove-password'),
        item('Remove Hidden Information…', 'sanitize'),
        { type: 'separator' },
        item('Sign with Certificate…', 'sign-certificate'),
        item('Validate Signatures', 'validate-signatures'),
        { type: 'separator' },
        item('Prepare Form…', 'forms-prepare'),
        item('Clear Form', 'forms-clear'),
        item('Export Form Data…', 'forms-export-data'),
        item('Import Form Data…', 'forms-import-data'),
        { type: 'separator' },
        item('Command Palette…', 'command-palette', 'CmdOrCtrl+K'),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        item('Keyboard Shortcuts', 'shortcuts', 'CmdOrCtrl+/'),
        ...(isMac ? [] : [item('About InkPad', 'about')]),
        { label: 'InkPad on GitHub', click: () => shell.openExternal('https://github.com/thedanielbolu/inkpad') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ app lifecycle

// Test runs (INKPAD_SMOKE) use their own profile and skip the single-instance lock, so they never
// hand off to, or disturb, a copy of InkPad the user has open.
if (process.env.INKPAD_SMOKE) app.setPath('userData', path.join(require('node:os').tmpdir(), `inkpad-smoke-${process.pid}`));
if (process.env.INKPAD_SMOKE && process.env.INKPAD_THEME) nativeTheme.themeSource = process.env.INKPAD_THEME;
const gotLock = process.env.INKPAD_SMOKE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const paths = argv.slice(1).filter((a) => OPENABLE.test(a));
    if (paths.length) void openPaths(paths);
    else focusedState()?.win.focus();
  });

  app.on('open-file', (e, p) => {
    e.preventDefault();
    void openPaths([p]);
  });

  app.setAboutPanelOptions({
    applicationName: 'InkPad',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 Nidelabs',
    credits: 'A fast, private PDF editor. Your files stay on your Mac.',
    website: 'https://github.com/thedanielbolu/inkpad',
  });

  app.whenReady().then(async () => {
    protocol.handle('app', (req) => {
      const { pathname } = new URL(req.url);
      const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
      const file = path.normalize(path.join(DIST, rel || 'index.html'));
      if (!file.startsWith(DIST)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    buildMenu();
    const argvFiles = process.argv.slice(1).filter((a) => OPENABLE.test(a) && !a.startsWith('-'));
    const fromArgs = (await Promise.all(argvFiles.map(readEntry))).filter(Boolean);
    if (SMOKE && fromArgs.length !== argvFiles.length) {
      console.log('SMOKE FAIL Could not read a requested file');
      return app.exit(1);
    }
    const initial = [...launchFiles, ...fromArgs];
    launchFiles = [];
    if (initial.length) initial.forEach((f) => createWindow([f]));
    else createWindow();
  });

  app.on('activate', () => {
    if (!windows.size) createWindow();
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });
}
