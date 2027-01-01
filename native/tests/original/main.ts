// The native app's backend process: the same backend as the Electron app (app/electron), started by the C++ host.
import { shim, started } from './setup';
import { listen } from './wire';
import { PAGE_ORIGIN } from './electronShim';
import { createHost } from '../../../app/electron/host';
import { registerAll } from '../../../app/electron/features/registry';
import { channelAllowed } from '../../../app/electron/features/ids';
import { externalOpenAllowed } from '../../../app/electron/linkPolicy';

const { app, ipcMain, shell } = shim.electron;
const host = createHost();
// Chats, documents, benchmarks and reports are stored under the product name. The preview keeps its own, so it never
// opens or changes what the installed Electron app saved. The engine and the models folder are shared.
// Starting with Windows also stays with the installed app: a second copy would rewrite its shortcut.
const STARTUP_NOTE = 'Starting with Windows is set in the installed app. This native preview does not change it.';
const features = {
  ...host,
  brand: { ...host.brand, productName: `${host.brand.productName} Native` },
  scriptRun: async (...args: Parameters<typeof host.scriptRun>) => {
    if (String(args[0]).toLowerCase() !== 'install-startup.ps1') return host.scriptRun(...args);
    host.log(STARTUP_NOTE);
    return 1;
  },
  npuSetStartup: async () => ({ ok: false, on: false, error: STARTUP_NOTE }),
};
const ipc = {
  on: ipcMain.on,
  // The page still shows the product's real name.
  handle: (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) => ipcMain.handle(channel, channel === 'brand' ? () => host.brand : listener),
};
registerAll(ipc as never, features, (url) => url.startsWith(PAGE_ORIGIN));
host.attachWindow(shim.window as never);
app.on('before-quit', () => host.stopTracked());

listen({
  page: (message) => { void shim.fromPage(message, channelAllowed); },
  event: (event) => {
    switch (event.name) {
      // The tray icon, and hiding there instead of closing, are the host's (host/main.cpp).
      case 'quit': app.quit(); break;
      case 'show': shim.shown(); break;
      case 'open-window': if (typeof event.url === 'string' && externalOpenAllowed(event.url)) shell.openExternal(event.url).catch(() => undefined); break;
    }
  },
  // The host is gone: end, and stop what this process tracks.
  closed: () => { host.stopTracked(); process.exit(0); },
});
process.on('uncaughtException', (error) => console.error('uncaught', error));
process.on('unhandledRejection', (error) => console.error('unhandled', error));

host.onReady();
console.error(`backend ready: ${Math.round(performance.now())} ms after its process started, ${Math.round(performance.now() - started)} ms of that its own code; ${shim.channels().length} channels`);
