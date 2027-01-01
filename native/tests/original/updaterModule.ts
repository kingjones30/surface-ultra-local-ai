// What `import ... from 'electron-updater'` gets in this build (tools/stage.mjs points it here).
import { updater } from './setup';
export const { autoUpdater } = updater;
