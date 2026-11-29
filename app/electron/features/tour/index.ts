import { app } from 'electron';
import type { IpcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { Host } from '../../host';

export const prefixes = ['tour'] as const;

function tourFile(): string {
  return path.join(app.getPath('userData'), 'tour.json');
}

export function register(ipc: IpcMain, _ctx: Host) {
  ipc.handle('tour:get', () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(tourFile(), 'utf8')) as { seen?: unknown };
      return { seen: parsed.seen === true };
    } catch {
      return { seen: false };
    }
  });
  ipc.handle('tour:set', (_event, payload: { seen?: boolean }) => {
    const seen = payload?.seen === true;
    fs.mkdirSync(path.dirname(tourFile()), { recursive: true });
    fs.writeFileSync(tourFile(), `${JSON.stringify({ seen }, null, 2)}\n`, 'utf8');
    return { seen };
  });
}
