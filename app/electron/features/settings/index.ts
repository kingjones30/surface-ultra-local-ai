import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['settings', 'updates', 'update', 'dialog'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('settings:get', () => ctx.settingsGet());
  ipc.handle('settings:save', (_event, saved: Parameters<Host['settingsSave']>[0]) => ctx.settingsSave(saved));
  ipc.handle('updates:get', () => ctx.updatesGet());
  ipc.handle('updates:check', () => ctx.updatesCheck());
  ipc.handle('updates:setChannel', (_event, channel: 'stable' | 'nightly') => ctx.updatesSetChannel(channel));
  ipc.handle('updates:install', () => ctx.updatesInstall());
  ipc.handle('dialog:modelsDir', () => ctx.dialogModelsDir());
}
