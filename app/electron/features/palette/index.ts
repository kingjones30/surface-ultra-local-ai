import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['palette'] as const;

/** The palette runs in the window and calls router, services, and Copilot through channels those features already own. */
export function register(_ipc: IpcMain, _ctx: Host) {
  return undefined;
}
