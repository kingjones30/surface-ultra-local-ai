import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import { withCopilotClosed } from '../../copilotApp';
import { parseNvidiaSmiCsv, parseServicesHealth, type GpuReading, type ServicesView } from '../monitor/parse';
import { routerMemory } from '../monitor/index';
import { runCaptured } from '../monitor/proc';
import { readEngineVersion } from '../models/settings';
import { guardedLoad, readySettings } from '../routing';
import {
  analyticsFromModelMetrics, checkAlwaysFit, gpuBudgetFrom, lastRouterLogError, modeOf, modelsMaxFor, needGB, parseRouterModelStates,
  planLoad, servicesShouldUnload, togetherCombo, tokensPerSecFromSlots,
  type FitRecipeLike, type GpuBudget, type ModelAnalytics, type ModelMode, type TrayView,
} from './logic';

export const prefixes = ['dashboard'] as const;

const GPU_FIELDS = ['utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw', 'name', 'driver_version'];
const RECIPE_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/;
const LOG_TAIL_BYTES = 256 * 1024;

interface RecipeLike extends FitRecipeLike { title?: string }

export interface DashboardModel {
  id: string;
  title: string;
  mode: ModelMode;
  routerState: string | null;
  loaded: boolean;
  catalogGB: number;
  needGB: number | null;
  measuredGB: number | null;
  measuredNote: string | null;
  health: string;
  lastError: string | null;
  analytics: ModelAnalytics;
  analyticsNote: string | null;
}

export interface DashboardSnapshot {
  at: number;
  engine: { running: boolean; port: number; version: string | null; error: string | null };
  gpu: GpuReading & { freeMiB: number | null };
  budget: GpuBudget | null;
  models: DashboardModel[];
  services: ServicesView & { port: number };
  servicesRawLoaded: string[];
  together: { ids: string[]; totalGB: number | null };
  modelsMax: number;
}

interface HttpResult { status: number; text: string; json: unknown }

function requestJson(method: 'GET' | 'POST', port: number, target: string, payload?: unknown, timeoutMs = 8000): Promise<HttpResult | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: HttpResult | null) => { if (!settled) { settled = true; resolve(value); } };
    const data = payload === undefined ? null : Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      { hostname: '127.0.0.1', port, path: target, method, timeout: timeoutMs, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': String(data.length) } : {} },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => {
          let json: unknown = null;
          try { json = JSON.parse(text); } catch { /* plain text (metrics) */ }
          done({ status: res.statusCode ?? 0, text, json });
        });
      },
    );
    req.on('timeout', () => { req.destroy(); done(null); });
    req.on('error', () => done(null));
    if (data) req.write(data);
    req.end();
  });
}

async function routerHealthy(port: number): Promise<boolean> {
  const health = await requestJson('GET', port, '/health', undefined, 3000);
  return !!health && health.status === 200 && (health.json as { status?: string } | null)?.status === 'ok';
}

async function readGpu(): Promise<GpuReading> {
  const result = await runCaptured('nvidia-smi', [`--query-gpu=${GPU_FIELDS.join(',')}`, '--format=csv,noheader,nounits'], 8000);
  const text = result.stdout.trim() ? result.stdout : `${result.stderr}\n${result.error ?? ''}`.trim();
  const reading = parseNvidiaSmiCsv(text, GPU_FIELDS);
  if (!text) reading.unavailable = result.error || 'nvidia-smi returned nothing.';
  return reading;
}

function freeGBOf(gpu: GpuReading): number | null {
  if (gpu.memoryTotalMiB === null || gpu.memoryUsedMiB === null) return null;
  return Math.round((((gpu.memoryTotalMiB - gpu.memoryUsedMiB) * 1048576) / 1e9) * 10) / 10;
}

// llama-server --version starts the engine binary, so it runs once per engine file, not on every refresh.
let versionCache: { key: string; version: string | null } | null = null;
async function engineVersion(engineDir: string): Promise<string | null> {
  let key: string;
  try {
    const st = fs.statSync(path.join(engineDir, 'llama-server.exe'));
    key = `${engineDir}|${st.mtimeMs}|${st.size}`;
  } catch { return null; }
  if (versionCache?.key === key) return versionCache.version;
  const version = await readEngineVersion(engineDir);
  versionCache = { key, version };
  return version;
}

