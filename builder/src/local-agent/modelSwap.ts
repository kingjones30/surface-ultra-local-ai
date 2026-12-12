// Loading plan for two models on one PC: keep both loaded when they fit together,
// unload one before loading the other when they do not, so a 32 GB PC never tries
// to hold both. Uses the builder-side fit mirror (fit.ts).
import { memoryAt } from './fit.js';
import type { BuilderRecord } from '../settings.js';

export interface SwapRecipe {
  memoryGB: number;
  preset?: Record<string, unknown>;
  fitGB?: Record<string, number | undefined>;
  builder?: BuilderRecord;
}

/** The context the builder model runs at: its measured minCtx, else its catalog context. */
export function builderContext(recipe: SwapRecipe): number {
  const min = recipe.builder?.minCtx;
  if (typeof min === 'number' && Number.isInteger(min) && min > 0) return min;
  const raw = recipe.preset?.['ctx-size'];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 32768;
}

/** GPU memory (GB) the recipe needs at the context it will run at, or null when unknown. */
export function needAt(recipe: SwapRecipe, context: number): number | null {
  return memoryAt(recipe, context);
}

/** True when builder + target fit in the budget together: keep both loaded, no swaps. */
export function fitsTogether(builderNeedGB: number | null, targetNeedGB: number | null, budgetGB: number | null): boolean {
  if (builderNeedGB === null || targetNeedGB === null || budgetGB === null) return false;
  return builderNeedGB + targetNeedGB <= budgetGB;
}

/** Unload one model before loading the other (`POST /models/unload` on the router). Never throws. */
export async function unloadModel(
  fetchImpl: typeof fetch,
  routerBase: string,
  recipe: string,
  timeoutMs = 30_000,
): Promise<{ ok: boolean; detail: string }> {
  const base = routerBase.replace(/\/+$/, '');
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${base}/models/unload`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: recipe }),
        signal: ctrl.signal,
      });
      if (res.ok) return { ok: true, detail: `${recipe} unloaded.` };
      return { ok: false, detail: `POST /models/unload returned HTTP ${res.status}.` };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}
