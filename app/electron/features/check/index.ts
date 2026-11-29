import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['check', 'system'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('system', () => ctx.systemInfo());
}
