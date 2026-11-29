import { contextBridge, ipcRenderer } from 'electron';

const api = {
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  onLog: (cb: (line: string) => void) => { const h = (_e: unknown, l: string) => cb(l); ipcRenderer.on('log', h); return () => ipcRenderer.removeListener('log', h); },
  onProgress: (cb: (p: unknown) => void) => { const h = (_e: unknown, p: unknown) => cb(p); ipcRenderer.on('download-progress', h); return () => ipcRenderer.removeListener('download-progress', h); },
  onUpdate: (cb: (s: unknown) => void) => { const h = (_e: unknown, s: unknown) => cb(s); ipcRenderer.on('update-status', h); return () => ipcRenderer.removeListener('update-status', h); },
  onCatalog: (cb: (m: unknown) => void) => { const h = (_e: unknown, m: unknown) => cb(m); ipcRenderer.on('catalog-updated', h); return () => ipcRenderer.removeListener('catalog-updated', h); },
  onBuild: (cb: (msg: unknown) => void) => { const h = (_e: unknown, msg: unknown) => cb(msg); ipcRenderer.on('build-stream', h); return () => ipcRenderer.removeListener('build-stream', h); },
  window: (action: string) => ipcRenderer.send('window', action),
};
contextBridge.exposeInMainWorld('superUltra', api);
export type SuperUltraApi = typeof api;
