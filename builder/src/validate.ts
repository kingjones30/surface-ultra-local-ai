// Preset changes the agent is allowed to make. Keys and ranges come from ALLOWED_PRESET_KEYS.
// ctx-size also cannot exceed the recipe's catalog ctx-size. spec-type values that name a draft
// model are allowed only when that recipe has a draft file.
import { ALLOWED_PRESET_KEYS, type PresetKey } from './types.js';
import type { CatalogRecipe } from './settings.js';

export class PresetValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PresetValidationError';
  }
}

/** True when a spec-type value needs a draft model file (draft-mtp, draft-dflash, and combinations). */
export function specTypeNeedsDraftModel(value: string): boolean {
  return value.split(',').some((part) => part.trim().startsWith('draft'));
}

function catalogCtxSize(recipe: CatalogRecipe): number | null {
  const raw = recipe.preset['ctx-size'];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
  return null;
}

function isPresetKey(key: string): key is PresetKey {
  return Object.hasOwn(ALLOWED_PRESET_KEYS, key);
}

/**
 * Returns the value to store, or throws PresetValidationError.
 * Integers must be JSON numbers. Enums must match the allowed value exactly.
 */
export function validatePresetValue(recipe: CatalogRecipe, key: string, value: unknown): string | number {
  if (!isPresetKey(key)) {
    const allowed = Object.keys(ALLOWED_PRESET_KEYS).join(', ');
    throw new PresetValidationError(`Unknown preset key '${key}'. Allowed keys: ${allowed}.`);
  }
  const rule = ALLOWED_PRESET_KEYS[key];
  if (rule.kind === 'int') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < rule.min || value > rule.max) {
      throw new PresetValidationError(`${key} must be an integer from ${rule.min} to ${rule.max}.`);
    }
  } else {
    const allowed = rule.values as readonly (string | number)[];
    const matches = (typeof value === 'string' || typeof value === 'number') && allowed.some((item) => item === value);
    if (!matches) {
      throw new PresetValidationError(`${key} must be one of: ${allowed.join(', ')}.`);
    }
  }

  if (key === 'ctx-size') {
    const cap = catalogCtxSize(recipe);
    if (cap !== null && (value as number) > cap) {
      throw new PresetValidationError(
        `ctx-size ${String(value)} exceeds the catalog ctx-size ${cap} for recipe ${recipe.id}.`,
      );
    }
  }

  if (key === 'spec-type' && typeof value === 'string' && specTypeNeedsDraftModel(value)) {
    const hasDraft = recipe.files.some((file) => file.role === 'draft');
    if (!hasDraft) {
      throw new PresetValidationError(
        `spec-type '${value}' needs a draft model, and recipe ${recipe.id} has no draft file.`,
      );
    }
  }

  return value as string | number;
}
