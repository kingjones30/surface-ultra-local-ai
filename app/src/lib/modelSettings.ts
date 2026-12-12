// Model-card settings: what the user may change per recipe, and how each value is
// checked. The card writes config/overrides.json (the same per-recipe shape the
// builder's set_preset_value writes); the main process validates again before saving.
// Every key below is known to the shipped engine (llama-server b12974); a key the
// installed engine does not know must never reach local-models.ini.

import { FIT_CONTEXTS, memoryAt, recipeContext } from './fit';

export const ENGINE_BASE_BUILD = 12974;

export type SettingKind = 'toggle' | 'effort' | 'budget' | 'message' | 'float' | 'int' | 'ctx';

export interface SettingSpec {
  /** Key in config/overrides.json and in local-models.ini. */
  key: string;
  label: string;
  /** One plain line of help shown under the field. */
  help: string;
  kind: SettingKind;
  /** Lowest engine build that knows this key. */
  minBuild: number;
}

export const USER_SETTINGS: SettingSpec[] = [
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

export const USER_SETTING_KEYS = USER_SETTINGS.map((s) => s.key);

const MESSAGE_RE = /^[A-Za-z0-9 .,;:!?()_+-]{1,120}$/;
const EFFORT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;

function isInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n);
}

/**
 * Checks one card value. Returns the value to store, or an error naming the bad
 * value. ctx-size only checks the shape here; the card offers only sizes that fit.
 */
export function validateUserSetting(key: string, value: unknown): { ok: true; value: string | number } | { ok: false; error: string } {
  const show = (v: unknown) => (typeof v === 'string' ? v : String(v));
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

// ---------------------------------------------------------------------------------------------------------------
// Capabilities: what a recipe's template can do with thinking.
// ---------------------------------------------------------------------------------------------------------------

export type ThinkingMode = 'switchable' | 'always' | 'none';

export interface ThinkingCapability {
  mode: ThinkingMode;
  efforts: string[];
  /** Where the answer came from: the catalog, or the model's own template. */
  source: 'catalog' | 'template';
}

interface CatalogThinking {
  toggle?: unknown;
  efforts?: unknown;
}

/** From the catalog's optional thinking field. Null when the catalog says nothing. */
export function capabilityFromCatalog(thinking: unknown): ThinkingCapability | null {
  if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking)) return null;
  const { toggle, efforts } = thinking as CatalogThinking;
  if (typeof toggle !== 'boolean') return null;
  const levels = Array.isArray(efforts) ? efforts.filter((e): e is string => typeof e === 'string' && e.length > 0) : [];
  return { mode: toggle ? 'switchable' : 'always', efforts: levels, source: 'catalog' };
}

/**
 * Whether a zero thinking limit does something on this recipe. True unless the
 * catalog says otherwise (Inkling loops forever on 0, Muse and Nemotron ignore
 * it). Absent, or anything but an explicit false, means true.
 */
export function thinkingZeroLimit(thinking: unknown): boolean {
  if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking)) return true;
  return (thinking as { zeroLimit?: unknown }).zeroLimit !== false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && item.length <= 20 && EFFORT_RE.test(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

function hasToggle(text: string): boolean {
  return text.includes('enable_thinking') || text.includes('reasoning_effort');
}

function hasThinking(text: string): boolean {
  return text.includes('<think') || text.includes('reasoning_content') || text.includes('/think');
}

/**
 * From GET /props?model=<id>: its chat_template_caps (the template's capability map
 * plus reasoning_effort_levels and reasoning_effort_rejected) and chat_template text.
 * reasoning_effort_rejected is an array of level names; an older true rejects every
 * level. Null when the router says nothing usable about thinking.
 */
export function capabilityFromProps(propsJson: unknown): ThinkingCapability | null {
  const props = asRecord(propsJson);
  if (!props) return null;
  const caps = asRecord(props.chat_template_caps);
  const levels = stringList(props.reasoning_effort_levels)
    .concat(caps ? stringList(caps.reasoning_effort_levels) : [])
    .filter((level, i, all) => all.indexOf(level) === i);
  // A template that rejects effort levels cannot switch effort, but may still switch thinking.
  const rejectAll = props.reasoning_effort_rejected === true || caps?.reasoning_effort_rejected === true;
  const rejected = new Set(
    stringList(props.reasoning_effort_rejected).concat(caps ? stringList(caps.reasoning_effort_rejected) : []),
  );
  const efforts = rejectAll ? [] : levels.filter((level) => !rejected.has(level));
  const template = typeof props.chat_template === 'string' ? props.chat_template : '';
  const capsText = caps ? JSON.stringify(caps).toLowerCase() : '';
  const text = `${template}\n${capsText}`.toLowerCase();
  const toggle = hasToggle(text) || levels.length > 0;
  if (toggle) return { mode: 'switchable', efforts, source: 'template' };
  if (hasThinking(text)) return { mode: 'always', efforts: [], source: 'template' };
  return null;
}

/**
 * Which recipe wins: the catalog when it was measured, else what the router reports
 * about the template. A model the router never heard of, or that says nothing about
 * thinking, is treated as never thinking (the field stays hidden).
 */
export function thinkingCapability(recipe: { thinking?: unknown }, propsJson: unknown | undefined): ThinkingCapability {
  const fromCatalog = capabilityFromCatalog(recipe.thinking);
  if (fromCatalog) return fromCatalog;
  if (propsJson !== undefined) {
    const fromTemplate = capabilityFromProps(propsJson);
    if (fromTemplate) return fromTemplate;
  }
  return { mode: 'none', efforts: [], source: 'template' };
}

// ---------------------------------------------------------------------------------------------------------------
// Context sizes the card may offer: the catalog context and the smaller standard
// steps below it, keeping only what fits this PC's GPU memory (fit.ts), never above.
// ---------------------------------------------------------------------------------------------------------------

export function contextOptions(recipe: { preset?: Record<string, unknown>; memoryGB: number; fitGB?: Record<string, number | undefined> }, budgetGB: number | null): number[] {
  const full = recipeContext(recipe);
  if (!(full > 0)) return [];
  const candidates = [full, ...FIT_CONTEXTS.filter((c) => c < full)];
  if (budgetGB === null) return candidates;
  return candidates.filter((ctx) => {
    const need = memoryAt(recipe, ctx);
    return need === null ? ctx === full : need <= budgetGB;
  });
}

/** The value the card shows as recommended: the catalog preset, else the engine default. */
export function recommendedOf(preset: Record<string, unknown> | undefined, key: string): string | number | null {
  const raw = preset?.[key];
  if (typeof raw === 'string' || typeof raw === 'number') return raw;
  return null;
}

export function recommendedLabel(preset: Record<string, unknown> | undefined, key: string): string {
  const raw = recommendedOf(preset, key);
  if (raw === null) {
    if (key === 'reasoning-budget-message') return 'Recommended: none';
    return 'Recommended: engine default';
  }
  if (key === 'reasoning-budget' && raw === -1) return 'Recommended: unlimited';
  return `Recommended: ${raw}`;
}
