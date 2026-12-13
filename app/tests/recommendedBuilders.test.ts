import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { autoBuilderPick, recommendBuilders, type GpuBudget } from '../src/lib/fit';
import { autoDeployer } from '../src/features/models/DeployPanel';
import type { Recipe } from '../src/bridge';

const catalog = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../recipes/catalog.json'), 'utf8')) as { recipes: Recipe[] };
const recipes = catalog.recipes;

/** The measured per-model budgets in docs/which-model-fits.md ("about 21 / 48 / 116 GB"); the ranking reads budgetGB only. */
const measured = (gb: number): GpuBudget => ({ dedicatedGB: 0, sharedGB: 0, usableGB: gb + 3, budgetGB: gb });

const sizes = [
  { label: '32 GB', gb: 21, top: 'ornith-1.5-35b-32gb', topScore: '20 of 23', runner: 'kat-coder-v2.5-dev-32gb', runnerScore: '19 of 23' },
  { label: '64 GB', gb: 48, top: 'kat-coder-v2.5-dev-fast', topScore: '21 of 23', runner: 'nemotron-3.5-lightning-fast', runnerScore: '19 of 23' },
  { label: '128 GB', gb: 116, top: 'kat-coder-v2.5-dev-fast', topScore: '21 of 23', runner: 'nemotron-3.5-lightning-fast', runnerScore: '19 of 23' },
].map((size) => ({ ...size, budget: measured(size.gb) }));

describe('Auto builder pick per Surface size', () => {
  it('picks the top measured builder that fits, with the runner-up next', () => {
    for (const size of sizes) {
      const picks = recommendBuilders(recipes, size.budget);
      expect(picks[0]?.id, size.label).toBe(size.top);
      expect(picks[0]?.score, size.label).toBe(size.topScore);
      expect(picks[1]?.id, size.label).toBe(size.runner);
      expect(picks[1]?.score, size.label).toBe(size.runnerScore);
      expect(autoBuilderPick(recipes, size.budget)?.id, size.label).toBe(size.top);
    }
  });

  it('never picks the recipe being deployed', () => {
    for (const size of sizes) {
      const top = autoBuilderPick(recipes, size.budget);
      expect(top).not.toBeNull();
      const next = autoBuilderPick(recipes, size.budget, top!.id);
      expect(next?.id).toBe(size.runner);
      expect(next?.id).not.toBe(top!.id);
      const target = recipes.find((r) => r.id === top!.id)!;
      expect(autoDeployer(target, recipes, size.budget)?.id).toBe(size.runner);
    }
    expect(autoBuilderPick(recipes, null)).toBeNull();
  });

  it('keeps the doc table in step with the catalog, the same function and the doc\'s measured budgets', () => {
    const doc = fs.readFileSync(path.resolve(__dirname, '../../docs/which-model-fits.md'), 'utf8');
    expect(doc).toContain('## Recommended builder for each Surface size');
    // The table's budgets are the ones the same page states as measured.
    expect(doc).toMatch(/32 GB laptop gives a model about \*\*21 GB\*\*, a 64 GB PC about \*\*48 GB\*\*, a 128 GB PC about \*\*116 GB\*\*/);
    for (const size of sizes) {
      const picks = recommendBuilders(recipes, size.budget);
      const title = (id: string) => recipes.find((r) => r.id === id)?.title;
      const rebuilt = `| ${size.label} | about ${size.gb} GB | ${picks[0].id} (${title(picks[0].id)}) | ${picks[0].score} (${picks[0].mode}) | ${picks[1].id} (${title(picks[1].id)}) | ${picks[1].score} (${picks[1].mode}) |`;
      expect(doc).toContain(rebuilt);
    }
  });
});
