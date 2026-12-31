// Pure logic for the Dashboard: model modes, the concurrency fit check, router
// analytics parsers, and the tray menu model. No I/O here, so every function is
// unit tested. The fit math mirrors Get-RecipeFit in scripts/common.ps1 and
// app/src/lib/fit.ts: same measured fitGB points, same straight line between
// them, so the app, the scripts and the page never disagree about a model.

export type ModelMode = 'swap' | 'always' | 'iced';

export interface FitRecipeLike {
  id: string;
  memoryGB: number;
  preset?: Record<string, unknown>;
  fitGB?: Record<string, number | undefined>;
}

export const FIT_CONTEXTS = [262144, 131072, 65536, 32768];

const r1 = (n: number) => Math.round(n * 10) / 10;

export function modeOf(modes: Record<string, ModelMode>, id: string): ModelMode {
  const mode = modes[id];
  return mode === 'always' || mode === 'iced' ? mode : 'swap';
}

/** Router --models-max for these modes: one slot per always-on model, plus one swap slot. */
export function modelsMaxFor(modes: Record<string, ModelMode>, ids: readonly string[], ready?: { mode: string; most: number }): number {
  const always = ids.filter((id) => modeOf(modes, id) === 'always').length;
  if (ready?.mode === 'auto') return Math.max(ready.most, always + 1); // the user lets Super Ultra decide (Router page)
  return always + 1;
}

export interface GpuBudget { dedicatedGB: number; sharedGB: number; usableGB: number; budgetGB: number }

export const FIT_RESERVE_GB = 3;

/** This PC's model budget. Mirrors gpuBudget in app/src/lib/fit.ts (same NVIDIA RTX Spark formula). */
export function gpuBudgetFrom(totalMiB: number | null, osMemGB: number | null): GpuBudget | null {
  if (totalMiB === null || !(totalMiB > 0) || osMemGB === null || !(osMemGB > 0)) return null;
  const dedicated = (totalMiB * 1048576) / 1e9;
  const shared = Math.min(Math.max(osMemGB - 16, 0.5 * osMemGB), 0.8 * osMemGB);
  const usable = dedicated + shared;
  return { dedicatedGB: r1(dedicated), sharedGB: r1(shared), usableGB: r1(usable), budgetGB: r1(usable - FIT_RESERVE_GB) };
}

