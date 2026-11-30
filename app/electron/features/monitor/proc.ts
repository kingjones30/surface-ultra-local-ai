import { spawn, type ChildProcess } from 'child_process';
import { taskkillArgs } from '../../buildLaunch';
import { childEnv, safeCwd, toolPath } from '../../childProcess';

export interface Captured {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error: string | null;
  pid: number | null;
}

export interface SpawnOpts {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

/** Run one process and, on timeout, stop that pid's tree. Never by image name. */
export function runCaptured(command: string, args: string[], timeoutMs: number, opts: SpawnOpts = {}): Promise<Captured> {
  return new Promise((resolve) => {
    const child: ChildProcess = spawn(toolPath(command), args, { windowsHide: true, cwd: opts.cwd ?? safeCwd(), env: (opts.env ?? childEnv()) as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (code: number | null, timedOut: boolean, error: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, error, pid: child.pid ?? null });
    };
    const timer = setTimeout(() => {
      const pid = child.pid;
      if (pid) stopPid(pid);
      finish(null, true, 'Timed out.');
    }, timeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { stdout += chunk; opts.onStdout?.(chunk); });
    child.stderr?.on('data', (chunk: string) => { stderr += chunk; opts.onStderr?.(chunk); });
    child.on('error', (err) => finish(null, false, err.message));
    child.on('close', (code) => finish(code, false, null));
  });
}

export function stopPid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const killer = spawn(toolPath('taskkill.exe'), taskkillArgs(pid), { windowsHide: true, stdio: 'ignore', cwd: safeCwd() });
  killer.on('error', () => { try { process.kill(pid); } catch { /* already gone */ } });
}
