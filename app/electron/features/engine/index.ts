import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['engine'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('engine:status', () => ctx.engineStatus());
  ipc.handle('engine:pick', () => ctx.enginePick());
  ipc.handle('engine:build', () => ctx.engineBuild());
  ipc.handle('engine:download', () => ctx.engineDownload());
  ipc.handle('engine:update', () => ctx.engineUpdate());
  ipc.handle('engine:use-recommended', () => ctx.engineUseRecommended());
  ipc.handle('engine:smart-app-control', () => ctx.engineSmartAppControl());
  ipc.handle('engine:open-smart-app-control', () => ctx.engineOpenSmartAppControl());
}
