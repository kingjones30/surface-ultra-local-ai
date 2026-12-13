import { execFile, spawn } from 'child_process';
import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import { childEnv, safeCwd, toolPath } from '../../childProcess';
import { redactSecrets } from '../../redact';
import {
  HERMES_APP_ID, HERMES_PROVIDER_KEY, findHermes, hermesKeyNotSet, parseHermesDefault, parseHermesProvider,
  providerMatchesRouter, type HermesDefault, type HermesProvider,
} from './logic';

export const prefixes = ['hermes'] as const;

export interface HermesStatus {
  installed: boolean;
  /** Super Ultra's provider in Hermes' config, or null when it was never published (or was removed). */
  provider: HermesProvider | null;
  /** Hermes' own default model (`model.provider` / `model.default`). */
  hermesDefault: HermesDefault;
  /** The provider points at this PC's router port. */
  matchesRouter: boolean;
  error: string | null;
}

function runHermes(exe: string, args: string[]): Promise<{ code: number; text: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { timeout: 60000, windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const raw = err ? (err as { code?: unknown }).code : 0;
      resolve({ code: typeof raw === 'number' ? raw : err ? 1 : 0, text: `${stdout ?? ''}${stderr ?? ''}` });
    });
  });
}

function firstLine(text: string): string {
  return redactSecrets(text.trim().split(/\r?\n/)[0] ?? '').slice(0, 300);
}

/** Reads Super Ultra's entry and Hermes' default model from Hermes itself (its CLI), never from a cached copy. */
async function readStatus(routerPort: number): Promise<HermesStatus> {
  const none: HermesDefault = { provider: null, model: null };
  const exe = findHermes();
  if (!exe) return { installed: false, provider: null, hermesDefault: none, matchesRouter: false, error: null };
  // Each call starts Hermes' Python (about 6 s), so both run at once.
  const [prov, def] = await Promise.all([
    runHermes(exe, ['config', 'get', `providers.${HERMES_PROVIDER_KEY}`]),
    runHermes(exe, ['config', 'get', 'model']),
  ]);
  let provider: HermesProvider | null = null;
  let error: string | null = null;
  if (prov.code === 0) {
    provider = parseHermesProvider(prov.text);
    if (!provider) error = 'Hermes printed its Super Ultra settings in a form this app does not read.';
  } else if (!hermesKeyNotSet(prov.text)) {
    error = `Hermes could not read its settings: ${firstLine(prov.text) || `exit code ${prov.code}`}`;
  }
  const hermesDefault = def.code === 0 ? parseHermesDefault(def.text) : none;
  return { installed: true, provider, hermesDefault, matchesRouter: providerMatchesRouter(provider, routerPort), error };
}

let inFlight: Promise<HermesStatus> | null = null;

export function hermesStatus(ctx: Host): Promise<HermesStatus> {
  if (!inFlight) {
    inFlight = readStatus(ctx.loadSettings().routerPort).finally(() => { inFlight = null; });
  }
  return inFlight;
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('hermes:status', () => hermesStatus(ctx));
  ipc.handle('hermes:open', () => {
    if (!findHermes()) return { ok: false, error: 'Hermes Agent is not installed on this PC.' };
    try {
      // Explorer starts the Store app by its app id, the same way the Start menu does.
      const child = spawn(toolPath('explorer'), [`shell:AppsFolder\\${HERMES_APP_ID}`], { detached: true, stdio: 'ignore', cwd: safeCwd() });
      child.on('error', () => undefined);
      child.unref();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}
