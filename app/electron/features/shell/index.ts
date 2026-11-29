import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['shell', 'log', 'window'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.on('window', (_event, action: string) => ctx.windowAction(action));
}
