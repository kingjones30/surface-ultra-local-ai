import { app, BrowserWindow, ipcMain } from 'electron';
import * as path from 'path';
import { createHost } from './host';
import { registerAll } from './features/registry';

const host = createHost();
registerAll(ipcMain, host);

function createWindow() {
  const win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 940, minHeight: 620, frame: false, backgroundColor: '#070914', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  host.attachWindow(win);
  win.once('ready-to-show', () => win.show());
  if (!app.isPackaged) win.loadURL('http://127.0.0.1:5173'); else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  host.onReady();
});
app.on('window-all-closed', () => app.quit());
