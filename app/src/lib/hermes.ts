import { recipeFit, type FitRecipe, type GpuBudget } from './fit';

/** electron/features/hermes: what `hermes:status` returns. */
export interface HermesProvider { baseUrl: string | null; defaultModel: string | null; models: string[] }
export interface HermesDefault { provider: string | null; model: string | null }
export interface HermesStatus {
  installed: boolean;
  provider: HermesProvider | null;
  hermesDefault: HermesDefault;
  matchesRouter: boolean;
  error: string | null;
}

export const HERMES_SCRIPT = 'Add-Hermes-Provider.ps1';
export const HERMES_PROVIDER_REF = 'custom:super-ultra';
/** Hermes refuses to start a session on a model with less context than this (scripts\Add-Hermes-Provider.ps1). */
export const HERMES_MIN_CONTEXT = 64000;

export function hermesDefaultIsOurs(status: HermesStatus | null): boolean {
  return status?.hermesDefault.provider === HERMES_PROVIDER_REF && !!status.hermesDefault.model;
}

export interface HermesModelPlan {
  usable: { id: string; title: string; context: number }[];
  leftOut: { id: string; title: string; reason: 'too-big' | 'too-short'; context: number }[];
}

/**
 * The downloaded models Hermes can use on this PC: the router serves them at their fitted context, and Hermes needs
 * at least 64K. The script applies the same rule (and also skips iced models); this is the preview the page shows.
 */
export function hermesModelPlan<R extends FitRecipe & { id: string; title: string }>(downloaded: readonly R[], budget: GpuBudget | null): HermesModelPlan {
  const plan: HermesModelPlan = { usable: [], leftOut: [] };
  for (const recipe of downloaded) {
    const fit = recipeFit(recipe, budget);
    if (fit.status === 'too-big') { plan.leftOut.push({ id: recipe.id, title: recipe.title, reason: 'too-big', context: 0 }); continue; }
    if (fit.context < HERMES_MIN_CONTEXT) { plan.leftOut.push({ id: recipe.id, title: recipe.title, reason: 'too-short', context: fit.context }); continue; }
    plan.usable.push({ id: recipe.id, title: recipe.title, context: fit.context });
  }
  return plan;
}

/** Script arguments: make `defaultId` Hermes' default model too, or leave Hermes' choice alone. */
export function hermesPublishArgs(defaultId: string | null | undefined): string[] {
  return defaultId && /^[\w.-]+$/.test(defaultId) ? ['-Default', defaultId] : [];
}

const KEEP_KEY = 'su.hermes.keepUpdated';
const PUBLISHED_KEY = 'su.hermes.publishedFor';

/** The user asked Super Ultra to publish again when the downloaded models change. */
export function readKeepHermesUpdated(): boolean {
  try { return localStorage.getItem(KEEP_KEY) === '1'; } catch { return false; }
}
export function saveKeepHermesUpdated(on: boolean): void {
  try { if (on) localStorage.setItem(KEEP_KEY, '1'); else localStorage.removeItem(KEEP_KEY); } catch { /* convenience only */ }
}

/** The downloaded model ids at the last successful publish, as one sorted key. */
export function downloadedKey(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(',');
}
export function readPublishedFor(): string | null {
  try { return localStorage.getItem(PUBLISHED_KEY); } catch { return null; }
}
export function savePublishedFor(key: string | null): void {
  try { if (key === null) localStorage.removeItem(PUBLISHED_KEY); else localStorage.setItem(PUBLISHED_KEY, key); } catch { /* convenience only */ }
}

/** Publish again only when the user opted in, published before, and the downloaded models changed since. */
export function hermesNeedsRepublish(keep: boolean, lastKey: string | null, currentKey: string): boolean {
  return keep && lastKey !== null && currentKey !== '' && lastKey !== currentKey;
}
