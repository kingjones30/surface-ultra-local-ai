// Runs a repo PowerShell script and captures its output. The child gets this process environment
// without tokens or keys (scriptEnv), so every SURFACE_ULTRA_* variable still reaches it, and the router
// or services a script leaves running never hold COPILOT_GITHUB_TOKEN. Timeouts kill that process tree by PID.
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { powershellCommand, quoteWindowsArg, windowsCommand } from '../mxc/command-line.js';
import { scriptEnv, toolPath } from './system-tools.js';
import { loadSettings } from '../settings.js';

export interface ScriptResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const SCRIPT_TIMEOUT_MS: Record<string, number> = {
  'Get-Model.ps1': 6 * 60 * 60 * 1000,
  'Start-Local-Models.ps1': 3 * 60 * 1000,
  'Stop-Local-Models.ps1': 90 * 1000,
  'Add-Copilot-Provider.ps1': 60 * 1000,
};

const ALLOWED_SCRIPTS = new Set(Object.keys(SCRIPT_TIMEOUT_MS));

export function decodePowershell(buf: Buffer): string {
  if (buf.length === 0) return '';
  let text: string;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) text = buf.toString('utf16le', 2);
  else if (looksUtf16Le(buf)) text = buf.toString('utf16le');
  else text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

function looksUtf16Le(buf: Buffer): boolean {
  const n = Math.min(buf.length, 64);
  if (n < 4) return false;
  let zeros = 0;
  for (let i = 1; i < n; i += 2) if (buf[i] === 0) zeros++;
  return zeros >= Math.floor(n / 4);
}

export function tailText(text: string, lines = 80): string {
  const parts = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts.slice(-lines).join('\n');
}

export function scriptDetail(result: ScriptResult, fallback: string): string {
  const text = tailText(`${result.stdout}\n${result.stderr}`);
  if (result.timedOut) return text ? `${text}\nThe script timed out.` : 'The script timed out.';
  return text || fallback;
}

