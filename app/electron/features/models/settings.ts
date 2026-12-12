// Main-process side of the model-card settings. The card writes config/overrides.json
// (the same per-recipe shape the builder's set_preset_value writes), then the presets
// file is rewritten the normal way (Write-LocalModelsIni via Start-Local-Models.ps1)
// and the router reloads. A key the installed engine does not know never reaches
// local-models.ini: the card refuses it first.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';

export interface ModelSettingSpec {
  key: string;
  label: string;
  help: string;
  kind: 'toggle' | 'effort' | 'budget' | 'message' | 'float' | 'int' | 'ctx';
  /** Lowest engine build that knows this key (all are known to b12974). */
  minBuild: number;
}

export const MODEL_SETTING_SPECS: ModelSettingSpec[] = [
  { key: 'reasoning', label: 'Thinking', help: 'Let the model think before it answers. Off answers at once.', kind: 'toggle', minBuild: 12974 },
  { key: 'reasoning-effort', label: 'Effort', help: 'How hard the model thinks: a short think, or a long one.', kind: 'effort', minBuild: 12974 },
  { key: 'reasoning-budget', label: 'Thinking limit', help: '-1 thinks without a limit, 0 ends thinking at once, more than 0 caps it at that many tokens.', kind: 'budget', minBuild: 12974 },
  { key: 'reasoning-budget-message', label: 'Limit message', help: 'A short note the engine adds when the thinking limit runs out.', kind: 'message', minBuild: 12974 },
  { key: 'temp', label: 'Temperature', help: 'Higher answers more freely, lower answers more literally. 0 is fully literal.', kind: 'float', minBuild: 12974 },
  { key: 'top-p', label: 'Top-p', help: 'Only words among the most likely ones adding up to this share may follow.', kind: 'float', minBuild: 12974 },
  { key: 'top-k', label: 'Top-k', help: 'Only the this-many most likely next words may follow. 0 means no limit.', kind: 'int', minBuild: 12974 },
  { key: 'min-p', label: 'Min-p', help: 'Drops words far less likely than the best one. 0 turns this off.', kind: 'float', minBuild: 12974 },
  { key: 'repeat-penalty', label: 'Repeat penalty', help: 'Above 1 discourages repeating the same words. 1 turns this off.', kind: 'float', minBuild: 12974 },
  { key: 'ctx-size', label: 'Context size', help: 'How much the model keeps in mind at once. Only sizes that fit this PC are offered.', kind: 'ctx', minBuild: 12974 },
];

export function specFor(key: string): ModelSettingSpec | null {
  return MODEL_SETTING_SPECS.find((s) => s.key === key) ?? null;
}

const MESSAGE_RE = /^[A-Za-z0-9 .,;:!?()_+-]{1,120}$/;
const EFFORT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;
const RECIPE_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/;

export type SettingCheck = { ok: true; value: string | number } | { ok: false; error: string };

function show(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

function isInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n);
}

/** Checks one card value. Mirrors app/src/lib/modelSettings.ts so a bad value never reaches the file. */
export function validateSettingInput(key: string, value: unknown): SettingCheck {
  switch (key) {
    case 'reasoning':
      if (value === 'on' || value === 'off') return { ok: true, value };
      return { ok: false, error: `Thinking must be on or off, not ${show(value)}.` };
    case 'reasoning-effort':
      if (typeof value === 'string' && EFFORT_RE.test(value)) return { ok: true, value };
      return { ok: false, error: `Effort must be a level the template accepts, not ${show(value)}.` };
    case 'reasoning-budget':
      if (isInt(value) && (value === -1 || (value >= 0 && value <= 262144))) return { ok: true, value };
      return { ok: false, error: `Thinking limit must be -1 (unlimited), 0, or up to 262144 tokens, not ${show(value)}.` };
    case 'reasoning-budget-message':
      if (typeof value === 'string' && MESSAGE_RE.test(value)) return { ok: true, value };
      return { ok: false, error: 'The limit message must be 1 to 120 plain characters (letters, numbers, spaces and .,;:!?()_+-).' };
    case 'temp':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2) return { ok: true, value };
      return { ok: false, error: `Temperature must be from 0 to 2, not ${show(value)}.` };
    case 'top-p':
    case 'min-p':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) return { ok: true, value };
      return { ok: false, error: `${key === 'top-p' ? 'Top-p' : 'Min-p'} must be from 0 to 1, not ${show(value)}.` };
    case 'top-k':
      if (isInt(value) && value >= 0 && value <= 1000) return { ok: true, value };
      return { ok: false, error: `Top-k must be a whole number from 0 to 1000, not ${show(value)}.` };
    case 'repeat-penalty':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2) return { ok: true, value };
      return { ok: false, error: `Repeat penalty must be from 0 to 2, not ${show(value)}.` };
    case 'ctx-size':
      if (isInt(value) && value >= 1024 && value <= 262144) return { ok: true, value };
      return { ok: false, error: `Context size must be a whole number from 1024 to 262144, not ${show(value)}.` };
    default:
      return { ok: false, error: `Unknown setting '${show(key)}'.` };
  }
}

