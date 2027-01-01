// Loaded before any of the app's backend: puts the stand-ins for Electron in place.
import Module from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { reserveStdout } from './wire';
import { createShim, createUpdaterStub } from './electronShim';

reserveStdout();
export const started = performance.now();
/** out/app: the bundle sits in out/app/dist-electron, where the Electron build keeps its backend, so its paths hold. */
const appDir = path.resolve(__dirname, '..');
const dataDir = process.env.SUPER_ULTRA_NATIVE_DATA ?? '';
const hostExe = process.env.SUPER_ULTRA_NATIVE_HOST ?? '';
if (!dataDir || !hostExe) { console.error('This program is started by SuperUltra.exe.'); process.exit(2); }
Module.enableCompileCache?.(path.join(dataDir, 'cache'));
// `resourcesPath` is Electron's; the backend only reads it to keep user folders out of the program folder.
(process as unknown as { resourcesPath: string }).resourcesPath = appDir;

const { version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')) as { version: string };
export const shim = createShim({ appDir, dataDir, hostExe, version });
export const updater = createUpdaterStub();
