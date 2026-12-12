// "Recommended for this PC": among recipes that fit this PC's model budget at the
// builder's minCtx, agent-verified first, then guided-verified, by score.
//
// A recipe is verified only when Jay fills its catalog `builder` record from measured
// `builder-eval` runs. Unmeasured recipes are never recommended; the UI says so.
import { recipeFit, type GpuBudget } from './fit.js';
import { builderContext } from './modelSwap.js';
import type { BuilderRecord } from '../settings.js';

export interface RecommendInput {
  id: string;
  memoryGB: number;
  preset?: Record<string, unknown>;
  fitGB?: Record<string, number | undefined>;
  editionOf?: string;
  builder?: BuilderRecord;
}

export interface Recommended {
  id: string;
  mode: 'agent' | 'guided';
  score: string;
  ratio: number;
  context: number;
  needGB: number;
}

/** "11 of 12" -> 11/12. Null when the score is missing or malformed. */
export function scoreRatio(score: string | undefined): number | null {
  const match = /^\s*(\d+)\s+of\s+(\d+)\s*$/.exec(score ?? '');
  if (!match) return null;
  const got = Number(match[1]);
  const total = Number(match[2]);
  if (!(total > 0) || got < 0 || got > total) return null;
  return got / total;
}

function entryScore(builder: BuilderRecord | undefined): { mode: 'agent' | 'guided'; score: string; ratio: number } | null {
  const agent = scoreRatio(builder?.agent?.score);
  if (agent !== null) return { mode: 'agent', score: builder?.agent?.score?.trim() ?? '', ratio: agent };
  const guided = scoreRatio(builder?.guided?.score);
  if (guided !== null) return { mode: 'guided', score: builder?.guided?.score?.trim() ?? '', ratio: guided };
  return null;
}

/**
 * Rank measured builders that fit the budget at their builder context. Editions are
 * shown only where their full recipe does not fit at full context (same rule as fit).
 * Everything measured-but-unfitting or unmeasured is left out for the caller to label.
 */
export function recommendBuilders(recipes: RecommendInput[], budget: GpuBudget | null): Recommended[] {
  if (!budget) return [];
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const out: Recommended[] = [];
  for (const recipe of recipes) {
    const scored = entryScore(recipe.builder);
    if (!scored) continue;
    if (recipe.editionOf) {
      const full = byId.get(recipe.editionOf);
      if (full && recipeFit(full, budget).status === 'full') continue;
    }
    const context = builderContext(recipe);
    const fit = recipeFit({ ...recipe, preset: { ...(recipe.preset ?? {}), 'ctx-size': context } }, budget);
    if (fit.status === 'too-big' || fit.status === 'unknown' || fit.needGB === null) continue;
    out.push({ id: recipe.id, mode: scored.mode, score: scored.score, ratio: scored.ratio, context: fit.context, needGB: fit.needGB });
  }
  // Agent-verified first, then guided-verified, each by score ratio, then by id.
  out.sort((a, b) => (a.mode === b.mode ? (b.ratio - a.ratio || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : a.mode === 'agent' ? -1 : 1));
  return out;
}
