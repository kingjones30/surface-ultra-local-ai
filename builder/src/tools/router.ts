// start_router / stop_router. A running router is restarted only when overrides changed and
// config/router.pid is this repo's llama-server using this repo's models preset. Stop goes
// through Stop-Local-Models.ps1, which refuses any other PID.
import fs from 'node:fs';
import path from 'node:path';
import { appendEntry, fileSnapshot, markResult } from '../journal.js';
import { getRecipe, loadSettings } from '../settings.js';
import { overridesDifferFromIni } from './preset.js';
import { queryWinProcess, runRepoScript, scriptDetail } from './run-script.js';

export type RouterOwnership = 'owned' | 'missing' | 'other' | 'dead';

export function routerRestartPlan(input: { running: boolean; overridesChanged: boolean; owned: boolean; requested?: boolean }): { restart: boolean } {
  return { restart: input.running && input.owned && (input.overridesChanged || input.requested === true) };
}

export function stopWillChangePid(ownership: RouterOwnership): boolean {
  return ownership === 'owned' || ownership === 'dead';
}

/** The arguments of a Windows command line. A path cannot contain a double quote, so quotes only group. */
export function commandLineArgs(commandLine: string): string[] {
  return (commandLine.match(/(?:"[^"]*"|[^\s"]+)+/g) ?? []).map((arg) => arg.replace(/"/g, ''));
}

/** One spelling per file: the real path when it exists (8.3 short names such as RUNNER~1 spelled out). */
function canonicalPath(file: string): string {
  const resolved = path.resolve(file);
  try {
    return fs.realpathSync.native(resolved).toLowerCase();
  } catch {
    return resolved.toLowerCase();
  }
}

/**
 * True only when the --models-preset argument itself is this preset file, never when the path merely appears
 * somewhere in the command line. A relative argument does not count: it depends on the router's working folder.
 */
export function commandOwnsPreset(commandLine: string, presetPath: string): boolean {
  const want = canonicalPath(presetPath);
  const args = commandLineArgs(commandLine);
  return args.some((arg, i) => arg.toLowerCase() === '--models-preset'
    && i + 1 < args.length
    && /^(?:[a-z]:[\\/]|\\\\)/i.test(args[i + 1])
    && canonicalPath(args[i + 1]) === want);
}

export async function savedRouterOwnership(pidPath: string, presetPath?: string): Promise<RouterOwnership> {
  let text: string;
  try {
    text = fs.readFileSync(pidPath, 'utf8');
  } catch {
    return 'missing';
  }
  const pid = Number(text.trim());
  if (!Number.isInteger(pid) || pid <= 0) return 'other';
  const info = await queryWinProcess(pid);
  if (!info) return 'dead';
  const preset = presetPath ?? path.join(loadSettings().configDir, 'local-models.ini');
  if (info.name.toLowerCase() === 'llama-server.exe' && commandOwnsPreset(info.commandLine, preset)) return 'owned';
  return 'other';
}

export async function routerIsRunning(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false;
    const body = await res.json() as { status?: unknown };
    return body.status === 'ok';
  } catch {
    return false;
  }
}

async function readModelState(base: string, recipe: string): Promise<string | null> {
  const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`GET /models returned ${res.status}.`);
  const body = await res.json() as { data?: unknown };
  if (!Array.isArray(body.data)) return null;
  for (const item of body.data) {
    if (!item || typeof item !== 'object') continue;
    if ((item as { id?: unknown }).id !== recipe) continue;
    const status = (item as { status?: unknown }).status;
    if (typeof status === 'string') return status;
    if (status && typeof status === 'object' && typeof (status as { value?: unknown }).value === 'string') {
      return (status as { value: string }).value;
    }
    return null;
  }
  return null;
}