/** Engine build from a `llama-server --version` line ("1.1.0-dev (build 12974, commit 72a780e)"). Null when unknown. */
export function parseEngineBuild(version: string | null): number | null {
  if (!version) return null;
  const match = /build\s+(\d+)/i.exec(version);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) ? n : null;
}

export function overridesFile(repoRoot: string): string {
  return path.join(repoRoot, 'config', 'overrides.json');
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function formatValue(value: string | number): string {
  return typeof value === 'string' ? value : String(value);
}

/** This recipe's overrides. Throws a plain error when the file or entry is broken. */
export function readRecipeOverrides(repoRoot: string, recipeId: string): Record<string, unknown> {
  if (!RECIPE_RE.test(recipeId)) throw new Error(`'${recipeId}' is not a recipe id.`);
  const file = overridesFile(repoRoot);
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (!text.trim()) return {};
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    throw new Error('config/overrides.json is not valid JSON, so nothing was changed.');
  }
  if (!isPlain(all)) throw new Error('config/overrides.json must be a JSON object, so nothing was changed.');
  const entry = all[recipeId];
  if (entry === undefined) return {};
  if (!isPlain(entry)) throw new Error(`config/overrides.json entry for ${recipeId} must be an object, so nothing was changed.`);
  return { ...entry };
}

export type OverrideWrite = 'set' | 'removed-key' | 'removed-recipe' | 'unchanged';

function writeOut(file: string, next: Record<string, unknown>, done: OverrideWrite): OverrideWrite {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return done;
}

function badEntry(recipeId: string): Error {
  return new Error(`config/overrides.json entry for ${recipeId} must be an object, so nothing was changed.`);
}

/**
 * Sets one key (value null removes it; key null removes the whole recipe entry).
 * Writes aside and renames over, so a crash cannot leave a half-written file.
 */
export function writeRecipeOverrides(repoRoot: string, recipeId: string, key: string | null, value: string | number | null): OverrideWrite {
  if (!RECIPE_RE.test(recipeId)) throw new Error(`'${recipeId}' is not a recipe id.`);
  const file = overridesFile(repoRoot);
  let all: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (text.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        throw new Error('config/overrides.json is not valid JSON, so nothing was changed.', { cause: error });
      }
      if (!isPlain(parsed)) throw new Error('config/overrides.json must be a JSON object, so nothing was changed.');
      all = parsed;
    }
  }
  const next: Record<string, unknown> = { ...all };
  if (key === null) {
    if (next[recipeId] === undefined) return 'unchanged';
    delete next[recipeId];
    return writeOut(file, next, 'removed-recipe');
  }
  const entry = next[recipeId];
  if (entry !== undefined && !isPlain(entry)) throw badEntry(recipeId);
  const recipe: Record<string, unknown> = entry === undefined ? {} : { ...(entry as Record<string, unknown>) };
  if (value === null) {
    if (!(key in recipe)) return 'unchanged';
    delete recipe[key];
    if (Object.keys(recipe).length === 0) delete next[recipeId];
    else next[recipeId] = recipe;
    return writeOut(file, next, 'removed-key');
  }
  if (Object.is(recipe[key], value)) return 'unchanged';
  recipe[key] = value;
  next[recipeId] = recipe;
  return writeOut(file, next, 'set');
}

