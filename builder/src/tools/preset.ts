// get_preset reads the catalog preset and config/overrides.json.
// set_preset_value checks the value, journals the whole overrides file, then writes
// { "<recipe>": { "<key>": value } }.
import fs from 'node:fs';
import path from 'node:path';
import { appendEntry, fileSnapshot, markResult, writeFileAtomic } from '../journal.js';
import { getRecipe, loadSettings, type CatalogRecipe, type Settings } from '../settings.js';
import { PresetValidationError, validatePresetValue } from '../validate.js';

function isPlain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function readOverrides(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new PresetValidationError('config/overrides.json is not valid JSON, so nothing was changed.');
  }
  if (!isPlain(value)) throw new PresetValidationError('config/overrides.json must be a JSON object, so nothing was changed.');
  return value;
}

function writeText(file: string, text: string): void {
  writeFileAtomic(file, text);
}

function formatValue(value: string | number): string {
  return typeof value === 'string' ? value : String(value);
}

export function getPreset(recipeId: string): { catalog: Record<string, unknown>; overrides: Record<string, unknown> } {
  const settings = loadSettings();
  const recipe = getRecipe(recipeId, settings);
  const all = readOverrides(settings.overridesPath);
  const overrides = all[recipeId];
  return {
    catalog: { ...recipe.preset },
    overrides: isPlain(overrides) ? { ...overrides } : {},
  };
}

export function setPresetValue(recipeId: string, key: string, value: unknown): { ok: true; detail: string } {
  const settings = loadSettings();
  const recipe = getRecipe(recipeId, settings);
  const checked = validatePresetValue(recipe, key, value);
  const file = path.resolve(settings.overridesPath);
  const current = readOverrides(file);
  const recipeValues = current[recipeId];
  if (recipeValues !== undefined && !isPlain(recipeValues)) {
    throw new PresetValidationError(`config/overrides.json entry for ${recipeId} must be an object, so nothing was changed.`);
  }
  const nextRecipe: Record<string, unknown> = { ...(recipeValues ?? {}) };
  if (Object.is(nextRecipe[key], checked)) {
    return { ok: true, detail: `${key} is already ${formatValue(checked)} for ${recipeId}.` };
  }
  const entry = appendEntry('set_preset_value', { recipe: recipeId, key, value: checked }, [fileSnapshot(file)]);
  try {
    nextRecipe[key] = checked;
    const next = { ...current, [recipeId]: nextRecipe };
    writeText(file, JSON.stringify(next, null, 2) + '\n');
    markResult(entry.n, 'ok');
    return { ok: true, detail: `Saved ${key} = ${formatValue(checked)} for ${recipeId}.` };
  } catch (err) {
    markResult(entry.n, 'error');
    throw err;
  }
}

export function parseIni(text: string): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {};
  let current = '';
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const header = /^\[(.+)\]$/.exec(trimmed);
    if (header) {
      current = header[1];
      sections[current] ??= {};
      continue;
    }
    const eq = trimmed.indexOf('=');
    if (eq < 0 || !current) continue;
    sections[current][trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return sections;
}

function sameIniValue(ini: string, value: unknown): boolean {
  const text = ini.trim();
  if (typeof value === 'number') {
    const n = Number(text);
    return Number.isFinite(n) && n === value;
  }
  if (typeof value === 'boolean') return text.toLowerCase() === (value ? 'true' : 'false');
  return text === String(value);
}

/**
 * Entries the presets writer emits for one recipe: the catalog preset first, then
 * overrides replacing the same key or appending new ones. When the effective reasoning
 * is off, reasoning-effort is left out: the engine answers HTTP 500 to thinking off
 * next to an effort. A recipe whose catalog thinking block says off "budget" cannot
 * switch thinking off at all: reasoning stays on, thinking ends at once with a zero
 * token limit, and the effort is dropped. A recipe whose thinking block says
 * zeroLimit false never gets reasoning-budget 0: a zero limit breaks or does nothing
 * there (an override of 0 becomes no limit). Mirrors Get-RecipePresetEntries in
 * scripts/common.ps1.
 */
