// The GitHub Copilot app: whether it is open, and closing and reopening it around a change to its database.
// Its database (~/.copilot/data.db) can only be changed while the app is closed. The app often runs in the background
// with no window (measured on a Surface, 2026-12-11: github.exe in the tray from 15:59 all evening), so "close it
// first" left every build after that failing at the copilot gate. Registering and rollback now close it, make the
// change, and open it again.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { countCopilotProcesses, decodePowershell } from './run-script.js';
import { scriptEnv, toolPath } from './system-tools.js';

export type CopilotOpenState = boolean | 'unknown';

/** True when the app is open, false when it is closed, 'unknown' when the check did not succeed. */
export function copilotAppOpenState(): CopilotOpenState {
  const count = countCopilotProcesses();
  if (count === null) return 'unknown';
  return count > 0;
}

/**
 * Closes the GitHub Copilot app: asks its windows to close, waits up to 8 s, then ends what is left with its helper
 * processes (taskkill /T). Prints `left=<n>`. The same script as the app's "Close Copilot for me"
 * (app/electron/copilotApp.ts); a test keeps the two in step.
 */
export const COPILOT_CLOSE_SCRIPT = [
  "$app = { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\\GitHub Copilot\\*' }) }",
  '& $app | ForEach-Object { $_.CloseMainWindow() | Out-Null }',
  '$until = (Get-Date).AddSeconds(8)',
  'while ((& $app).Count -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 400 }',
  "& $app | ForEach-Object { & (Join-Path ([Environment]::SystemDirectory) 'taskkill.exe') /PID $_.Id /T /F 2>$null | Out-Null }",
  '$until = (Get-Date).AddSeconds(5)',
  'while ((& $app).Count -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 300 }',
  "'left=' + (& $app).Count",
].join('; ');

/** How many Copilot app processes the close script reported left; null when it printed no count. */
export function copilotLeft(output: string): number | null {
  const m = /left=(\d+)/.exec(output);
  return m ? Number(m[1]) : null;
}

/** Where the GitHub Copilot app is installed for this user, and the program names it starts as. */
export function copilotInstallDir(): string {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Programs', 'GitHub Copilot');
}
const APP_EXES = ['github.exe', 'GitHub Copilot.exe'];

/** The app's own program to start again: a regular file (not a link) directly in its install folder. */
export function copilotAppExe(dir = copilotInstallDir()): string | null {
  for (const name of APP_EXES) {
    const exe = path.join(dir, name);
    try {
      const st = fs.lstatSync(exe);
      if (st.isFile() && !st.isSymbolicLink()) return exe;
    } catch {
      /* not this name */
    }
  }
  return null;
}

export interface CopilotAppControl {
  openState(): CopilotOpenState;
  /** Closes the app; returns how many of its processes are left (null when that could not be read). */
  close(): number | null;
  /** Starts the app again; true when it was started. */
  reopen(): boolean;
}

export const copilotAppControl: CopilotAppControl = {
  openState: copilotAppOpenState,
  close() {
    const result = spawnSync(toolPath('powershell.exe'), ['-NoProfile', '-Command', COPILOT_CLOSE_SCRIPT], {
      timeout: 40_000,
      windowsHide: true,
      encoding: 'buffer',
      env: scriptEnv(),
    });
    if (result.error || !result.stdout) return null;
    return copilotLeft(decodePowershell(result.stdout));
  },
  reopen() {
    const exe = copilotAppExe();
    if (!exe) return false;
    try {
      const child = spawn(exe, [], { detached: true, windowsHide: false, stdio: 'ignore', env: scriptEnv() });
      child.on('error', () => undefined);
      child.unref();
      return true;
    } catch {
      return false;
    }
  },
};

export type WithCopilotClosed<T> =
  | { ok: true; value: T; closed: boolean; reopened: boolean }
  | { ok: false; problem: string };

/**
 * Runs `change` while the GitHub Copilot app is closed. When the app was open it is closed first and opened again
 * afterwards, also when `change` throws. Never runs `change` while the app is (or may be) open.
 */
export function withCopilotAppClosed<T>(change: () => T, control: CopilotAppControl = copilotAppControl): WithCopilotClosed<T> {
  const state = control.openState();
  if (state === 'unknown') return { ok: false, problem: 'Could not check whether the GitHub Copilot app is open, so nothing was changed.' };
  let closed = false;
  if (state === true) {
    const left = control.close();
    if (left !== 0 || control.openState() !== false) {
      return { ok: false, problem: 'The GitHub Copilot app is open and did not close. Quit it fully (also from the system tray), then run this again.' };
    }
    closed = true;
  }
  let value: T;
  let reopened = false;
  try {
    value = change();
  } finally {
    if (closed) reopened = control.reopen();
  }
  return { ok: true, value, closed, reopened };
}

/** The same for an async change. */
export async function withCopilotAppClosedAsync<T>(change: () => Promise<T>, control: CopilotAppControl = copilotAppControl): Promise<WithCopilotClosed<T>> {
  const state = control.openState();
  if (state === 'unknown') return { ok: false, problem: 'Could not check whether the GitHub Copilot app is open, so nothing was changed.' };
  let closed = false;
  if (state === true) {
    const left = control.close();
    if (left !== 0 || control.openState() !== false) {
      return { ok: false, problem: 'The GitHub Copilot app is open and did not close. Quit it fully (also from the system tray), then run this again.' };
    }
    closed = true;
  }
  let value: T;
  let reopened = false;
  try {
    value = await change();
  } finally {
    if (closed) reopened = control.reopen();
  }
  return { ok: true, value, closed, reopened };
}
