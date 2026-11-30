import { shell, type IpcMain } from 'electron';
import type { Host } from '../../host';
import { safeHttpUrl } from '../../linkPolicy';

export const prefixes = ['shell', 'log', 'window'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.on('window', (_event, action: string) => ctx.windowAction(action));
  ipc.handle('shell:openExternal', async (_event, url: unknown) => {
    const safe = typeof url === 'string' ? safeHttpUrl(url) : null;
    if (!safe) return { ok: false, error: 'That link is not allowed.' };
    await shell.openExternal(safe);
    return { ok: true };
  });
}
