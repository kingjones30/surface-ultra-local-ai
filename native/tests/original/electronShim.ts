// Stands in for the `electron` and `electron-updater` modules, so the backend in app/electron runs here unchanged.
// It offers exactly what that code uses (tests/shim.test.ts fails when the backend starts using something new).
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ask, tell, toPage, type PageMessage } from './wire';

export const PAGE_URL = 'https://superultra.example/index.html';
export const PAGE_ORIGIN = 'https://superultra.example/';

export interface ShimOptions { appDir: string; dataDir: string; hostExe: string; version: string }
type Listener = (event: unknown, ...args: unknown[]) => unknown;

export function createShim(options: ShimOptions) {
  // ---- the page, as the `webContents` that handlers answer to
  const webContents = {
    isDestroyed: () => quitting,
    send: (channel: string, payload?: unknown) => { if (!quitting) toPage({ t: 'push', ch: channel, p: payload }); },
  };
  let quitting = false;

  // ---- ipcMain
  const handlers = new Map<string, Listener>();
  const listeners = new Map<string, Listener>();
  const ipcMain = {
    handle(channel: string, listener: Listener) {
      if (handlers.has(channel)) throw new Error(`A handler for ${channel} is already registered`);
      handlers.set(channel, listener);
    },
    on(channel: string, listener: Listener) { listeners.set(channel, listener); },
  };
  // The host passes on messages from the app's own top-level page only, and drops the rest.
  const pageEvent = () => ({ sender: webContents, senderFrame: { url: PAGE_URL, parent: null } });

  async function fromPage(message: PageMessage, allowed: (channel: string) => boolean): Promise<void> {
    const channel = typeof message.ch === 'string' ? message.ch : '';
    const args = Array.isArray(message.args) ? message.args : [];
    if (message.t === 'send') { if (allowed(channel)) await listeners.get(channel)?.(pageEvent(), ...args); return; }
    if (message.t !== 'invoke' || !Number.isSafeInteger(message.id)) return;
    const id = message.id as number;
    const handler = allowed(channel) ? handlers.get(channel) : undefined;
    if (!handler) { toPage({ t: 'reply', id, e: `No handler registered for '${channel.slice(0, 80)}'` }); return; }
    try { toPage({ t: 'reply', id, v: await handler(pageEvent(), ...args) }); }
    catch (error) { toPage({ t: 'reply', id, e: error instanceof Error ? error.message : String(error) }); }
  }

  // ---- app
  const folders: Record<string, () => string> = {
    userData: () => options.dataDir,
    home: () => os.homedir(),
    // Only used to find the Windows Startup folder. The preview gets an empty one: the backend renames old shortcuts
    // it finds there, and those belong to the installed app.
    appData: () => path.join(options.dataDir, 'no-startup'),
  };
  const events = new EventEmitter();
  const app = Object.assign(events, {
    // False: this build has its files beside it and runs scripts from there, so there is no bundled copy to unpack.
    isPackaged: false,
    getVersion: () => options.version,
    getAppPath: () => options.appDir,
    getPath: (name: string) => {
      const folder = folders[name];
      if (!folder) throw new Error(`The folder ${name} is not available in the native app`);
      return folder();
    },
    quit: () => {
      if (quitting) return;
      events.emit('before-quit');
      quitting = true;
      tell('exit');
    },
  });

  // ---- window
  const windowEvents = new EventEmitter();
  let visible = true;
  const window = {
    webContents,
    minimize: () => tell('window.minimize'),
    // The host knows the real state and toggles it.
    isMaximized: () => false,
    maximize: () => tell('window.toggleMaximize'),
    unmaximize: () => tell('window.toggleMaximize'),
    close: () => tell('window.close'),
    isVisible: () => visible,
    show: () => tell('window.show'),
    hide: () => { visible = false; tell('window.hide'); },
    once: (name: string, listener: () => void) => windowEvents.once(name, listener),
  };
  function shown() { visible = true; windowEvents.emit('show'); }

  // ---- dialogs, clipboard, links
  interface DialogOptions { title?: string; defaultPath?: string; properties?: string[]; filters?: { name: string; extensions: string[] }[] }
  const dialogArgs = (first: unknown, second?: DialogOptions): Record<string, unknown> => {
    const o = (second ?? (first === window ? {} : first) ?? {}) as DialogOptions;
    return {
      ...(o.title ? { title: o.title } : {}), ...(o.defaultPath ? { defaultPath: o.defaultPath } : {}), ...(o.filters ? { filters: o.filters } : {}),
      directory: !!o.properties?.includes('openDirectory'), multi: !!o.properties?.includes('multiSelections'),
    };
  };
  const dialog = {
    showOpenDialog: (first: unknown, second?: DialogOptions) => ask<{ canceled: boolean; filePaths: string[] }>('dialog.open', dialogArgs(first, second)),
    showSaveDialog: async (first: unknown, second?: DialogOptions) => {
      const r = await ask<{ canceled: boolean; filePaths: string[] }>('dialog.save', dialogArgs(first, second));
      return { canceled: r.canceled, filePath: r.filePaths[0] ?? '' };
    },
  };
  const clipboard = { writeText: (text: string) => tell('clipboard.write', { text }) };
  const shell = {
    openExternal: async (url: string) => { if (!(await ask<boolean>('shell.open', { url }))) throw new Error('Windows did not open that link.'); },
  };

  // ---- the saved sign-in: Windows encryption for this user (DPAPI), done by the host program
  const dpapi = (mode: 'protect' | 'unprotect', input: Buffer): Buffer => {
    const r = spawnSync(options.hostExe, ['--dpapi', mode], { input, windowsHide: true, timeout: 10_000, maxBuffer: 4 << 20 });
    if (r.status !== 0) throw new Error('Windows could not encrypt or read the saved sign-in.');
    return r.stdout;
  };
  const safeStorage = {
    isEncryptionAvailable: () => fs.existsSync(options.hostExe),
    encryptString: (text: string) => dpapi('protect', Buffer.from(text, 'utf8')),
    decryptString: (data: Buffer) => dpapi('unprotect', data).toString('utf8'),
  };

  return {
    electron: { app, ipcMain, dialog, clipboard, shell, safeStorage },
    window, shown, fromPage,
    channels: () => [...handlers.keys(), ...listeners.keys()],
  };
}

/** Updates are not wired for the native build yet. The Updates page says so instead of pretending to check. */
export function createUpdaterStub() {
  const refuse = () => Promise.reject(new Error('The native preview does not update itself yet.'));
  return {
    autoUpdater: Object.assign(new EventEmitter(), {
      channel: null as string | null, allowPrerelease: false, autoDownload: false, allowDowngrade: false, autoInstallOnAppQuit: false, logger: null as unknown,
      setFeedURL: () => undefined, checkForUpdates: refuse, downloadUpdate: refuse, quitAndInstall: () => undefined,
    }),
  };
}
