import { describe, expect, it } from 'vitest';
import { gpuBudget, memoryAt, recipeContext, recipeFit } from '../src/local-agent/fit.js';
import { builderContext, fitsTogether, needAt } from '../src/local-agent/modelSwap.js';
import { bestBuilderMode, recommendBuilders, scoreRatio } from '../src/local-agent/recommend.js';

describe('builder fit mirror', () => {
  it('matches the 64 GB test PC (40,960 MiB dedicated, 24.4 GB seen by Windows)', () => {
    const b = gpuBudget('40960 MiB', 24.4)!;
    expect(b.dedicatedGB).toBe(42.9);
    expect(b.sharedGB).toBe(12.2);
    expect(b.budgetGB).toBe(52.1);
  });

  it('interpolates memory between measured contexts', () => {
    const recipe = { memoryGB: 28, preset: { 'ctx-size': 262144 }, fitGB: { '32768': 20, '262144': 30 } };
    expect(recipeContext(recipe)).toBe(262144);
    expect(memoryAt(recipe, 32768)).toBe(20);
    expect(memoryAt(recipe, 131072)).toBe(24.3);
  });

  it('keeps the full context when it fits and steps down when it does not', () => {
    const recipe = { memoryGB: 28, preset: { 'ctx-size': 262144 }, fitGB: { '32768': 20, '262144': 30 } };
    const budget = (budgetGB: number) => ({ dedicatedGB: 0, sharedGB: 0, usableGB: budgetGB + 3, budgetGB });
    expect(recipeFit(recipe, budget(40)).status).toBe('full');
    expect(recipeFit(recipe, budget(19)).status).toBe('too-big');
  });

  it('runs the builder at the measured minCtx, else the catalog context', () => {
    expect(builderContext({ memoryGB: 27, preset: { 'ctx-size': 262144 }, builder: { minCtx: 32768 } })).toBe(32768);
    expect(builderContext({ memoryGB: 27, preset: { 'ctx-size': 131072 } })).toBe(131072);
    expect(needAt({ memoryGB: 27, preset: { 'ctx-size': 262144 }, fitGB: { '32768': 20, '262144': 30 } }, 32768)).toBe(20);
  });

  it('keeps both models loaded when they fit together', () => {
    expect(fitsTogether(10, 20, 52.1)).toBe(true);
    expect(fitsTogether(20.4, 18.1, 21)).toBe(false);
    expect(fitsTogether(null, 20, 52.1)).toBe(false);
  });
});

describe('recommended builders', () => {
  const mk = (id: string, builder?: { guided?: { score: string }; agent?: { score: string }; minCtx?: number }, fitGB: Record<string, number> = { '32768': 20, '262144': 30 }) => ({
    id,
    memoryGB: 28,
    preset: { 'ctx-size': 262144 },
    fitGB,
    builder,
  });

  it('parses "11 of 12" scores and rejects the rest', () => {
    expect(scoreRatio('11 of 12')).toBeCloseTo(11 / 12);
    expect(scoreRatio(' 9 of 16 ')).toBeCloseTo(9 / 16);
    expect(scoreRatio(undefined)).toBeNull();
    expect(scoreRatio('good')).toBeNull();
    expect(scoreRatio('13 of 12')).toBeNull();
  });

  it('ranks by the best measured score, each recipe in its better mode', () => {
    const budget = gpuBudget('40960 MiB', 24.4)!;
    const out = recommendBuilders([
      mk('guided-high', { guided: { score: '12 of 12' } }),
      mk('agent-low', { agent: { score: '6 of 12' } }),
      mk('both-guided-wins', { guided: { score: '10 of 12' }, agent: { score: '8 of 12' } }),
      mk('both-tie', { guided: { score: '9 of 12' }, agent: { score: '9 of 12' } }),
      mk('plain'),
    ], budget);
    expect(out.map((r) => r.id)).toEqual(['guided-high', 'both-guided-wins', 'both-tie', 'agent-low']);
    expect(out.map((r) => r.mode)).toEqual(['guided', 'guided', 'agent', 'agent']);
    expect(bestBuilderMode({ guided: { score: '19 of 23' }, agent: { score: '20 of 23' } })?.mode).toBe('agent');
    expect(bestBuilderMode({ guided: { score: '19 of 23' }, agent: { score: '17 of 23' } })?.mode).toBe('guided');
    expect(bestBuilderMode({ agent: { score: 'not measured' } })).toBeNull();
  });

  it('leaves out unmeasured recipes and ones that do not fit at minCtx', () => {
    const budget = gpuBudget('40960 MiB', 24.4)!;
    const out = recommendBuilders([
      mk('fits', { guided: { score: '10 of 12' }, minCtx: 32768 }),
      mk('too-big', { guided: { score: '12 of 12' }, minCtx: 32768 }, { '32768': 60, '262144': 70 }),
      mk('unmeasured', undefined),
    ], budget);
    expect(out.map((r) => r.id)).toEqual(['fits']);
    expect(out[0].context).toBe(32768);
  });

  it('shows an edition only where its full recipe does not fit at full context', () => {
    const budget = gpuBudget('40960 MiB', 24.4)!;
    const full = mk('full-35b', { agent: { score: '10 of 12' } });
    const edition = { ...mk('full-35b-32gb', { agent: { score: '11 of 12' } }), editionOf: 'full-35b' };
    // On the 64 GB PC the full recipe fits, so the edition is hidden.
    expect(recommendBuilders([full, edition], budget).map((r) => r.id)).toEqual(['full-35b']);
  });
});
