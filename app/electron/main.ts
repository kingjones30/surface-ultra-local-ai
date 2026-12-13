import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import * as path from 'path';
import { cspFor } from './csp';
import { createHost } from './host';
import { registerAll } from './features/registry';
import { externalOpenAllowed, navigationAllowed, permissionGranted, type NavOptions } from './windowPolicy';
import { installTray, markTrayQuitting, trayActive, trayQuitting } from './tray';

// One copy at a time. A second launch (Start menu, desktop icon, a double click) brings the open window forward and
// ends before it creates anything, so two copies never run two update checks, two installs or two routers.
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.quit();
else start();

function showOpenWindow() {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  // A window hidden in the tray comes back; a visible one just takes focus.
  if (!win.isVisible()) win.show();
  win.focus();
}

function start() {
  app.on('second-instance', showOpenWindow);
  const host = createHost();
  // Every IPC call is refused unless it comes from the app's own top-level page.
  registerAll(ipcMain, host, (url) => navigationAllowed(url, navOptions()));
  app.whenReady().then(() => {
    const nav = navOptions();
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
      callback(permissionGranted(permission, details, nav));
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
      return permissionGranted(permission, { ...details, requestingUrl: details.requestingUrl || requestingOrigin }, nav);
    });
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [cspFor(app.isPackaged)],
        },
      });
    });
    createWindow(host);
    installTray(host, showOpenWindow);
    host.onReady();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { markTrayQuitting(); host.stopTracked(); });
  // A normal quit (exit code 0) installs a downloaded, accepted update silently, as electron-updater's own
  // install-on-quit would, but only after this app's checks (host.installUpdateOnQuit).
  app.on('quit', (_event, exitCode) => { if (exitCode === 0) host.installUpdateOnQuit(); });
}

function navOptions(): NavOptions {
  return { packaged: app.isPackaged, appRoot: path.join(__dirname, '..') };
}

function createWindow(host: ReturnType<typeof createHost>) {
  const win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 940, minHeight: 620, frame: false, backgroundColor: '#070914', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  const nav = navOptions();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (externalOpenAllowed(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const blockNavigation = (event: Electron.Event, url: string) => {
    if (!navigationAllowed(url, nav)) event.preventDefault();
  };
  win.webContents.on('will-navigate', blockNavigation);
  win.webContents.on('will-redirect', blockNavigation);
  host.attachWindow(win);
  // With "Keep running in the tray" on (the default), closing hides the window and the
  // tray icon keeps the engine controls at hand. Off, or with no tray icon, closing quits as before.
  win.on('close', (event) => {
    if (!trayQuitting() && trayActive() && host.loadSettings().keepInTray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.once('ready-to-show', () => win.show());
  if (!app.isPackaged) win.loadURL('http://127.0.0.1:5173'); else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}
