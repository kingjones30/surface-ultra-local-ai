import type { IpcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { Host } from '../../host';
import { COPILOT_OPEN_REFUSAL, withCopilotClosed } from '../../copilotApp';
import { AUTO_MODEL_ID, autoDecisions, autoEnabled, autoPort, type AutoStatus } from './auto';

export const prefixes = ['copilot'] as const;

function configText(ctx: Host, name: string): string | null {
  try { return fs.readFileSync(path.join(ctx.repoRoot(), 'config', name), 'utf8'); } catch { return null; }
}

export function autoModelOn(ctx: Host): boolean { return autoEnabled(configText(ctx, 'auto-model.json')); }

async function autoStatus(ctx: Host): Promise<AutoStatus> {
  const on = autoModelOn(ctx);
  if (!on) return { on, running: false, decisions: [] };
  const port = autoPort(configText(ctx, 'settings.example.json'), configText(ctx, 'settings.json'));
  try {
    const res = await fetch(`http://127.0.0.1:${port}/auto/decisions`, { signal: AbortSignal.timeout(2000) });
    return { on, running: res.ok, decisions: res.ok ? autoDecisions(await res.text()) : [] };
  } catch { return { on, running: false, decisions: [] }; }
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('copilot:status', () => ctx.copilotStatus());
  ipc.handle('copilot:close', () => ctx.copilotClose());
  ipc.handle('copilot:open', () => ctx.copilotOpen());
  ipc.handle('copilot:auto-status', () => autoStatus(ctx));
  ipc.handle('copilot:auto-set', async (_event, on: unknown) => {
    if (typeof on !== 'boolean') return { ok: false, error: 'Choose on or off.' };
    try {
      // The script adds it to Copilot (or takes it out) and starts or stops its server.
      const args = ['-Recipe', AUTO_MODEL_ID, ...(on ? [] : ['-Remove'])];
      const { result, reopened } = await withCopilotClosed(ctx, () => ctx.scriptRun('Add-Copilot-Provider.ps1', args));
      return { ok: result === 0, error: result === 0 ? undefined : `Auto was not turned ${on ? 'on' : 'off'}. Logs (in the sidebar) has the details.`, reopened };
    } catch { return { ok: false, error: COPILOT_OPEN_REFUSAL }; }
  });
}
