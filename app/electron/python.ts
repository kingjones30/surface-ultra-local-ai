import { execFile, spawn } from 'child_process';
import { childEnv, safeCwd, toolPath } from './childProcess';

export interface Python { cmd: string; prefix: string[] }

let pythonCmd: Python | null | undefined;

function execText(cmd: string, args: string[]): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    execFile(toolPath(cmd), args, { timeout: 20000, windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv }, (err, stdout, stderr) => {
      resolve({ ok: !err, text: `${stdout ?? ''}${stderr ?? ''}` });
    });
  });
}

/**
 * Finds a Python that can actually read the app's scripts. The `py` launcher from Microsoft's Python Install Manager
 * runs as a packaged app, and Windows gives packaged apps a private view of %APPDATA%, where the app keeps its copy of
 * the scripts: that Python then reports "can't open file". So `python` is tried first, and every candidate must prove
 * it can see the script file before it is used.
 */
export async function findPython(probeFile: string): Promise<Python | null> {
  if (pythonCmd) return pythonCmd;
  const check = 'import os, sys; sys.exit(0 if os.path.exists(sys.argv[1]) else 3)';
  for (const candidate of [{ cmd: 'python', prefix: [] as string[] }, { cmd: 'py', prefix: ['-3'] }]) {
    // Ask the launcher or alias for the real interpreter, then run that file directly: started by its own path it is
    // an ordinary process with the normal view of %APPDATA%.
    const where = await execText(candidate.cmd, [...candidate.prefix, '-c', 'import sys; print(sys.executable)']);
    const exe = where.ok ? where.text.trim().split(/\r?\n/).pop()?.trim() ?? '' : '';
    for (const run of [exe ? { cmd: exe, prefix: [] as string[] } : null, candidate]) {
      if (!run) continue;
      const probe = await execText(run.cmd, [...run.prefix, '-c', check, probeFile]);
      if (probe.ok) { pythonCmd = run; return run; }
    }
  }
  return null;
}

/** Runs a script. `input` goes to its standard input: the way for a secret, which must never be an argument. */
export function runPython(py: Python, args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(py.cmd, [...py.prefix, ...args], { windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (err) => resolve({ code: 1, stdout, stderr: String(err) }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.on('error', () => undefined); // it ended before it read everything; its exit code says why
    child.stdin.end(input ?? '');
  });
}