export async function loadModel(
  recipe: string,
  opts: { timeoutSec?: number; pollMs?: number } = {},
): Promise<{ ok: boolean; state: string | null; seconds: number; detail: string }> {
  const settings = loadSettings();
  getRecipe(recipe, settings);
  const timeoutSec = opts.timeoutSec ?? 300;
  const pollMs = opts.pollMs ?? 1000;
  const base = settings.routerBase.replace(/\/$/, '');
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  let note = '';
  try {
    const res = await fetch(`${base}/models/load`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: recipe }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) note = `POST /models/load returned ${res.status}.`;
    if (res.status === 404) {
      // Unknown to the router: polling cannot list what was never registered. Say so now, not in 5 minutes.
      return {
        ok: false,
        state: null,
        seconds: seconds(),
        detail: `The router has no model named '${recipe}'. Start the router again so it reloads the presets, then load the model.`,
      };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, state: null, seconds: seconds(), detail: `Could not reach the router. ${message}` };
  }

  let last: string | null = null;
  for (;;) {
    try {
      last = await readModelState(base, recipe);
    } catch (err) {
      last = null;
      note = err instanceof Error ? err.message : String(err);
    }
    // `loading` and a stale `unloaded` right after POST /models/load are not finished.
    if (last === 'loaded' || last === 'failed') {
      const ok = last === 'loaded';
      const extra = note ? ` ${note}` : '';
      return {
        ok,
        state: last,
        seconds: seconds(),
        detail: ok ? `${recipe} loaded in ${seconds()}s.` : `${recipe} did not load (state: ${last}).${extra}`,
      };
    }
    if ((Date.now() - started) / 1000 >= timeoutSec) {
      const extra = note ? ` ${note}` : '';
      return {
        ok: false,
        state: 'timeout',
        seconds: seconds(),
        detail: `Timed out after ${timeoutSec}s waiting for ${recipe} (last state: ${last ?? 'missing'}).${extra}`,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function finish(entryN: number, ok: boolean): void {
  markResult(entryN, ok ? 'ok' : 'error');
}

/**
 * Writes the presets and starts the router. A running router reloads the presets file (Start-Local-Models.ps1 asks
 * it to), so a recipe downloaded since it started is listed. `restart` stops and starts a router this repo started,
 * for an engine that does not reload or a router that is stuck.
 */
export async function startRouter(opts: { restart?: boolean } = {}): Promise<{ ok: boolean; base: string; detail: string }> {
  const settings = loadSettings();
  const iniPath = path.join(settings.configDir, 'local-models.ini');
  const pidPath = path.join(settings.configDir, 'router.pid');
  const running = await routerIsRunning(settings.routerBase);
  const changed = running ? overridesDifferFromIni(settings) : false;
  const ownership = running ? await savedRouterOwnership(pidPath, iniPath) : 'missing';
  const restart = routerRestartPlan({ running, overridesChanged: changed, owned: ownership === 'owned', requested: opts.restart === true }).restart;
  const files = [iniPath];
  if (!running || restart) files.push(pidPath);
  const entry = appendEntry('start_router', opts.restart ? { restart: true } : {}, files.map((file) => fileSnapshot(file)));
  const notes: string[] = [];
  if (running && !restart && ownership !== 'owned') {
    notes.push(opts.restart || changed
      ? 'The running router was not started by this repo, so it was not restarted. Tell the user to close the program that started it, then run the build again.'
      : 'The router on this port was not started by this repo, so it was left running.');
  }
  try {
    if (restart) {
      const stopped = await runRepoScript('Stop-Local-Models.ps1', []);
      notes.push(scriptDetail(stopped, 'Stop-Local-Models.ps1 finished.'));
      if (stopped.code !== 0 || stopped.timedOut) {
        finish(entry.n, false);
        return { ok: false, base: settings.routerBase, detail: notes.filter(Boolean).join('\n') };
      }
    }
    const started = await runRepoScript('Start-Local-Models.ps1', []);
    const ok = started.code === 0 && !started.timedOut;
    if (restart && ok) notes.unshift(changed ? 'Restarted the router this repo started so the override changes are loaded.' : 'Restarted the router this repo started.');
    notes.push(scriptDetail(started, ok ? 'Start-Local-Models.ps1 finished.' : 'Start-Local-Models.ps1 failed.'));
    finish(entry.n, ok);
    return { ok, base: settings.routerBase, detail: notes.filter(Boolean).join('\n') };
  } catch (err) {
    markResult(entry.n, 'error');
    throw err;
  }
}

export async function stopRouter(): Promise<{ ok: boolean; detail: string }> {
  const settings = loadSettings();
  const pidPath = path.join(settings.configDir, 'router.pid');
  const ownership = fs.existsSync(pidPath) ? await savedRouterOwnership(pidPath) : 'missing';
  const entry = stopWillChangePid(ownership) ? appendEntry('stop_router', {}, [fileSnapshot(pidPath)]) : null;
  try {
    const result = await runRepoScript('Stop-Local-Models.ps1', []);
    const ok = result.code === 0 && !result.timedOut;
    if (entry) finish(entry.n, ok);
    return { ok, detail: scriptDetail(result, ok ? 'The router was not running.' : 'Stop-Local-Models.ps1 failed.') };
  } catch (err) {
    if (entry) markResult(entry.n, 'error');
    throw err;
  }
}
