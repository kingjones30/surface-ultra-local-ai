// Windows Smart App Control stops programs that no known publisher signed. The AI engine (llama.cpp's
// llama-server.exe and its DLLs) is unsigned, so with Smart App Control On the engine exits with 0xC0E90002
// before it prints anything, and no model can load. Turning it off is the user's choice and happens in
// Windows Security; the app only finds the block, explains it, and opens that page.
import * as path from 'path';

export type SacState = 'on' | 'evaluation' | 'off' | 'unknown';

export interface SacCheck {
  /** Smart App Control's setting, read from the registry (no admin rights needed). */
  state: SacState;
  /** The engine is installed and Smart App Control stops it right now. */
  blocked: boolean;
}

/** NTSTATUS a process exits with when Code Integrity policy (Smart App Control) refused one of its files. */
export const SAC_BLOCK_CODE = 0xC0E90002;
/** Opens Windows Security on its Smart App Control page. */
export const SAC_SETTINGS_URI = 'windowsdefender://smartapp';
export const SAC_REG_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy';
export const SAC_REG_VALUE = 'VerifiedAndReputablePolicyState';

export const SAC_BLOCKED_ERROR = 'Windows Smart App Control is blocking the AI engine, so no model can load. '
  + 'Open Smart App Control in Windows Security, choose Off, then try again.';

/**
 * Output that says Windows Application Control (Smart App Control) refused a file. The build tool's own
 * Node add-ons (koffi.node) are refused this way: "An Application Control policy has blocked this file".
 */
export function sacBlockedText(text: string): boolean {
  return /Application Control policy has blocked this file|0xC0E90002|3236495362/i.test(text);
}

export function isSacBlockCode(code: number | null | undefined): boolean {
  return typeof code === 'number' && Number.isFinite(code) && (code >>> 0) === SAC_BLOCK_CODE;
}

/** `reg query` output for VerifiedAndReputablePolicyState: 0 Off, 1 On, 2 Evaluation. */
export function parseSacState(regOutput: string): SacState {
  const match = /VerifiedAndReputablePolicyState\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(regOutput);
  if (!match) return 'unknown';
  const value = parseInt(match[1], 16);
  if (value === 0) return 'off';
  if (value === 1) return 'on';
  if (value === 2) return 'evaluation';
  return 'unknown';
}

export interface EngineRun { code: number | null; stdout: string; stderr: string; timedOut: boolean }

/**
 * Whether Smart App Control stops the engine. Its exit code says so for certain. With the setting On, an
 * engine that does not start at all (Windows can also refuse the program before it runs) counts too,
 * because the unsigned engine cannot run while it is On.
 */
export function engineBlockedBySac(state: SacState, run: EngineRun | null): boolean {
  if (run && isSacBlockCode(run.code)) return true;
  if (state !== 'on') return false;
  if (!run) return true;
  if (run.timedOut) return false;
  const printed = /version/i.test(`${run.stdout}\n${run.stderr}`);
  return run.code !== 0 && !printed;
}

export function regExe(systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'): string {
  return path.win32.join(systemRoot, 'System32', 'reg.exe');
}

type Runner = (command: string, args: string[], timeoutMs: number) => Promise<EngineRun>;

/** Smart App Control's setting, from the registry. */
export async function readSacState(run: Runner): Promise<SacState> {
  try {
    const reg = await run(regExe(), ['query', SAC_REG_KEY, '/v', SAC_REG_VALUE], 10000);
    return parseSacState(reg.stdout);
  } catch { return 'unknown'; }
}

/** Reads the setting, then runs `llama-server --version` once unless the setting is Off. */
export async function checkSmartAppControl(run: Runner, engineExe: string | null): Promise<SacCheck> {
  const state = await readSacState(run);
  if (!engineExe || state === 'off') return { state, blocked: false };
  let engine: EngineRun | null;
  try { engine = await run(engineExe, ['--version'], 15000); } catch { engine = null; }
  return { state, blocked: engineBlockedBySac(state, engine) };
}
