import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { autoBuilderPick, gpuBudget, recommendBuilders } from '../src/lib/fit';
import { autoDeployer } from '../src/features/models/DeployPanel';
import type { Recipe } from '../src/bridge';

const catalog = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../recipes/catalog.json'), 'utf8')) as { recipes: Recipe[] };
const recipes = catalog.recipes;

const sizes = [
  { label: '32 GB', budget: gpuBudget('14336 MiB', 17.2), top: 'ornith-1.5-35b-32gb', topScore: '20 of 23', runner: 'kat-coder-v2.5-dev-32gb', runnerScore: '19 of 23', row: '| 32 GB | about 21 GB | ornith-1.5-35b-32gb (Ornith 1.5 35B fast (32 GB edition)) | 20 of 23 (agent) | kat-coder-v2.5-dev-32gb (KAT-Coder-V2.5-Dev fast (32 GB edition)) | 19 of 23 (agent) |' },
  { label: '64 GB', budget: gpuBudget('40960 MiB', 24.4), top: 'kat-coder-v2.5-dev-fast', topScore: '21 of 23', runner: 'nemotron-3.5-lightning-fast', runnerScore: '19 of 23', row: '| 64 GB | about 52 GB | kat-coder-v2.5-dev-fast (KAT-Coder-V2.5-Dev fast) | 21 of 23 (guided) | nemotron-3.5-lightning-fast (Nemotron 3.5 Lightning fast) | 19 of 23 (guided) |' },
  { label: '128 GB', budget: gpuBudget('63488 MiB', 70), top: 'kat-coder-v2.5-dev-fast', topScore: '21 of 23', runner: 'nemotron-3.5-lightning-fast', runnerScore: '19 of 23', row: '| 128 GB | about 116 GB | kat-coder-v2.5-dev-fast (KAT-Coder-V2.5-Dev fast) | 21 of 23 (guided) | nemotron-3.5-lightning-fast (Nemotron 3.5 Lightning fast) | 19 of 23 (guided) |' },
] as const;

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

  it('keeps the doc table in step with the catalog and the same function', () => {
    const doc = fs.readFileSync(path.resolve(__dirname, '../../docs/which-model-fits.md'), 'utf8');
    expect(doc).toContain('## Recommended builder for each Surface size');
    for (const size of sizes) {
      const picks = recommendBuilders(recipes, size.budget);
      const title = (id: string) => recipes.find((r) => r.id === id)?.title;
      const rebuilt = `| ${size.label} | about ${size.label === '32 GB' ? '21' : size.label === '64 GB' ? '52' : '116'} GB | ${picks[0].id} (${title(picks[0].id)}) | ${picks[0].score} (${picks[0].mode}) | ${picks[1].id} (${title(picks[1].id)}) | ${picks[1].score} (${picks[1].mode}) |`;
      expect(rebuilt).toBe(size.row);
      expect(doc).toContain(size.row);
    }
  });
});
