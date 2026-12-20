import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runProcess } from '../src/tools/run-script.js';

describe('runProcess', () => {
  it('returns when the script exits even if a program it started keeps the output pipe open', async () => {
    // The script starts a child that inherits stdout and keeps running for 60 s, then the script itself exits.
    // Waiting for 'close' alone hung until the timeout here, and the timeout then killed the whole tree.
    // Proof it returned on the script's exit: the child still runs when runProcess returns. (A wall-clock bound
    // failed on a loaded machine, where PowerShell alone took seconds to start.)
    const script = [
      "$c = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 60' -NoNewWindow -PassThru",
      "Write-Output \"started $($c.Id)\"",
      'exit 0',
    ].join('; ');
    const result = await runProcess('powershell.exe', ['-NoProfile', '-Command', script], 45_000);
    const pid = Number(/started (\d+)/.exec(result.stdout)?.[1]);
    let childRunning = false;
    if (pid) { try { process.kill(pid, 0); childRunning = true; } catch { /* already gone */ } }
    try {
      expect(result.timedOut).toBe(false);
      expect(result.code).toBe(0);
      expect(pid).toBeGreaterThan(0);
      expect(childRunning).toBe(true);
    } finally {
      if (pid) { try { process.kill(pid); } catch { /* already gone */ } }
    }
  }, 60_000);

  it.skipIf(process.platform !== 'win32')('runs a program from a folder with a space and passes it only its own arguments', async () => {
    // check_pc runs `llama-server.exe --version` from %LOCALAPPDATA%\Super Ultra\engine. Unquoted, the engine read
    // "Ultra\engine\llama-server.exe" as an argument and exited 1, so every build said the engine did not start.
    // A junction gives this test's own runtime a path with a space without copying it.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-run-'));
    const spaced = path.join(root, 'Super Ultra');
    fs.symlinkSync(path.dirname(process.execPath), spaced, 'junction');
    try {
      const exe = path.join(spaced, path.basename(process.execPath));
      const result = await runProcess(exe, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'a b', 'c'], 20_000);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(['a b', 'c']);
    } finally {
      fs.unlinkSync(spaced);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
