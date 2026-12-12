import { describe, expect, it } from 'vitest';
import { alwaysPick1Score, deranged, evalScenarios, EVAL_SHUFFLE_SEED, shuffled } from '../src/local-agent/evalScenarios.js';
import { matchFixes } from '../src/local-agent/fixes.js';

const RECIPE = 'gemma-4-26b-a4b-fast';

describe('guided eval scenarios', () => {
  it('covers at least one scenario per fixes row', () => {
    const scenarios = evalScenarios(RECIPE);
    expect(scenarios.length).toBeGreaterThanOrEqual(12);
    const ids = new Set(scenarios.map((s) => s.id));
    for (const id of ['removed-file', 'dropped-connection', 'stale-router', 'memory-fit', 'load-oom', 'load-draft', 'prompt-cache', 'vision-misread', 'speed-slow', 'quality-toolcall', 'copilot-register']) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('matches every scenario to its expected table fix', () => {
    for (const scenario of evalScenarios(RECIPE)) {
      const matched = matchFixes(scenario.report, scenario.tried);
      expect(matched.fixes[0]?.id, scenario.id).toBe(scenario.expectFix);
    }
  });

  it('quotes real gate and tool texts', () => {
    const texts = evalScenarios(RECIPE).map((s) => s.report.gates[0].detail);
    expect(texts.some((t) => t.includes('older copy of that file'))).toBe(true);
    expect(texts.some((t) => t.includes('no data arrived'))).toBe(true);
    expect(texts.some((t) => t.includes('did not contain HERON 6274'))).toBe(true);
    expect(texts.some((t) => t.includes('Leaving out'))).toBe(true);
  });

  it('deranges multi-item menus so item 1 is wrong, deterministically', () => {
    const scenarios = evalScenarios(RECIPE);
    scenarios.forEach((scenario, index) => {
      const matched = matchFixes(scenario.report, scenario.tried);
      const shown = deranged(matched.fixes.slice(0, 4), EVAL_SHUFFLE_SEED + index);
      expect(shown.map((f) => f.id).sort()).toEqual(matched.fixes.slice(0, 4).map((f) => f.id).sort());
      if (shown.length > 1) expect(shown[0].id, scenario.id).not.toBe(scenario.expectFix);
    });
    // Same seed, same order.
    expect(shuffled([1, 2, 3, 4, 5], EVAL_SHUFFLE_SEED)).toEqual(shuffled([1, 2, 3, 4, 5], EVAL_SHUFFLE_SEED));
  });

  it('keeps the always-pick-1 baseline low', () => {
    const baseline = alwaysPick1Score(RECIPE);
    expect(baseline.total).toBeGreaterThanOrEqual(12);
    expect(baseline.hits / baseline.total, `${baseline.hits} of ${baseline.total}`).toBeLessThan(0.5);
  });
});
