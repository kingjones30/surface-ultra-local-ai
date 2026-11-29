import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['script'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('script:run', (_event, name: string, args: string[]) => ctx.scriptRun(name, args));
}