function killTree(pid: number): void {
  const killer = spawn(toolPath('taskkill'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  killer.on('error', () => undefined);
}

/** Every script this process is running now, so a tool call cut off by a timeout can be stopped with its tree. */
const activeScripts = new Set<number>();

/** Stops every running script's process tree. Returns how many were stopped. */
export function killActiveScripts(): number {
  const pids = [...activeScripts];
  for (const pid of pids) killTree(pid);
  return pids.length;
}

export function runProcess(command: string, args: string[], timeoutMs: number, quote: 'windows' | 'powershell' = 'windows'): Promise<ScriptResult> {
  const cwd = fs.existsSync(loadSettings().repoRoot) ? loadSettings().repoRoot : process.cwd();
  return new Promise((resolve) => {
    // Quote each argument ourselves. Node's default Windows quoting breaks a trailing
    // backslash. -File uses the same Windows quoter: PowerShell passes those arguments
    // through as literals. -Command scripts this process writes stay on that quoter
    // so `$` still expands.
    const verbatim = process.platform === 'win32';
    const argv = verbatim
      ? [quote === 'powershell' ? powershellCommand(args) : windowsCommand(args)]
      : args;
    const exe = toolPath(command);
    const child = spawn(exe, argv, {
      windowsHide: true,
      cwd,
      env: scriptEnv(),
      windowsVerbatimArguments: verbatim,
      // Verbatim arguments also leave the program's own path unquoted on the command line, so a program in a folder
      // with a space (the engine's default, %LOCALAPPDATA%\Super Ultra\engine) read the rest of its path as an argument.
      ...(verbatim ? { argv0: quoteWindowsArg(exe) } : {}),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outLen = 0;
    let errLen = 0;
    const pushCapped = (chunks: Buffer[], len: number, chunk: Buffer): number => {
      chunks.push(chunk);
      len += chunk.length;
      while (len > 4_000_000 && chunks.length > 1) {
        const dropped = chunks.shift();
        if (dropped) len -= dropped.length;
      }
      return len;
    };
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const stdoutNow = () => decodePowershell(Buffer.concat(out));
    const stderrNow = () => decodePowershell(Buffer.concat(err));
    if (typeof child.pid === 'number') activeScripts.add(child.pid);
    const settle = (result: ScriptResult) => {
      if (settled) return;
      settled = true;
      if (typeof child.pid === 'number') activeScripts.delete(child.pid);
      if (timer) clearTimeout(timer);
      if (fallback) clearTimeout(fallback);
      resolve(result);
    };
    timer = setTimeout(() => {
      timedOut = true;
      if (typeof child.pid === 'number') killTree(child.pid);
      try { child.kill(); } catch { /* already exited */ }
      fallback = setTimeout(() => {
        settle({ code: null, stdout: stdoutNow(), stderr: stderrNow(), timedOut: true });
      }, 2000);
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => { outLen = pushCapped(out, outLen, chunk); });
    child.stderr?.on('data', (chunk: Buffer) => { errLen = pushCapped(err, errLen, chunk); });
    child.on('error', (error) => {
      settle({ code: 1, stdout: stdoutNow(), stderr: error.message, timedOut: false });
    });
    // A script that starts a long-running program (Start-Local-Models.ps1 starts the router) exits while that program
    // keeps the inherited stdout/stderr pipes open, so 'close' would never fire. Settle on the script's own exit, after
    // a short grace period to drain what it printed, and release the pipes.
    let drain: ReturnType<typeof setTimeout> | undefined;
    child.on('exit', (code) => {
      drain = setTimeout(() => {
        settle({ code, stdout: stdoutNow(), stderr: stderrNow(), timedOut });
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 1500);
    });
    child.on('close', (code) => {
      if (drain) clearTimeout(drain);
      settle({ code, stdout: stdoutNow(), stderr: stderrNow(), timedOut });
    });
  });
}

export function runPowershellFile(file: string, args: string[], timeoutMs: number): Promise<ScriptResult> {
  return runProcess('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], timeoutMs, 'powershell');
}

/** Runs scripts/<name>.ps1 from the repo. Names outside the tool whitelist are refused. */
export function runRepoScript(name: string, args: string[]): Promise<ScriptResult> {
  if (!ALLOWED_SCRIPTS.has(name)) {
    return Promise.resolve({ code: 1, stdout: '', stderr: `Unknown script '${name}'.`, timedOut: false });
  }
  const file = path.join(loadSettings().repoRoot, 'scripts', name);
  return runPowershellFile(file, args, SCRIPT_TIMEOUT_MS[name] ?? 60_000);
}

function scriptResultFromSync(result: SpawnSyncReturns<Buffer>): ScriptResult {
  const stdout = Buffer.isBuffer(result.stdout) ? decodePowershell(result.stdout) : '';
  const stderr = Buffer.isBuffer(result.stderr) ? decodePowershell(result.stderr) : '';
  const timedOut = Boolean(result.error && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT');
  if (result.error && !timedOut) {
    return { code: result.status ?? 1, stdout, stderr: result.error.message || stderr, timedOut: false };
  }
  return { code: result.status, stdout, stderr, timedOut };
}

/**
 * Synchronous script run for journal rollback, which cannot await.
 * Same whitelist and PowerShell quoting as runRepoScript.
 */
export function runRepoScriptSync(name: string, args: string[] = []): ScriptResult {
  if (!ALLOWED_SCRIPTS.has(name)) {
    return { code: 1, stdout: '', stderr: `Unknown script '${name}'.`, timedOut: false };
  }
  const file = path.join(loadSettings().repoRoot, 'scripts', name);
  const timeoutMs = SCRIPT_TIMEOUT_MS[name] ?? 60_000;
  const commandArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args];
  const verbatim = process.platform === 'win32';
  const cwd = fs.existsSync(loadSettings().repoRoot) ? loadSettings().repoRoot : process.cwd();
  const argv = verbatim ? [powershellCommand(commandArgs)] : commandArgs;
  const result = spawnSync(toolPath('powershell.exe'), argv, {
    timeout: timeoutMs,
    windowsHide: true,
    encoding: 'buffer',
    cwd,
    env: scriptEnv(),
    windowsVerbatimArguments: verbatim,
  });
  return scriptResultFromSync(result);
}

/** One Win32 process, looked up by PID. Null when it is not running. */
export async function queryWinProcess(pid: number): Promise<{ name: string; commandLine: string } | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const command = [
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue`,
    'if (-not $p) { exit 2 }',
    '@{ name = [string]$p.Name; commandLine = [string]$p.CommandLine } | ConvertTo-Json -Compress',
  ].join('; ');
  const result = await runProcess('powershell.exe', ['-NoProfile', '-Command', command], 20_000);
  if (result.code !== 0 || result.timedOut) return null;
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { name?: unknown; commandLine?: unknown };
    if (typeof parsed.name !== 'string') return null;
    return { name: parsed.name, commandLine: typeof parsed.commandLine === 'string' ? parsed.commandLine : '' };
  } catch {
    return null;
  }
}

/** Used by the synchronous journal rollback. Same Copilot-app check as scripts/copilot_provider.py. */
export function countCopilotProcesses(): number | null {
  const command = "@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\\GitHub Copilot\\*' }).Count";
  const result = spawnSync(toolPath('powershell.exe'), ['-NoProfile', '-Command', command], {
    timeout: 20_000,
    windowsHide: true,
    encoding: 'buffer',
    env: scriptEnv(),
  });
  if (result.error || result.status !== 0 || !result.stdout) return null;
  const text = decodePowershell(result.stdout).trim();
  const count = Number(text);
  return Number.isFinite(count) ? count : null;
}
