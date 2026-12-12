import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { IpcMain } from 'electron';
import { COPILOT_OPEN_REFUSAL, withCopilotClosed, type CopilotCloser } from '../electron/copilotApp';
import { register } from '../electron/features/copilot-center/index';
import { applyFix } from '../electron/features/doctor/collect';
import type { Host } from '../electron/host';

function closer(log: string[], running: boolean[], openOk = true): CopilotCloser {
  return {
    copilotStatus: async () => { log.push('status'); return { running: running.length ? running.shift()! : false }; },
    copilotClose: async () => { log.push('close'); return { ok: true }; },
    copilotOpen: async () => { log.push('open'); return { ok: openOk }; },
  };
}

describe('withCopilotClosed', () => {
  it('runs the work untouched when the app is already closed', async () => {
    const log: string[] = [];
    const out = await withCopilotClosed(closer(log, []), async () => 42);
    expect(out).toEqual({ result: 42, reopened: true });
    expect(log).toEqual(['status']);
  });

  it('closes the app, runs, and opens it again', async () => {
    const log: string[] = [];
    const out = await withCopilotClosed(closer(log, [true, false]), async () => { log.push('work'); return 'done'; });
    expect(out).toEqual({ result: 'done', reopened: true });
    expect(log).toEqual(['status', 'close', 'status', 'work', 'open']);
  });

  it('refuses without running when the app cannot be closed', async () => {
    const log: string[] = [];
    await expect(withCopilotClosed(closer(log, [true, true]), async () => { log.push('work'); return 0; }))
      .rejects.toThrow(COPILOT_OPEN_REFUSAL);
    expect(log).toEqual(['status', 'close', 'status']);
  });

  it('opens the app again even when the work fails', async () => {
    const log: string[] = [];
    await expect(withCopilotClosed(closer(log, [true, false]), async () => { throw new Error('script broke'); }))
      .rejects.toThrow('script broke');
    expect(log).toEqual(['status', 'close', 'status', 'open']);
  });

  it('reports when the app does not open again', async () => {
    const log: string[] = [];
    const out = await withCopilotClosed(closer(log, [true, false], false), async () => 'done');
    expect(out).toEqual({ result: 'done', reopened: false });
    expect(log).toEqual(['status', 'close', 'status', 'open']);
  });
});

function repairAllHandler(stuckOpen = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-cc-'));
  const models = path.join(dir, 'models');
  fs.mkdirSync(models, { recursive: true });
  fs.writeFileSync(path.join(models, 'tiny.bin'), 'abc', 'utf8');
  const calls: string[] = [];
  const handlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => { handlers[channel] = fn; } } as unknown as IpcMain;
  const running = stuckOpen ? [true, true, true] : [true, false];
  const ctx = {
    repoRoot: () => dir,
    loadSettings: () => ({ routerPort: 9930, modelsDir: models }),
    catalogRecipes: () => [{ id: 'tiny', files: [{ saveAs: 'tiny.bin', size: 3 }] }],
    scriptRun: async (name: string, args: readonly string[]) => { calls.push(`script:${name} ${args.join(' ')}`); return 0; },
    copilotStatus: async () => { calls.push('status'); return { running: running.length ? running.shift()! : false }; },
    copilotClose: async () => { calls.push('close'); return { ok: true }; },
    copilotOpen: async () => { calls.push('open'); return { ok: true }; },
    send: () => undefined,
  } as unknown as Host;
  register(ipc, ctx);
  return { handlers, calls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('copilot-center repair-all', () => {
  it('closes Copilot, adds every downloaded recipe, and opens it again', async () => {
    const { handlers, calls, cleanup } = repairAllHandler();
    try {
      const result = await handlers['copilot-center:repair-all']() as { ok: boolean; results: { id: string; code: number }[]; reopened: boolean };
      expect(result).toEqual({ ok: true, results: [{ id: 'tiny', code: 0 }], reopened: true });
      expect(calls).toEqual(['status', 'close', 'status', 'script:Add-Copilot-Provider.ps1 -Recipe tiny', 'open']);
    } finally {
      cleanup();
    }
  });

  it('does not run the provider script when Copilot cannot be closed', async () => {
    const { handlers, calls, cleanup } = repairAllHandler(true);
    try {
      const result = await handlers['copilot-center:repair-all']() as { ok: boolean; error: string };
      expect(result.ok).toBe(false);
      expect(result.error).toBe(COPILOT_OPEN_REFUSAL);
      expect(calls.filter((call) => call.startsWith('script:'))).toEqual([]);
    } finally {
      cleanup();
    }
  });
});

function doctorCtx(scriptCode: number, running: boolean[]) {
  const calls: string[] = [];
  const ctx = {
    repoRoot: () => os.tmpdir(),
    recipeIds: () => ['tiny'],
    catalogRecipes: () => [{ id: 'tiny', files: [{ saveAs: 'tiny.bin', size: 3 }] }],
    scriptRun: async (name: string) => { calls.push(`script:${name}`); return scriptCode; },
    modelsDownload: async () => ({ ok: true }),
    copilotStatus: async () => ({ running: running.length ? running.shift()! : false }),
    copilotClose: async () => { calls.push('close'); return { ok: true }; },
    copilotOpen: async () => { calls.push('open'); return { ok: true }; },
  } as unknown as Host;
  return { ctx, calls };
}

describe('doctor add-copilot fix', () => {
  it('closes Copilot around the provider script', async () => {
    const { ctx, calls } = doctorCtx(0, [true, false]);
    const result = await applyFix(ctx, 'add-copilot', ['tiny']);
    expect(result).toEqual({ ok: true, detail: 'Added to Copilot.' });
    expect(calls).toEqual(['close', 'script:Add-Copilot-Provider.ps1', 'open']);
  });

  it('says to close Copilot first instead of failing the script', async () => {
    const { ctx, calls } = doctorCtx(0, [true, true]);
    const result = await applyFix(ctx, 'add-copilot', ['tiny']);
    expect(result).toEqual({ ok: false, detail: COPILOT_OPEN_REFUSAL });
    expect(calls).toEqual(['close']);
  });
});
