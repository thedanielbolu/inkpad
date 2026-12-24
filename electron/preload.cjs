// Bridge between the sandboxed renderer and the main process. Exposes a minimal, typed surface;
// the renderer never gets Node.js access.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('inkpadDesktop', {
  platform: process.platform,
  pickFiles: (o) => ipcRenderer.invoke('files:pick', o),
  readPath: (p) => ipcRenderer.invoke('files:read', p),
  saveFile: (o) => ipcRenderer.invoke('files:save', o),
  saveFiles: (o) => ipcRenderer.invoke('files:save-many', o),
  setDocumentState: (o) => ipcRenderer.send('doc:state', o),
  onOpenFiles: (cb) => ipcRenderer.on('files:open', (_e, files) => cb(files)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, id) => cb(id)),
  onCloseRequest: (cb) =>
    ipcRenderer.on('close:request', async () => {
      let ok = false;
      try {
        ok = await cb();
      } catch {
        ok = false;
      }
      ipcRenderer.send('close:reply', ok);
    }),
  openInNewWindow: (files) => ipcRenderer.invoke('window:new', files),
  addRecent: (p) => ipcRenderer.send('recent:add', p),
  getRecent: () => ipcRenderer.invoke('recent:get'),
  clearRecent: () => ipcRenderer.invoke('recent:clear'),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  reveal: (p) => ipcRenderer.invoke('shell:reveal', p),
  ready: () => ipcRenderer.send('renderer:ready'),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
});
