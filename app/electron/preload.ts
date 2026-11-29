import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { channelAllowed } from './features/ids';

function assertChannel(channel: string) {
  if (!channelAllowed(channel)) throw new Error('Channel not allowed');
}

const api = {
  invoke: (channel: string, payload?: unknown, ...rest: unknown[]) => {
    assertChannel(channel);
    const args = payload === undefined && rest.length === 0 ? [] : [payload, ...rest];
    return ipcRenderer.invoke(channel, ...args);
  },
  on: (channel: string, cb: (payload: unknown) => void) => {
    assertChannel(channel);
    const h = (_event: IpcRendererEvent, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
  onLog: (cb: (line: string) => void) => api.on('log', (line) => cb(String(line))),
  onProgress: (cb: (p: unknown) => void) => api.on('download-progress', cb),
  onUpdate: (cb: (s: unknown) => void) => api.on('update-status', cb),
  onCatalog: (cb: (m: unknown) => void) => api.on('catalog-updated', cb),
  onBuild: (cb: (msg: unknown) => void) => api.on('build-stream', cb),
  window: (action: string) => { assertChannel('window'); ipcRenderer.send('window', action); },
};

contextBridge.exposeInMainWorld('superUltra', api);
export type SuperUltraApi = typeof api;