function recommendedText(preset: Record<string, unknown>, key: string): string {
  const raw = preset[key];
  if (typeof raw === 'string' || typeof raw === 'number') {
    if (key === 'reasoning-budget' && raw === -1) return 'Recommended: unlimited';
    return `Recommended: ${raw}`;
  }
  if (key === 'reasoning-budget-message') return 'Recommended: none';
  return 'Recommended: engine default';
}

/** The version line of the installed engine, or null when it is missing or silent. */
export function readEngineVersion(engineDir: string): Promise<string | null> {
  const exe = path.join(engineDir, 'llama-server.exe');
  try {
    if (!fs.statSync(exe).isFile()) return Promise.resolve(null);
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    execFile(exe, ['--version'], { timeout: 15000, windowsHide: true }, (_error, stdout, stderr) => {
      const line = `${stdout ?? ''}\n${stderr ?? ''}`.split(/\r?\n/).map((s) => s.trim()).find((s) => /^version:/i.test(s));
      resolve(line ? line.replace(/^version:\s*/i, '') : null);
    });
  });
}

interface HttpResult {
  status: number;
  json: unknown;
}

function settled<T>(resolve: (value: T) => void): { finish: (value: T) => void; done: () => boolean } {
  let done = false;
  return {
    finish: (value: T) => { if (!done) { done = true; resolve(value); } },
    done: () => done,
  };
}

function getJson(base: string, target: string, timeoutMs = 5000): Promise<HttpResult | null> {
  return new Promise((resolve) => {
    const gate = settled<HttpResult | null>(resolve);
    const url = new URL(target, base);
    const req = http.get(
      { hostname: url.hostname, port: Number(url.port) || 80, path: `${url.pathname}${url.search}`, timeout: timeoutMs },
      (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => {
          let json: unknown;
          try { json = JSON.parse(text); } catch { json = null; }
          gate.finish({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on('error', () => gate.finish(null));
    req.on('timeout', () => { req.destroy(); gate.finish(null); });
  });
}

function postJson(base: string, target: string, payload: unknown, timeoutMs = 20000): Promise<HttpResult | null> {
  return new Promise((resolve) => {
    const gate = settled<HttpResult | null>(resolve);
    const url = new URL(target, base);
    const data = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port) || 80,
        path: url.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(data.length) },
        timeout: timeoutMs,
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => {
          let json: unknown;
          try { json = JSON.parse(text); } catch { json = null; }
          gate.finish({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on('error', () => gate.finish(null));
    req.on('timeout', () => { req.destroy(); gate.finish(null); });
    req.write(data);
    req.end();
  });
}

/** What the router reports about one model's template (its chat_template_caps). Null when unknown. */
export async function fetchThinkingProps(routerBase: string, recipeId: string): Promise<unknown | null> {
  const res = await getJson(routerBase, `/props?model=${encodeURIComponent(recipeId)}`);
  return res && res.status === 200 ? res.json : null;
}

export interface TrySettingsResult {
  ok: boolean;
  /** The model's answer text (empty when it said nothing). */
  answer: string;
  /** How long the thinking was, in characters. */
  thinkingChars: number;
  /** Completion tokens the router reported, when it did. */
  completionTokens: number | null;
  /** Seconds the request took. */
  seconds: number;
  /** The router's own error text, or why the request never ran. Null on success. */
  error: string | null;
  /** The router's HTTP status. Null when it never answered. */
  status: number | null;
}

const TRY_PROMPT = 'What is 17 times 3? Answer with the number only.';
const TRY_MAX_TOKENS = 2048;
const TRY_TIMEOUT_MS = 120_000;

function tryFailed(seconds: number, error: string, status: number | null): TrySettingsResult {
  return { ok: false, answer: '', thinkingChars: 0, completionTokens: null, seconds, error, status };
}

/**
 * Sends one real chat request through the router to the recipe as it is saved, and
 * reports what came back. Main process only, 120 s timeout, no retries, nothing
 * stored.
 */
export function tryRecipeSettings(routerBase: string, recipeId: string): Promise<TrySettingsResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const seconds = () => Math.round((Date.now() - started) / 100) / 10;
    const gate = settled<TrySettingsResult>(resolve);
    let url: URL;
    try {
      url = new URL('/v1/chat/completions', routerBase);
    } catch {
      gate.finish(tryFailed(seconds(), 'The router address is not valid.', null));
      return;
    }
    const data = Buffer.from(JSON.stringify({
      model: recipeId,
      messages: [{ role: 'user', content: TRY_PROMPT }],
      max_tokens: TRY_MAX_TOKENS,
      stream: false,
    }), 'utf8');
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port) || 80,
        path: url.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(data.length) },
        timeout: TRY_TIMEOUT_MS,
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            gate.finish(tryFailed(seconds(), text.slice(0, 500) || `The router answered HTTP ${status}.`, status));
            return;
          }
          let json: { choices?: { message?: { content?: unknown; reasoning_content?: unknown } }[]; usage?: { completion_tokens?: unknown } };
          try {
            json = JSON.parse(text) as typeof json;
          } catch {
            gate.finish(tryFailed(seconds(), 'The router answered, but not in JSON.', status));
            return;
          }
          const message = Array.isArray(json.choices) ? json.choices[0]?.message : undefined;
          const content = typeof message?.content === 'string' ? message.content : '';
          const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content : '';
          gate.finish({
            ok: true,
            answer: content.trim(),
            thinkingChars: reasoning.length,
            completionTokens: typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null,
            seconds: seconds(),
            error: null,
            status,
          });
        });
      },
    );
    req.on('error', () => gate.finish(tryFailed(seconds(), 'Could not reach the router. Start it on the Home page.', null)));
    req.on('timeout', () => { req.destroy(); gate.finish(tryFailed(seconds(), 'The router did not answer within 120 s.', null)); });
    req.write(data);
    req.end();
  });
}

