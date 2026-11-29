import { describe, expect, it } from 'vitest';
import { runProcess } from '../src/tools/run-script.js';

describe('runProcess', () => {
  it('returns when the script exits even if a program it started keeps the output pipe open', async () => {
    // The script starts a child that inherits stdout and keeps running for 20 s, then the script itself exits.
    // Waiting for 'close' alone hung until the timeout here, and the timeout then killed the whole tree.
    const script = [
      "$c = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 20' -NoNewWindow -PassThru",
      "Write-Output \"started $($c.Id)\"",
      'exit 0',
    ].join('; ');
    const started = Date.now();
    const result = await runProcess('powershell.exe', ['-NoProfile', '-Command', script], 15_000);
    const elapsed = Date.now() - started;
    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/started \d+/);
    expect(elapsed).toBeLessThan(12_000);
    const pid = Number(/started (\d+)/.exec(result.stdout)?.[1]);
    if (pid) { try { process.kill(pid); } catch { /* already gone */ } }
  }, 30_000);
});
