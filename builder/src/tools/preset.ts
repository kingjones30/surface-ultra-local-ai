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
    const section = sections[recipeId] ?? {};
    for (const [key, value] of Object.entries(values)) {
      if (value === null || value === undefined) continue;
      if (!(key in section) || !sameIniValue(section[key], value)) return true;
    }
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