export interface RouterModel {
  id: string;
  state: string;
}

function modelStateOf(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const status = (item as { status?: unknown }).status;
  if (typeof status === 'string') return status;
  if (status && typeof status === 'object' && typeof (status as { value?: unknown }).value === 'string') {
    return (status as { value: string }).value;
  }
  return null;
}

/** Every model the router lists, with its load state. Null when the router does not answer. */
export async function routerModels(routerBase: string): Promise<RouterModel[] | null> {
  const res = await getJson(routerBase, '/models');
  if (!res || res.status !== 200 || !res.json || typeof res.json !== 'object') return null;
  const data = (res.json as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  const out: RouterModel[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object' || typeof (item as { id?: unknown }).id !== 'string') continue;
    const state = modelStateOf(item);
    out.push({ id: (item as { id: string }).id, state: state ?? 'listed' });
  }
  return out;
}

/** Asks the router to load one model (it unloads any other). True when the router accepted. */
export async function reloadModel(routerBase: string, recipeId: string): Promise<boolean> {
  const res = await postJson(routerBase, '/models/load', { model: recipeId });
  return !!res && res.status >= 200 && res.status < 300;
}

export interface SettingsSaveDeps {
  repoRoot: string;
  rewritePresets(): Promise<{ ok: boolean; detail: string }>;
  routerModels(): Promise<RouterModel[] | null>;
  reloadModel(recipeId: string): Promise<boolean>;
  readEngineVersion(): Promise<string | null>;
}

export interface SettingsSaveResult {
  ok: boolean;
  detail: string;
  applied: 'model' | 'presets' | 'none';
  engineBuild: number | null;
}

/**
 * Validates one card change, saves it to config/overrides.json, rewrites the presets
 * file the normal way, and reloads the router. value null resets the key; key null
 * resets every setting on the recipe. thinking is the recipe's catalog thinking block:
 * a budget-method recipe turns thinking off through a zero token limit (the presets
 * writer keeps reasoning on), so the saved message says so.
 */
export async function saveModelSetting(
  deps: SettingsSaveDeps,
  recipeId: string,
  preset: Record<string, unknown>,
  key: string | null,
  value: unknown,
  thinking?: unknown,
): Promise<SettingsSaveResult> {
  if (!RECIPE_RE.test(recipeId)) return { ok: false, detail: `'${recipeId}' is not a recipe id.`, applied: 'none', engineBuild: null };
  const spec = key === null ? null : specFor(key);
  if (key !== null && !spec) return { ok: false, detail: `Unknown setting '${key}'.`, applied: 'none', engineBuild: null };
  let checked: string | number | null = null;
  if (key !== null && value !== null) {
    const result = validateSettingInput(key, value);
    if (!result.ok) return { ok: false, detail: result.error, applied: 'none', engineBuild: null };
    checked = result.value;
  }
  if (key === 'reasoning-budget' && typeof checked === 'number' && checked >= 0 && checked < 32
    && isPlain(thinking) && thinking.zeroLimit === false) {
    return { ok: false, detail: 'This model ignores a thinking limit below 32 tokens, so it was not saved.', applied: 'none', engineBuild: null };
  }
  const version = await deps.readEngineVersion();
  if (version === null) {
    return { ok: false, detail: 'The AI engine is not installed, so the setting was not saved. Install it on the Engine page.', applied: 'none', engineBuild: null };
  }
  const build = parseEngineBuild(version);
  if (build === null) {
    return { ok: false, detail: 'The engine version could not be read, so the setting was not saved. See Logs.', applied: 'none', engineBuild: null };
  }
  if (spec && build < spec.minBuild) {
    return { ok: false, detail: `This engine is too old for ${spec.label}; update the engine on the Engine page.`, applied: 'none', engineBuild: build };
  }
  let written: OverrideWrite;
  try {
    written = writeRecipeOverrides(deps.repoRoot, recipeId, key, checked);
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error), applied: 'none', engineBuild: build };
  }
  if (written === 'unchanged') {
    if (key === null) return { ok: true, detail: `All settings for ${recipeId} are already at the recommendations.`, applied: 'none', engineBuild: build };
    return { ok: true, detail: `${spec?.label ?? key} is already ${formatValue(checked as string | number)} for ${recipeId}.`, applied: 'none', engineBuild: build };
  }
  const rewritten = await deps.rewritePresets();
  if (!rewritten.ok) {
    return { ok: true, detail: `Saved, but the presets file was not rewritten (${rewritten.detail}). See Logs.`, applied: 'none', engineBuild: build };
  }
  const models = await deps.routerModels();
  const state = models?.find((m) => m.id === recipeId)?.state ?? null;
  let suffix = ` The router reloaded the presets file; it applies when ${recipeId} loads.`;
  let applied: 'model' | 'presets' = 'presets';
  if (state === 'loaded') {
    const reloaded = await deps.reloadModel(recipeId);
    applied = reloaded ? 'model' : 'presets';
    suffix = reloaded
      ? ' The model reloaded with the new setting.'
      : ' The running model did not reload, so it applies the next time the model loads.';
  }
  let head: string;
  if (key === null) head = `All settings for ${recipeId} are back to the recommendations.`;
  else if (value === null) head = `Reset ${spec?.label ?? key} to ${recommendedText(preset, key).toLowerCase()} for ${recipeId}.`;
  else if (key === 'reasoning' && checked === 'off' && isPlain(thinking) && thinking.off === 'budget') {
    head = `Saved Thinking = off for ${recipeId}: thinking ends at once, reasoning stays on with a 0-token limit.`;
  } else head = `Saved ${spec?.label ?? key} = ${formatValue(checked as string | number)} for ${recipeId}.`;
  if (key === 'ctx-size') head += ' If this model is registered in GitHub Copilot, register it again so its prompt cap follows the new context size.';
  return { ok: true, detail: `${head}${suffix}`, applied, engineBuild: build };
}