export function effectivePresetEntries(
  catalogPreset: Record<string, unknown>,
  overrides: Record<string, unknown>,
  thinking?: { off?: unknown; zeroLimit?: unknown },
): [string, unknown][] {
  const entries: [string, unknown][] = [];
  const written = new Set<string>();
  for (const [name, value] of Object.entries(catalogPreset)) {
    // A null override means "no override", as in Get-RecipePresetEntries: the catalog value stays.
    const ov = overrides[name];
    entries.push([name, ov === null || ov === undefined ? value : ov]);
    written.add(name);
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (written.has(name) || value === null || value === undefined) continue;
    entries.push([name, value]);
  }
  // A recipe whose thinking block says zeroLimit false never gets reasoning-budget 0:
  // an override of 0 becomes no limit. Applied last, so no path below can re-add one.
  const dropZero = (list: [string, unknown][]): [string, unknown][] =>
    thinking?.zeroLimit === false
      ? list.filter(([name, value]) => !(name === 'reasoning-budget' && value === 0))
      : list;
  const reasoning = entries.find(([name]) => name === 'reasoning')?.[1];
  if (reasoning === 'off') {
    if (thinking?.off === 'budget') {
      const kept = entries.filter(([name]) => name !== 'reasoning-effort' && name !== 'reasoning' && name !== 'reasoning-budget');
      kept.push(['reasoning', 'on'], ['reasoning-budget', 0]);
      return dropZero(kept);
    }
    return dropZero(entries.filter(([name]) => name !== 'reasoning-effort'));
  }
  return dropZero(entries);
}

/** True when overrides.json is not already reflected in config/local-models.ini. */
export function overridesDifferFromIni(settings: Settings = loadSettings()): boolean {
  if (!fs.existsSync(settings.overridesPath)) return false;
  let overrides: Record<string, unknown>;
  try {
    overrides = readOverrides(settings.overridesPath);
  } catch {
    return true;
  }
  const recipeIds = Object.keys(overrides);
  if (recipeIds.length === 0) return false;
  const iniPath = path.join(settings.configDir, 'local-models.ini');
  if (!fs.existsSync(iniPath)) return true;
  const sections = parseIni(fs.readFileSync(iniPath, 'utf8'));
  for (const recipeId of recipeIds) {
    const values = overrides[recipeId];
    if (!isPlain(values)) return true;
    let catalogPreset: Record<string, unknown>;
    let thinking: { off?: unknown } | undefined;
    try {
      const recipe = getRecipe(recipeId, settings);
      catalogPreset = recipe.preset as Record<string, unknown>;
      thinking = recipe.thinking;
    } catch {
      return true;
    }
    const expected = new Map(effectivePresetEntries(catalogPreset, values, thinking));
    const section = sections[recipeId] ?? {};
    for (const key of Object.keys(values)) {
      // The writer leaves this out (an effort next to thinking off): not a difference.
      if (!expected.has(key)) continue;
      const value = expected.get(key);
      if (value === null || value === undefined) continue;
      if (!(key in section) || !sameIniValue(section[key], value)) return true;
    }
    // The writer never emits an effort next to thinking off, so one in the file is stale.
    if (!expected.has('reasoning-effort') && 'reasoning-effort' in section) return true;
  }
  return false;
}

/**
 * One plain sentence for a gate detail when the recipe's saved settings differ from
 * the catalog recommendation, so a failure reads as the user's tuning, not a broken
 * model (e.g. "your settings differ: temp 1.4"). Null when nothing differs. User keys
 * the agent may never set (reasoning, temp, ctx-size, ...) are read here but never
 * added to ALLOWED_PRESET_KEYS.
 */
export function userSettingsNote(recipeId: string): string | null {
  let recipe: CatalogRecipe;
  try {
    recipe = getRecipe(recipeId, loadSettings());
  } catch {
    return null;
  }
  let overrides: Record<string, unknown>;
  try {
    const all = readOverrides(loadSettings().overridesPath);
    const entry = all[recipeId];
    if (entry === undefined) return null;
    if (!isPlain(entry)) return null;
    overrides = entry;
  } catch {
    return null;
  }
  const changed = Object.entries(overrides).filter(
    ([key, value]) => value !== null && value !== undefined && !Object.is(recipe.preset[key], value),
  );
  if (changed.length === 0) return null;
  const [key, value] = changed[0];
  const text = typeof value === 'string' ? value : String(value);
  const extra = changed.length > 1 ? ` (and ${changed.length - 1} more)` : '';
  return `your settings differ: ${key} ${text}${extra}`;
}
