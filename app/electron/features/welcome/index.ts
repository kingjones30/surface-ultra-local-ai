import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['welcome', 'brand'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('brand', () => ctx.brand);
}
