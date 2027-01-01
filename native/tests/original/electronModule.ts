// What `import ... from 'electron'` gets in this build (tools/stage.mjs points it here).
import { shim } from './setup';
export const { app, ipcMain, dialog, clipboard, shell, safeStorage } = shim.electron;
