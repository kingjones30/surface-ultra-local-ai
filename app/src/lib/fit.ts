// Which recipes fit this PC's memory, and at what context. Mirrors Get-GpuMemoryBudget / Get-RecipeFit in
// scripts/common.ps1, which size the router's presets the same way.
//
// RTX Spark PCs share one pool of memory between the CPU and the GPU. Windows reports a fixed carve-out as dedicated GPU
// memory (nvidia-smi memory.total) and also lets the GPU use shared system memory; NVIDIA's RTX Spark porting guide sets
// the shared size to the memory left after the carve-out minus 16 GB, clamped to 50-80% of it. A model may use the two
// together minus what the desktop holds.

export const FIT_RESERVE_GB = 3;
export const FIT_CONTEXTS = [262144, 131072, 65536, 32768];

export interface GpuBudget { dedicatedGB: number; sharedGB: number; usableGB: number; budgetGB: number }
export type FitStatus = 'full' | 'reduced' | 'too-big' | 'unknown';
export interface RecipeFit { status: FitStatus; context: number; needGB: number | null }

export interface FitRecipe { memoryGB: number; preset?: Record<string, unknown>; fitGB?: Record<string, number | undefined> }

const r1 = (n: number) => Math.round(n * 10) / 10;

/** gpuMem: nvidia-smi's memory.total text ("40960 MiB"); osMemGB: the memory Windows sees, in GB (10^9 bytes). */
export function gpuBudget(gpuMem: string | null | undefined, osMemGB: number | null | undefined): GpuBudget | null {
  const match = /([\d][\d,]*(?:\.\d+)?)\s*MiB/i.exec(gpuMem ?? '');
  if (!match || typeof osMemGB !== 'number' || !(osMemGB > 0)) return null;
  const mib = Number(match[1].replace(/,/g, ''));
  if (!(mib > 0)) return null;
  const dedicated = (mib * 1048576) / 1e9;
  const shared = Math.min(Math.max(osMemGB - 16, 0.5 * osMemGB), 0.8 * osMemGB);
  const usable = dedicated + shared;
  return { dedicatedGB: r1(dedicated), sharedGB: r1(shared), usableGB: r1(usable), budgetGB: r1(usable - FIT_RESERVE_GB) };
}

export function recipeContext(recipe: FitRecipe): number {
  const raw = recipe.preset?.['ctx-size'];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** GPU memory (GB) at a context: straight line between the measured fitGB points; else memoryGB at the catalog context. */
export function memoryAt(recipe: FitRecipe, context: number): number | null {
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

/** The largest context (the catalog's, or 128K, 64K, 32K below it) that fits the budget. */
export function recipeFit(recipe: FitRecipe, budget: GpuBudget | null): RecipeFit {
  const full = recipeContext(recipe);
  if (!budget || full <= 0) return { status: 'unknown', context: full, needGB: null };
  let last: number | null = null;
  for (const ctx of [full, ...FIT_CONTEXTS.filter((c) => c < full)]) {
    const need = memoryAt(recipe, ctx);
    if (need === null) continue;
    if (need <= budget.budgetGB) return { status: ctx === full ? 'full' : 'reduced', context: ctx, needGB: need };
    last = need;
  }
  return last === null ? { status: 'unknown', context: full, needGB: null } : { status: 'too-big', context: 0, needGB: last };
}

/** "Fits this PC": the recipe fits, and it is not a smaller edition (editionOf = the full recipe's id) of a recipe that
 *  already fits here at its full context; editions are for PCs where the full recipe does not. */
export function fitsThisPc<R extends FitRecipe & { editionOf?: string }>(recipe: R, fullOf: (id: string) => R | undefined, budget: GpuBudget | null): boolean {
  if (recipeFit(recipe, budget).status === 'too-big') return false;
  const full = recipe.editionOf ? fullOf(recipe.editionOf) : undefined;
  return !(full && recipeFit(full, budget).status === 'full');
}

// ---------------------------------------------------------------------------------------------------------------
// Recommended builders: measured `builder` records only. Unmeasured recipes say "not measured yet".
// ---------------------------------------------------------------------------------------------------------------

export interface BuilderScoreMark { score: string; measuredAt?: string; engine?: string }
export interface BuilderMarkLike { guided?: BuilderScoreMark; agent?: BuilderScoreMark; minCtx?: number }

export interface BuilderRecommendInput extends FitRecipe {
  id: string;
  editionOf?: string;
  builder?: BuilderMarkLike;
}

export interface BuilderRecommended {
  id: string;
  mode: 'agent' | 'guided';
  score: string;
  ratio: number;
  context: number;
  needGB: number;
}

/** "11 of 12" -> 11/12. Null when the score is missing or malformed. */
export function builderScoreRatio(score: string | undefined): number | null {
  const match = /^\s*(\d+)\s+of\s+(\d+)\s*$/.exec(score ?? '');
  if (!match) return null;
  const got = Number(match[1]);
  const total = Number(match[2]);
  if (!(total > 0) || got < 0 || got > total) return null;
  return got / total;
}

/** The context the builder model runs at: its measured minCtx, else its catalog context. */
export function builderRunContext(recipe: FitRecipe & { builder?: BuilderMarkLike }): number {
  const min = recipe.builder?.minCtx;
  if (typeof min === 'number' && Number.isInteger(min) && min > 0) return min;
  return recipeContext(recipe);
}

/**
 * Rank measured builders that fit the budget at their builder context, best measured
 * score first, each recipe in its better mode (agent on a tie, as auto mode picks).
 * Editions show only where their full recipe does not fit at full context.
 */
export function recommendBuilders(recipes: BuilderRecommendInput[], budget: GpuBudget | null): BuilderRecommended[] {
  if (!budget) return [];
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const out: BuilderRecommended[] = [];
  for (const recipe of recipes) {
    const agent = builderScoreRatio(recipe.builder?.agent?.score);
    const guided = builderScoreRatio(recipe.builder?.guided?.score);
    const scored = agent !== null && (guided === null || agent >= guided)
      ? { mode: 'agent' as const, score: recipe.builder?.agent?.score?.trim() ?? '', ratio: agent }
      : guided !== null
        ? { mode: 'guided' as const, score: recipe.builder?.guided?.score?.trim() ?? '', ratio: guided }
        : null;
    if (!scored) continue;
    if (recipe.editionOf) {
      const full = byId.get(recipe.editionOf);
      if (full && recipeFit(full, budget).status === 'full') continue;
    }
    const context = builderRunContext(recipe);
    const fit = recipeFit({ ...recipe, preset: { ...(recipe.preset ?? {}), 'ctx-size': context } }, budget);
    if (fit.status === 'too-big' || fit.status === 'unknown' || fit.needGB === null) continue;
    out.push({ id: recipe.id, mode: scored.mode, score: scored.score, ratio: scored.ratio, context: fit.context, needGB: fit.needGB });
  }
  out.sort((a, b) => b.ratio - a.ratio || (a.mode === b.mode ? 0 : a.mode === 'agent' ? -1 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

/** The Auto builder for this PC: the top recommended builder, never the recipe being deployed. */
export function autoBuilderPick(recipes: BuilderRecommendInput[], budget: GpuBudget | null, excludeId?: string): BuilderRecommended | null {
  return recommendBuilders(recipes, budget).find((pick) => pick.id !== excludeId) ?? null;
}
