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
import {
  analyticsFromMetrics, checkAlwaysFit, gpuBudgetFrom, modeOf, modelsMaxFor, needGB, parseRouterModelStates,
  planLoad, togetherCombo, tokensPerSecFromSlots,
  type FitRecipeLike, type GpuBudget, type ModelAnalytics, type ModelMode,
} from './logic';

export const prefixes = ['dashboard'] as const;

const GPU_FIELDS = ['utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw', 'name', 'driver_version'];
const RECIPE_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/;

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

async function readGpu(): Promise<GpuReading> {
  const result = await runCaptured('nvidia-smi', [`--query-gpu=${GPU_FIELDS.join(',')}`, '--format=csv,noheader,nounits'], 8000);
  const text = result.stdout.trim() ? result.stdout : `${result.stderr}\n${result.error ?? ''}`.trim();
  const reading = parseNvidiaSmiCsv(text, GPU_FIELDS);
  if (!text) reading.unavailable = result.error || 'nvidia-smi returned nothing.';
  return reading;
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

function routerLogError(repoRoot: string, id: string): string | null {
  try {
    const text = fs.readFileSync(path.join(repoRoot, 'logs', 'local-models.log'), 'utf8');
    const lines = text.split(/\r?\n/).filter((line) => line.includes(id) && /fail|error/i.test(line));
    const last = lines[lines.length - 1]?.trim();
    return last ? last.slice(0, 300) : null;
  } catch { return null; }
}

const lastLoadErrors = new Map<string, string>();

export async function dashboardSnapshot(ctx: Host): Promise<DashboardSnapshot> {
  const settings = ctx.loadSettings();
  writeModesFile(ctx.repoRoot(), settings.modelModes);
  const port = settings.routerPort;
  const [gpu, health, modelsRes, metricsRes, slotsRes, version, servicesHealth] = await Promise.all([
    readGpu(),
    requestJson('GET', port, '/health', undefined, 4000),
    requestJson('GET', port, '/models', undefined, 4000),
    requestJson('GET', port, '/metrics', undefined, 4000),
    requestJson('GET', port, '/slots', undefined, 4000),
    readEngineVersion(settings.engineDir),
    ctx.servicesHealth().catch(() => ({ running: false, error: 'The services did not answer.', raw: null })),
  ]);
  const running = !!health && health.status === 200 && (health.json as { status?: string } | null)?.status === 'ok';
  const budget = gpuBudgetFrom(gpu.memoryTotalMiB, Math.round((os.totalmem() / 1e9) * 10) / 10);
  const states = parseRouterModelStates(modelsRes?.json);
  const stateById = new Map(states.map((s) => [s.id, s]));
  const downloaded = downloadedIds(ctx);
  const recipes = (ctx.catalogRecipes() as RecipeLike[]).filter((r) => downloaded.has(r.id));

  const metricsOk = !!metricsRes && metricsRes.status === 200 && metricsRes.text.trim().length > 0;
  const slotsOk = !!slotsRes && slotsRes.status === 200 && Array.isArray(slotsRes.json);
  const analyticsNote = metricsOk || slotsOk
    ? null
    : 'This engine was started without --metrics and with --no-slots, so it serves no request or speed numbers. Nothing is estimated.';
  const fromMetrics = metricsOk ? analyticsFromMetrics(metricsRes.text, recipes.map((r) => r.id)) : {};
  const slotsSpeed = slotsOk ? tokensPerSecFromSlots(slotsRes.json) : null;
  const loadedIds = states.filter((s) => s.state === 'loaded' || s.state === 'sleeping').map((s) => s.id);

  const routerMem = running ? await routerMemory(ctx.repoRoot()) : { bytes: null, reason: null };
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

  const models: DashboardModel[] = recipes.map((recipe) => {
    const mode = modeOf(settings.modelModes, recipe.id);
    const state = stateById.get(recipe.id);
    const routerState = mode === 'iced' ? 'iced' : (state?.state ?? null);
    const loaded = !!state && (state.state === 'loaded' || state.state === 'sleeping');
    const analytics: ModelAnalytics = { ...(fromMetrics[recipe.id] ?? { requests: null, tokensPerSec: null, lastUsedAt: null }) };
    if (loaded && slotsSpeed !== null) analytics.tokensPerSec = slotsSpeed;
    const fit = needGB(recipe, budget?.budgetGB ?? null);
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
      lastError: state?.error ?? lastLoadErrors.get(recipe.id) ?? routerLogError(ctx.repoRoot(), recipe.id),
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
    modelsMax: modelsMaxFor(settings.modelModes, recipes.map((r) => r.id)),
  };
}

async function askServicesUnload(ctx: Host): Promise<boolean> {
  const port = ctx.servicePaths().servicesPort;
  const res = await requestJson('POST', port, '/admin/unload-idle', { idle_seconds: 0 }, 30000);
  return !!res && res.status >= 200 && res.status < 300;
}

export async function dashboardLoad(ctx: Host, id: unknown): Promise<{ ok: boolean; detail: string }> {
  if (typeof id !== 'string' || !RECIPE_RE.test(id)) return { ok: false, detail: 'That model id is not valid.' };
  const settings = ctx.loadSettings();
  if (modeOf(settings.modelModes, id) === 'iced') return { ok: false, detail: `${id} is iced. Thaw it first.` };
  const snapshot = await dashboardSnapshot(ctx);
  const model = snapshot.models.find((m) => m.id === id);
  if (!model) return { ok: false, detail: `${id} is not downloaded.` };
  if (!snapshot.engine.running) return { ok: false, detail: 'The engine is stopped. Start it first.' };
  const freeGB = snapshot.gpu.freeMiB === null ? null : Math.round(((snapshot.gpu.freeMiB * 1048576) / 1e9) * 10) / 10;
  const loaded = snapshot.models.filter((m) => m.loaded).map((m) => ({ id: m.id, mode: m.mode }));
  const plan = planLoad({ targetId: id, needGB: model.needGB, freeGB, loaded, servicesLoaded: snapshot.services.loaded });
  const notes: string[] = [];
  if (plan.unloadSwapFirst) {
    await requestJson('POST', settings.routerPort, '/models/unload', { model: plan.unloadSwapFirst }, 60000);
    notes.push(`${plan.unloadSwapFirst} was unloaded first.`);
  }
  if (plan.askServicesUnload) {
    const freed = await askServicesUnload(ctx);
    notes.push(freed ? 'The AI services unloaded their idle models; they reload on their next request.' : 'The AI services did not answer the unload request.');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const res = await requestJson('POST', settings.routerPort, '/models/load', { model: id }, 300000);
  if (!res || res.status < 200 || res.status >= 300) {
    const detail = `${id} did not load (the router answered ${res ? `HTTP ${res.status}` : 'nothing'}).`;
    lastLoadErrors.set(id, detail);
    return { ok: false, detail: [...notes, detail].join(' ') };
  }
  const after = await requestJson('GET', settings.routerPort, '/models', undefined, 8000);
  const state = parseRouterModelStates(after?.json).find((s) => s.id === id);
  if (state && (state.state === 'loaded' || state.state === 'sleeping')) {
    lastLoadErrors.delete(id);
    return { ok: true, detail: [...notes, `${id} is loaded.`].join(' ') };
  }
  const detail = state?.error || `${id} did not reach the loaded state (state: ${state?.state ?? 'unknown'}).`;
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

export async function dashboardSetMode(ctx: Host, id: unknown, mode: unknown): Promise<{ ok: boolean; detail: string }> {
  if (typeof id !== 'string' || !RECIPE_RE.test(id)) return { ok: false, detail: 'That model id is not valid.' };
  if (mode !== 'swap' && mode !== 'always' && mode !== 'iced') return { ok: false, detail: 'That mode is not valid.' };
  const settings = ctx.loadSettings();
  const downloaded = downloadedIds(ctx);
  if (!downloaded.has(id)) return { ok: false, detail: `${id} is not downloaded.` };
  const current = modeOf(settings.modelModes, id);
  if (current === mode) return { ok: true, detail: `${id} is already ${mode === 'iced' ? 'iced' : mode === 'always' ? 'always on' : 'on demand'}.` };
  const nextModes = { ...settings.modelModes, [id]: mode as ModelMode };

  if (mode === 'always') {
    const gpu = await readGpu();
    const budget = gpuBudgetFrom(gpu.memoryTotalMiB, Math.round((os.totalmem() / 1e9) * 10) / 10);
    const recipes = (ctx.catalogRecipes() as RecipeLike[]).filter((r) => downloaded.has(r.id));
    const check = checkAlwaysFit(recipes, nextModes, budget?.budgetGB ?? null);
    if (!check.ok) return { ok: false, detail: check.problem || 'Always on does not fit this PC.' };
  }

  // Ice takes the model out of Copilot's list, and thaw puts it back, through the
  // same registration script the Copilot page uses. Other registrations are not touched.
  let copilotNote = '';
  const touchesCopilot = (mode === 'iced' && current !== 'iced') || (current === 'iced' && mode !== 'iced');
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
    copilotNote = mode === 'iced' ? ' It was also removed from Copilot\'s list.' : ' It was also added back to Copilot\'s list.';
  } else if (touchesCopilot) {
    copilotNote = ' Copilot is not installed on this PC, so its list was not changed.';
  }

  if (mode === 'iced') await dashboardUnload(ctx, id).catch(() => undefined);
  const next = { ...settings, modelModes: nextModes };
  ctx.saveSettings(next);
  writeModesFile(ctx.repoRoot(), nextModes);
  const code = await ctx.scriptRun('Start-Local-Models.ps1', []);
  if (code !== 0) {
    return { ok: true, detail: `${id} is now ${mode === 'iced' ? 'iced' : mode}. The presets file was rewritten, but the router did not reload it. Start the engine again to apply.${copilotNote}` };
  }
  return { ok: true, detail: `${id} is now ${mode === 'iced' ? 'iced (parked, not served)' : mode === 'always' ? 'always on' : 'on demand'}.${copilotNote}` };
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
