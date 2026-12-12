import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['home', 'router', 'startup'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('router:status', () => ctx.routerStatus());
  ipc.handle('startup:status', () => ctx.startupStatus());
  ipc.handle('startup:last', () => ctx.startupLast());
}