/** The end of the router log (the file grows while the router runs), read once per refresh and only when needed. */
function routerLogTail(repoRoot: string): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(path.join(repoRoot, 'logs', 'local-models.log'), 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, size - length);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
  }
}

function modesFile(repoRoot: string): string {
  return path.join(repoRoot, 'config', 'model-modes.json');
}

/** Modes for the scripts: config/model-modes.json in the repo copy, the same pattern as config/overrides.json. */
export function writeModesFile(repoRoot: string, modes: Record<string, ModelMode>): void {
  const kept: Record<string, ModelMode> = {};
  for (const [id, mode] of Object.entries(modes)) if (mode === 'always' || mode === 'iced') kept[id] = mode;
  const file = modesFile(repoRoot);
  const text = `${JSON.stringify(kept, null, 2)}\n`;
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  } catch { /* write it below */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function downloadedIds(ctx: Host): Set<string> {
  const state = ctx.modelsState() as { files: Record<string, { present: boolean }> };
  const recipes = ctx.catalogRecipes() as RecipeLike[];
  const out = new Set<string>();
  for (const recipe of recipes) {
    const files = (recipe as { files?: { saveAs: string }[] }).files ?? [];
    if (files.length && files.every((f) => state.files[f.saveAs]?.present)) out.add(recipe.id);
  }
  return out;
}

function alwaysCount(modes: Record<string, ModelMode>, ids: Set<string>): number {
  return [...ids].filter((id) => modeOf(modes, id) === 'always').length;
}

const lastLoadErrors = new Map<string, string>();

export async function dashboardSnapshot(ctx: Host): Promise<DashboardSnapshot> {
  const settings = ctx.loadSettings();
  writeModesFile(ctx.repoRoot(), settings.modelModes);
  const port = settings.routerPort;
  const [gpu, running, modelsRes, slotsRes, version, servicesHealth] = await Promise.all([
    readGpu(),
    routerHealthy(port),
    requestJson('GET', port, '/models', undefined, 4000),
    requestJson('GET', port, '/slots', undefined, 4000),
    engineVersion(settings.engineDir),
    ctx.servicesHealth().catch(() => ({ running: false, error: 'The services did not answer.', raw: null })),
  ]);
  const budget = gpuBudgetFrom(gpu.memoryTotalMiB, Math.round((os.totalmem() / 1e9) * 10) / 10);
  const states = parseRouterModelStates(modelsRes?.json);
  const stateById = new Map(states.map((s) => [s.id, s]));
  const downloaded = downloadedIds(ctx);
  const recipes = (ctx.catalogRecipes() as RecipeLike[]).filter((r) => downloaded.has(r.id));
  const loadedIds = states.filter((s) => s.state === 'loaded' || s.state === 'sleeping').map((s) => s.id);

  // Router mode serves metrics per model instance at /metrics?model=<id>. Only models that are loaded and awake
  // are asked, with autoload=false: a metrics request for any other model would make the router load it (and
  // unload another to make room). /slots stays off (it would show prompt text).
  const slotsOk = !!slotsRes && slotsRes.status === 200 && Array.isArray(slotsRes.json);
  const slotsSpeed = slotsOk ? tokensPerSecFromSlots(slotsRes.json) : null;
  const awake = new Set(states.filter((s) => s.state === 'loaded').map((s) => s.id));
  const perModel = new Map<string, ModelAnalytics>();
  let anyMetrics = false;
  if (running) {
    await Promise.all(recipes.filter((r) => awake.has(r.id) && modeOf(settings.modelModes, r.id) !== 'iced').map(async (recipe) => {
      const res = await requestJson('GET', port, `/metrics?model=${encodeURIComponent(recipe.id)}&autoload=false`, undefined, 4000);
      if (res && res.status === 200 && res.text.includes('llamacpp:')) {
        anyMetrics = true;
        perModel.set(recipe.id, analyticsFromModelMetrics(res.text));
      }
    }));
  }
  const analyticsNote = !running
    ? 'The engine is stopped, so there are no counters to read.'
    : awake.size === 0
      ? 'No model is loaded, so there are no counters to read.'
      : anyMetrics || slotsOk
        ? 'The engine serves token counters per loaded model, but no request count and no last-used time, so those two stay empty.'
        : 'The loaded models served no counters: this engine was started without --metrics. Start the engine again from here to turn them on. Nothing is estimated.';

  // The router process's memory (RAM working set) says something about one model only when one model is loaded.
  const routerMem = running && loadedIds.length === 1 ? await routerMemory(ctx.repoRoot()) : { bytes: null, reason: null };
  const svc = servicesHealth as { running?: boolean; error?: string; raw?: unknown };
  const parsedSvc = svc.running ? parseServicesHealth(svc.raw) : null;
  const services: DashboardSnapshot['services'] = {
    running: !!svc.running,
    error: svc.running ? null : (svc.error || 'Voice and search is not running.'),
    npuReady: parsedSvc?.npuReady ?? null,
    npuError: parsedSvc?.npuError ?? null,
    loaded: parsedSvc?.loaded ?? [],
    port: ctx.servicePaths().servicesPort,
  };
  const logTail = states.some((s) => s.state === 'failed') ? routerLogTail(ctx.repoRoot()) : '';

  const models: DashboardModel[] = recipes.map((recipe) => {
    const mode = modeOf(settings.modelModes, recipe.id);
    const state = stateById.get(recipe.id);
    const routerState = mode === 'iced' ? 'iced' : (state?.state ?? null);
    const loaded = !!state && (state.state === 'loaded' || state.state === 'sleeping');
    if (loaded) lastLoadErrors.delete(recipe.id);
    const analytics: ModelAnalytics = { ...(perModel.get(recipe.id) ?? { requests: null, tokensPerSec: null, lastUsedAt: null }) };
    if (loaded && slotsSpeed !== null) analytics.tokensPerSec = slotsSpeed;
    const fit = needGB(recipe, budget?.budgetGB ?? null);
    const lastError = loaded ? null : state?.state === 'failed'
      ? (lastLoadErrors.get(recipe.id) ?? lastRouterLogError(logTail, recipe.id) ?? state.error)
      : (state?.error ?? lastLoadErrors.get(recipe.id) ?? null);
    return {
      id: recipe.id,
      title: recipe.title || recipe.id,
      mode,
      routerState,
      loaded,
      catalogGB: recipe.memoryGB,
      needGB: fit.need,
      measuredGB: loaded && loadedIds.length === 1 && routerMem.bytes !== null ? Math.round((routerMem.bytes / 1e9) * 10) / 10 : null,
      measuredNote: !loaded ? null : loadedIds.length === 1
        ? (routerMem.bytes === null ? (routerMem.reason || 'The router process memory could not be read.') : null)
        : 'Per-model memory is not reported by the router; only the whole router process is measured.',
      health: !running ? 'router stopped' : mode === 'iced' ? 'iced' : loaded ? state!.state : (state?.state ?? 'not listed'),
      lastError,
      analytics,
      analyticsNote,
    };
  });

  return {
    at: Date.now(),
    engine: { running, port, version, error: running ? null : 'The router did not answer its health check.' },
    gpu: { ...gpu, freeMiB: gpu.memoryTotalMiB !== null && gpu.memoryUsedMiB !== null ? gpu.memoryTotalMiB - gpu.memoryUsedMiB : null },
    budget,
    models,
    services,
    servicesRawLoaded: services.loaded,
    together: togetherCombo(recipes.filter((r) => modeOf(settings.modelModes, r.id) !== 'iced'), budget?.budgetGB ?? null),
    modelsMax: modelsMaxFor(settings.modelModes, recipes.map((r) => r.id), readySettings(ctx)),
  };
}

/** What the tray menu needs, and nothing more: free GPU memory, router health and model states. */
export async function dashboardTrayView(ctx: Host): Promise<TrayView> {
  const settings = ctx.loadSettings();
  writeModesFile(ctx.repoRoot(), settings.modelModes);
  const port = settings.routerPort;
  const [gpu, running, modelsRes] = await Promise.all([
    readGpu(),
    routerHealthy(port),
    requestJson('GET', port, '/models', undefined, 4000),
  ]);
  const stateById = new Map(parseRouterModelStates(modelsRes?.json).map((s) => [s.id, s]));
  const downloaded = downloadedIds(ctx);
  const recipes = (ctx.catalogRecipes() as RecipeLike[]).filter((r) => downloaded.has(r.id));
  return {
    engineRunning: running,
    enginePort: port,
    freeGpuGB: freeGBOf(gpu),
    models: recipes.map((recipe) => {
      const state = stateById.get(recipe.id);
      return {
        id: recipe.id,
        title: recipe.title || recipe.id,
        mode: modeOf(settings.modelModes, recipe.id),
        loaded: !!state && (state.state === 'loaded' || state.state === 'sleeping'),
      };
    }),
  };
}

async function askServicesUnload(ctx: Host): Promise<boolean> {
  const port = ctx.servicePaths().servicesPort;
  const res = await requestJson('POST', port, '/admin/unload-idle', { idle_seconds: 0 }, 30000);
  return !!res && res.status >= 200 && res.status < 300;
}

async function waitUntilUnloaded(port: number, ids: readonly string[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await requestJson('GET', port, '/models', undefined, 8000);
    const states = parseRouterModelStates(res?.json);
    if (!ids.some((id) => states.some((s) => s.id === id && (s.state === 'loaded' || s.state === 'sleeping' || s.state === 'loading')))) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export async function dashboardLoad(ctx: Host, id: unknown): Promise<{ ok: boolean; detail: string }> {
  if (typeof id !== 'string' || !RECIPE_RE.test(id)) return { ok: false, detail: 'That model id is not valid.' };
  const settings = ctx.loadSettings();
  const mode = modeOf(settings.modelModes, id);
  if (mode === 'iced') return { ok: false, detail: `${id} is iced. Thaw it first.` };
  const snapshot = await dashboardSnapshot(ctx);
  const model = snapshot.models.find((m) => m.id === id);
  if (!model) return { ok: false, detail: `${id} is not downloaded.` };
  if (!snapshot.engine.running) return { ok: false, detail: 'The engine is stopped. Start it first.' };
  if (model.loaded) return { ok: true, detail: `${id} is already loaded.` };
  // Several models may stay: the guard makes room only when memory is short, and says no rather than fill it up.
  const guarded = await guardedLoad(ctx, id);
  if (guarded?.ok) {
    lastLoadErrors.delete(id);
    return { ok: true, detail: `${id} is loaded.` };
  }
  if (guarded) {
    const detail = guarded.error ?? (lastRouterLogError(routerLogTail(ctx.repoRoot()), id) || `${id} did not load.`);
    lastLoadErrors.set(id, detail);
    return { ok: false, detail };
  }
  const port = settings.routerPort;
  const loaded = snapshot.models.filter((m) => m.loaded).map((m) => ({ id: m.id, mode: m.mode }));
  const plan = planLoad({ targetId: id, targetMode: mode, loaded, modelsMax: snapshot.modelsMax });
  const notes: string[] = [];
  const unloaded: string[] = [];
  for (const other of plan.unloadFirst) {
    const res = await requestJson('POST', port, '/models/unload', { model: other }, 60000);
    if (res && res.status >= 200 && res.status < 300) unloaded.push(other);
  }
  if (unloaded.length) {
    await waitUntilUnloaded(port, unloaded, 60000);
    notes.push(`${unloaded.join(', ')} ${unloaded.length === 1 ? 'was' : 'were'} unloaded first, so ${id} takes the swap slot.`);
  }
  const freeGB = freeGBOf(unloaded.length ? await readGpu() : snapshot.gpu);
  if (servicesShouldUnload(model.needGB, freeGB, snapshot.services.loaded)) {
    const freed = await askServicesUnload(ctx);
    notes.push(freed ? 'The AI services unloaded their idle models; they reload on their next request.' : 'The AI services did not answer the unload request.');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const res = await requestJson('POST', port, '/models/load', { model: id }, 60000);
  if (!res || res.status < 200 || res.status >= 300) {
    const detail = `${id} did not load (the router answered ${res ? `HTTP ${res.status}` : 'nothing'}).`;
    lastLoadErrors.set(id, detail);
    return { ok: false, detail: [...notes, detail].join(' ') };
  }
  // The router loads in the background: the POST only accepts the request, so poll the model's state until it
  // settles. A "failed" left over from an earlier attempt is not believed in the first seconds.
  let state: ReturnType<typeof parseRouterModelStates>[number] | undefined;
  const started = Date.now();
  const deadline = started + 300000;
  while (Date.now() < deadline) {
    const after = await requestJson('GET', port, '/models', undefined, 8000);
    state = parseRouterModelStates(after?.json).find((s) => s.id === id);
    if (state && (state.state === 'loaded' || state.state === 'sleeping')) break;
    if (state?.state === 'failed' && Date.now() - started > 4000) break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (state && (state.state === 'loaded' || state.state === 'sleeping')) {
    lastLoadErrors.delete(id);
    return { ok: true, detail: [...notes, `${id} is loaded.`].join(' ') };
  }
  const detail = (state?.state === 'failed' ? lastRouterLogError(routerLogTail(ctx.repoRoot()), id) : null)
    || state?.error || `${id} did not reach the loaded state (state: ${state?.state ?? 'unknown'}).`;
  lastLoadErrors.set(id, detail);
  return { ok: false, detail: [...notes, detail].join(' ') };
}

export async function dashboardUnload(ctx: Host, id: unknown): Promise<{ ok: boolean; detail: string }> {
  if (typeof id !== 'string' || !RECIPE_RE.test(id)) return { ok: false, detail: 'That model id is not valid.' };
  const settings = ctx.loadSettings();
  const res = await requestJson('POST', settings.routerPort, '/models/unload', { model: id }, 60000);
  if (!res || res.status < 200 || res.status >= 300) return { ok: false, detail: `${id} was not unloaded (the router answered ${res ? `HTTP ${res.status}` : 'nothing'}).` };
  return { ok: true, detail: `${id} is unloaded.` };
}

function copilotDbExists(): boolean {
  try { return fs.existsSync(path.join(os.homedir(), '.copilot', 'data.db')); } catch { return false; }
}

const MODE_WORDS: Record<ModelMode, string> = { iced: 'iced (parked, not served)', always: 'always on', swap: 'on demand' };

// Mode changes run one at a time (two quick tray clicks would otherwise both save from the same settings).
let modeQueue: Promise<unknown> = Promise.resolve();

export function dashboardSetMode(ctx: Host, id: unknown, mode: unknown): Promise<{ ok: boolean; detail: string }> {
  const run = modeQueue.then(() => setModeNow(ctx, id, mode));
  modeQueue = run.catch(() => undefined);
  return run;
}

async function setModeNow(ctx: Host, id: unknown, mode: unknown): Promise<{ ok: boolean; detail: string }> {
  if (typeof id !== 'string' || !RECIPE_RE.test(id)) return { ok: false, detail: 'That model id is not valid.' };
  if (mode !== 'swap' && mode !== 'always' && mode !== 'iced') return { ok: false, detail: 'That mode is not valid.' };
  const settings = ctx.loadSettings();
  const downloaded = downloadedIds(ctx);
  if (!downloaded.has(id)) return { ok: false, detail: `${id} is not downloaded.` };
  const current = modeOf(settings.modelModes, id);
  if (current === mode) return { ok: true, detail: `${id} is already ${mode === 'iced' ? 'iced' : MODE_WORDS[mode]}.` };
  const nextModes = { ...settings.modelModes, [id]: mode as ModelMode };

  // Always on must fit next to the largest swap model; thawing a model must not break that for the always-on ones.
  const thawing = current === 'iced' && mode !== 'iced';
  if (mode === 'always' || (thawing && alwaysCount(nextModes, downloaded) > 0)) {
    const gpu = await readGpu();
    const budget = gpuBudgetFrom(gpu.memoryTotalMiB, Math.round((os.totalmem() / 1e9) * 10) / 10);
    const recipes = (ctx.catalogRecipes() as RecipeLike[]).filter((r) => downloaded.has(r.id));
    const check = checkAlwaysFit(recipes, nextModes, budget?.budgetGB ?? null);
    if (!check.ok) {
      const problem = check.problem || 'Always on does not fit this PC.';
      return { ok: false, detail: mode === 'always' ? problem : `${id} was not thawed. ${problem}` };
    }
  }

  // Ice takes the model out of Copilot's list, and thaw puts it back, through the same registration script the
  // Copilot page uses.
  let copilotNote = '';
  const touchesCopilot = (mode === 'iced' && current !== 'iced') || thawing;
  if (touchesCopilot && copilotDbExists()) {
    const args = mode === 'iced' ? ['-Recipe', id, '-Remove'] : ['-Recipe', id];
    let code: number;
    try {
      const guarded = await withCopilotClosed(ctx, () => ctx.scriptRun('Add-Copilot-Provider.ps1', args));
      code = guarded.result;
      if (!guarded.reopened) copilotNote = ' Copilot could not be reopened; open it from the Start menu.';
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
    if (code !== 0) {
      return { ok: false, detail: mode === 'iced'
        ? `${id} was not iced, because it could not be removed from Copilot. See Logs.`
        : `${id} was not thawed, because it could not be added back to Copilot. See Logs.` };
    }
    copilotNote = (mode === 'iced' ? ' It was also removed from Copilot\'s list.' : ' It was also added back to Copilot\'s list.') + copilotNote;
  } else if (touchesCopilot) {
    copilotNote = ' Copilot is not installed on this PC, so its list was not changed.';
  }

  if (mode === 'iced') await dashboardUnload(ctx, id).catch(() => undefined);
  // Read the settings again: the Settings page may have saved since this change started.
  const latest = ctx.loadSettings();
  const savedModes = { ...latest.modelModes, [id]: mode as ModelMode };
  ctx.saveSettings({ ...latest, modelModes: savedModes });
  writeModesFile(ctx.repoRoot(), savedModes);

  const wasRunning = await routerHealthy(latest.routerPort);
  // -PresetsOnly: rewrite the presets; a stopped engine stays stopped.
  const code = await ctx.scriptRun('Start-Local-Models.ps1', ['-PresetsOnly']);
  if (!wasRunning) {
    return { ok: true, detail: `${id} is now ${MODE_WORDS[mode]}. The engine is stopped; this applies when it starts.${copilotNote}` };
  }
  if (code !== 0) {
    return { ok: true, detail: `${id} is now ${MODE_WORDS[mode]}. The presets file was rewritten, but the router did not apply it. Start the engine again to apply.${copilotNote}` };
  }
  const restarted = alwaysCount(latest.modelModes, downloaded) !== alwaysCount(savedModes, downloaded)
    ? ' The engine restarts when the number of always-on models changes, so loaded models load again.'
    : '';
  return { ok: true, detail: `${id} is now ${MODE_WORDS[mode]}.${restarted}${copilotNote}` };
}

export async function dashboardEngine(ctx: Host, start: boolean): Promise<{ ok: boolean; detail: string }> {
  const code = await ctx.scriptRun(start ? 'Start-Local-Models.ps1' : 'Stop-Local-Models.ps1', []);
  return code === 0
    ? { ok: true, detail: start ? 'The engine is started.' : 'The engine is stopped.' }
    : { ok: false, detail: start ? 'The engine did not start. See Logs.' : 'The engine did not stop. See Logs.' };
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('dashboard:snapshot', () => dashboardSnapshot(ctx));
  ipc.handle('dashboard:load', (_event, id: unknown) => dashboardLoad(ctx, id));
  ipc.handle('dashboard:unload', (_event, id: unknown) => dashboardUnload(ctx, id));
  ipc.handle('dashboard:set-mode', (_event, id: unknown, mode: unknown) => dashboardSetMode(ctx, id, mode));
  ipc.handle('dashboard:engine', (_event, start: unknown) => dashboardEngine(ctx, start === true));
}
