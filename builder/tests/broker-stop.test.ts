import { describe, expect, it } from 'vitest';
import { stopInFlightTools } from '../src/server.js';
import { killActiveScripts, runProcess } from '../src/tools/run-script.js';

describe('stopping tool calls when a broker closes', () => {
  it('returns at once when no tool call is running', async () => {
    let kills = 0;
    const t = Date.now();
    expect(await stopInFlightTools(5000, () => { kills += 1; return 0; })).toBe(0);
    expect(kills).toBe(0);
    expect(Date.now() - t).toBeLessThan(200);
  });

  it.runIf(process.platform === 'win32')('kills a running script tree, so its caller gets its answer at once', async () => {
    // A real 30 s PowerShell sleep, as a long download or gate script would be.
    const running = runProcess('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 30'], 60_000);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const t = Date.now();
    expect(killActiveScripts()).toBe(1);
    const result = await running;
    expect(Date.now() - t).toBeLessThan(10_000);
    expect(result.code).not.toBe(0);
    expect(killActiveScripts()).toBe(0);
  }, 30_000);
});