export function recipeContext(recipe: FitRecipeLike): number {
  const raw = recipe.preset?.['ctx-size'];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** GPU memory (GB) at a context: straight line between the measured fitGB points; else memoryGB at the catalog context. */
export function memoryAt(recipe: FitRecipeLike, context: number): number | null {
  const points = Object.entries(recipe.fitGB ?? {})
    .flatMap(([ctx, gb]) => (typeof gb === 'number' && gb > 0 && Number.isInteger(Number(ctx)) && Number(ctx) > 0 ? [{ ctx: Number(ctx), gb }] : []))
    .sort((a, b) => a.ctx - b.ctx);
  if (points.length === 0) return context === recipeContext(recipe) && recipe.memoryGB > 0 ? recipe.memoryGB : null;
  const exact = points.find((p) => p.ctx === context);
  if (exact) return exact.gb;
  if (points.length === 1) return null;
  let lo = points[0];
  let hi = points[1];
  if (context > points[points.length - 1].ctx) { lo = points[points.length - 2]; hi = points[points.length - 1]; }
  else {
    for (let i = 0; i < points.length - 1; i++) {
      if (context >= points[i].ctx && context <= points[i + 1].ctx) { lo = points[i]; hi = points[i + 1]; break; }
    }
  }
  return r1(lo.gb + ((hi.gb - lo.gb) / (hi.ctx - lo.ctx)) * (context - lo.ctx));
}

/** The memory a recipe needs on this PC: the largest context that fits, as the preset writer runs it. */
export function needGB(recipe: FitRecipeLike, budgetGB: number | null): { need: number | null; status: 'full' | 'reduced' | 'too-big' | 'unknown' } {
  const full = recipeContext(recipe);
  if (budgetGB === null || full <= 0) return { need: null, status: 'unknown' };
  let last: number | null = null;
  for (const ctx of [full, ...FIT_CONTEXTS.filter((c) => c < full)]) {
    const need = memoryAt(recipe, ctx);
    if (need === null) continue;
    if (need <= budgetGB) return { need, status: ctx === full ? 'full' : 'reduced' };
    last = need;
  }
  return last === null ? { need: null, status: 'unknown' } : { need: last, status: 'too-big' };
}

export interface AlwaysFitCheck {
  ok: boolean;
  /** Sum of the always-on models, plus the largest swap model. Null when a need is unknown. */
  totalGB: number | null;
  alwaysGB: number | null;
  largestSwapGB: number | null;
  budgetGB: number | null;
  problem: string | null;
}

/**
 * The Always-on gate: every always-on model plus the largest swap model must fit
 * the budget together. The engine never unloads an always-on model to make room,
 * so a swap model that did not fit beside them would fail to load instead.
 * Swap models the presets leave out (too big for this PC) are not counted, and
 * a swap model whose memory is not known (a custom recipe) cannot be counted.
 */
export function checkAlwaysFit(recipes: readonly FitRecipeLike[], modes: Record<string, ModelMode>, budgetGB: number | null): AlwaysFitCheck {
  const base: AlwaysFitCheck = { ok: false, totalGB: null, alwaysGB: null, largestSwapGB: null, budgetGB, problem: null };
  if (budgetGB === null) return { ...base, problem: 'This PC\'s GPU memory budget could not be read, so Always on cannot be checked.' };
  let alwaysGB = 0;
  let largestSwapGB = 0;
  for (const recipe of recipes) {
    const { need, status } = needGB(recipe, budgetGB);
    const mode = modeOf(modes, recipe.id);
    if (mode === 'iced') continue;
    if (mode === 'swap' && (need === null || status === 'unknown' || status === 'too-big')) continue;
    if (need === null || status === 'unknown') {
      return { ...base, problem: `The memory ${recipe.id} needs is not known, so Always on cannot be checked.` };
    }
    if (mode === 'always') {
      if (status === 'too-big') return { ...base, alwaysGB, problem: `${recipe.id} does not fit this PC even on its own (about ${need} GB at a 32K context, budget ${budgetGB} GB).` };
      alwaysGB = r1(alwaysGB + need);
    } else if (need > largestSwapGB) {
      largestSwapGB = need;
    }
  }
  const totalGB = r1(alwaysGB + largestSwapGB);
  if (totalGB > budgetGB) {
    return {
      ...base, totalGB, alwaysGB, largestSwapGB,
      problem: `Always-on models plus the largest swap model need about ${totalGB} GB, and this PC's budget is ${budgetGB} GB. Ice or swap a model first.`,
    };
  }
  return { ok: true, totalGB, alwaysGB, largestSwapGB, budgetGB, problem: null };
}

/** The set of models this PC can keep loaded together: the smallest first, until the budget is full. */
export function togetherCombo(recipes: readonly FitRecipeLike[], budgetGB: number | null): { ids: string[]; totalGB: number | null } {
  if (budgetGB === null) return { ids: [], totalGB: null };
  const sized = recipes
    .map((recipe) => ({ id: recipe.id, need: needGB(recipe, budgetGB).need }))
    .filter((entry): entry is { id: string; need: number } => entry.need !== null)
    .sort((a, b) => a.need - b.need || (a.id < b.id ? -1 : 1));
  const ids: string[] = [];
  let total = 0;
  for (const entry of sized) {
    if (r1(total + entry.need) > budgetGB) continue;
    total = r1(total + entry.need);
    ids.push(entry.id);
  }
  return { ids, totalGB: r1(total) };
}

export interface LoadPlan {
  /** Loaded swap-mode models to unload first. The target and always-on models are never named. */
  unloadFirst: string[];
  /** Why the plan takes a turn, in one line. Empty when the load can go straight ahead. */
  reason: string;
}

/**
 * Which models a load replaces. There is one swap slot: loading a swap model
 * first unloads any other loaded swap model, so the router never has to choose
 * (an engine before revision 4 could choose an always-on model). Reloading an
 * always-on model frees the swap slot only when every slot is taken.
 */
export function planLoad(input: {
  targetId: string;
  targetMode: ModelMode;
  loaded: readonly { id: string; mode: ModelMode }[];
  modelsMax: number;
}): LoadPlan {
  const others = input.loaded.filter((m) => m.id !== input.targetId);
  const swaps = others.filter((m) => m.mode === 'swap').map((m) => m.id);
  const unloadFirst = input.targetMode === 'swap' || others.length >= input.modelsMax ? swaps : [];
  if (!unloadFirst.length) return { unloadFirst: [], reason: '' };
  return { unloadFirst, reason: `${unloadFirst.join(', ')} ${unloadFirst.length === 1 ? 'is' : 'are'} unloaded first, so ${input.targetId} takes the swap slot.` };
}

/**
 * On this PC the GPU and NPU share one memory pool, so a model that needs more
 * than the free dedicated GPU memory asks the AI services to unload their idle
 * models first (they reload on their next request). Free dedicated memory is
 * the cautious reading: a model can also use shared memory.
 */
export function servicesShouldUnload(needGB: number | null, freeGB: number | null, servicesLoaded: readonly string[]): boolean {
  return needGB !== null && freeGB !== null && needGB > freeGB && servicesLoaded.length > 0;
}

// --- Router readings -------------------------------------------------------

export interface RouterModelState {
  id: string;
  state: string;
  error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Every model in the router's /models list, with the load error the router recorded, when it did. */
export function parseRouterModelStates(body: unknown): RouterModelState[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return [];
  const out: RouterModelState[] = [];
  for (const entry of body.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) continue;
    const status = isRecord(entry.status) ? entry.status : null;
    let state = typeof status?.value === 'string' ? status.value : 'listed';
    let error: string | null = null;
    if (status) {
      for (const key of ['error', 'failed_reason', 'message'] as const) {
        const raw = status[key];
        if (typeof raw === 'string' && raw.trim()) { error = raw.trim(); break; }
      }
      // A load that died reports value "unloaded" with failed set and the child's exit code.
      if (status.failed === true) {
        state = 'failed';
        if (!error) error = typeof status.exit_code === 'number' ? `The model process exited with code ${status.exit_code}.` : 'The model failed to load.';
      }
    }
    out.push({ id: entry.id, state, error });
  }
  return out;
}

export interface ModelAnalytics {
  requests: number | null;
  tokensPerSec: number | null;
  lastUsedAt: string | null;
}

export const NO_ANALYTICS: ModelAnalytics = { requests: null, tokensPerSec: null, lastUsedAt: null };

interface PromSample { name: string; labels: Record<string, string>; value: number }

export function parsePrometheus(text: string): PromSample[] {
  const out: PromSample[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.exec(trimmed);
    if (!match) continue;
    const labels: Record<string, string> = {};
    if (match[2]) {
      for (const pair of match[2].split(',')) {
        const eq = pair.indexOf('=');
        if (eq < 0) continue;
        labels[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim().replace(/^"|"$/g, '');
      }
    }
    const value = Number(match[3]);
    if (Number.isFinite(value)) out.push({ name: match[1], labels, value });
  }
  return out;
}

/**
 * Per-model analytics from a Prometheus /metrics body. Only samples that name a
 * model (a `model` label) are attributed; a router-wide counter is never split
 * across models. Requests come from llamacpp:requests_total-style counters and
 * speed from a tokens-per-second gauge, when this engine serves them.
 */
export function analyticsFromMetrics(text: string, ids: readonly string[]): Record<string, ModelAnalytics> {
  const samples = parsePrometheus(text);
  const out: Record<string, ModelAnalytics> = {};
  for (const id of ids) out[id] = { ...NO_ANALYTICS };
  for (const sample of samples) {
    const model = sample.labels.model;
    if (!model || !out[model]) continue;
    const name = sample.name.toLowerCase();
    if (name.includes('request') && name.includes('total')) out[model].requests = sample.value;
    else if (name.includes('tokens_per_second') || name.includes('tokens_predicted_seconds') || name.endsWith(':tokens_per_second')) {
      out[model].tokensPerSec = sample.value;
    }
  }
  return out;
}

/**
 * The last router-log line that names this model (as a whole id: "x" never matches "x-fast") and reports a failure.
 * Null when the log has none.
 */
export function lastRouterLogError(logText: string, id: string): string | null {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = new RegExp(`(^|[^a-z0-9._-])${escaped}($|[^a-z0-9._-])`, 'i');
  const lines = logText.split(/\r?\n/).filter((line) => named.test(line) && /fail|error|exited with status/i.test(line));
  const last = lines[lines.length - 1]?.trim();
  return last ? last.slice(0, 300) : null;
}

/**
 * Analytics from one model's own /metrics?model=<id> body (router mode serves
 * metrics per model instance, with no model label). Speed is the serving gauge
 * while it reads above zero, else the cumulative average from the token
 * counters. The engine serves no request count and no last-used time, so those
 * stay null here and the page says why.
 */
export function analyticsFromModelMetrics(text: string): ModelAnalytics {
  const byName = new Map(parsePrometheus(text).map((s) => [s.name, s.value]));
  const gauge = byName.get('llamacpp:predicted_tokens_seconds');
  const predicted = byName.get('llamacpp:tokens_predicted_total');
  const seconds = byName.get('llamacpp:tokens_predicted_seconds_total');
  let tokensPerSec: number | null = null;
  if (typeof gauge === 'number' && gauge > 0) tokensPerSec = Math.round(gauge * 10) / 10;
  else if (typeof predicted === 'number' && predicted > 0 && typeof seconds === 'number' && seconds > 0) {
    tokensPerSec = Math.round((predicted / seconds) * 10) / 10;
  }
  return { requests: null, tokensPerSec, lastUsedAt: null };
}

/** Speed from a /slots body: the generating slot's own reported eval speed. Null when no slot is generating. */
export function tokensPerSecFromSlots(body: unknown): number | null {
  if (!Array.isArray(body)) return null;
  for (const slot of body) {
    if (!isRecord(slot)) continue;
    const timings = isRecord(slot.timings) ? slot.timings : null;
    const speed = timings?.predicted_per_second;
    if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) return Math.round(speed * 10) / 10;
  }
  return null;
}

// --- Tray menu model -------------------------------------------------------

export type TrayAction =
  | { kind: 'engine-start' } | { kind: 'engine-stop' }
  | { kind: 'load' | 'unload' | 'ice' | 'thaw' | 'always' | 'swap', id: string }
  | { kind: 'open' } | { kind: 'quit' };

export interface TrayItem {
  label: string;
  action?: TrayAction;
  checked?: boolean;
  disabled?: boolean;
  separator?: boolean;
  children?: TrayItem[];
}

export interface TrayModelLine { id: string; title: string; mode: ModelMode; loaded: boolean }
export interface TrayView {
  engineRunning: boolean;
  enginePort: number;
  freeGpuGB: number | null;
  models: TrayModelLine[];
}

const MODE_WORD: Record<ModelMode, string> = { swap: 'on demand', always: 'always on', iced: 'iced' };

/** The tray menu as data. tray.ts turns this into an Electron Menu; tests read it directly. */
export function buildTrayMenu(view: TrayView): TrayItem[] {
  const items: TrayItem[] = [];
  items.push({ label: view.engineRunning ? `Engine running on port ${view.enginePort}` : 'Engine stopped', disabled: true });
  items.push(view.engineRunning
    ? { label: 'Stop engine', action: { kind: 'engine-stop' } }
    : { label: 'Start engine', action: { kind: 'engine-start' } });
  items.push({
    label: view.freeGpuGB === null ? 'Free GPU memory: not available' : `Free GPU memory: ${view.freeGpuGB} GB`,
    disabled: true,
  });
  items.push({ label: '', separator: true });
  for (const model of view.models) {
    const state = model.mode === 'iced' ? 'iced' : model.loaded ? 'loaded' : MODE_WORD[model.mode];
    const children: TrayItem[] = [];
    if (model.mode !== 'iced') {
      children.push(model.loaded
        ? { label: 'Unload', action: { kind: 'unload', id: model.id } }
        : { label: 'Load now', action: { kind: 'load', id: model.id } });
    }
    children.push({ label: 'Always on', checked: model.mode === 'always', action: { kind: 'always', id: model.id } });
    children.push({ label: 'On demand', checked: model.mode === 'swap', action: { kind: 'swap', id: model.id } });
    children.push(model.mode === 'iced'
      ? { label: 'Thaw', action: { kind: 'thaw', id: model.id } }
      : { label: 'Ice', action: { kind: 'ice', id: model.id } });
    items.push({ label: `${model.title} — ${state}`, children });
  }
  if (view.models.length) items.push({ label: '', separator: true });
  items.push({ label: 'Open Super Ultra', action: { kind: 'open' } });
  items.push({ label: 'Quit', action: { kind: 'quit' } });
  return items;
}
