import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['copilot'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('copilot:status', () => ctx.copilotStatus());
  ipc.handle('copilot:close', () => ctx.copilotClose());
  ipc.handle('copilot:open', () => ctx.copilotOpen());
}
