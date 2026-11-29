import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['essentials', 'winget'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('winget:status', () => ctx.wingetStatus());
  ipc.handle('winget:install', (_event, id: string) => ctx.wingetInstall(id));
}
