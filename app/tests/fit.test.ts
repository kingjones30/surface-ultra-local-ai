import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawnSync } from 'child_process';
import { isThinking, tagsOf } from '../src/lib/models';
import type { Recipe } from '../src/bridge';
import { FIT_RESERVE_GB, fitsThisPc, gpuBudget, memoryAt, recipeContext, recipeFit } from '../src/lib/fit';

const catalog = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../recipes/catalog.json'), 'utf8')) as {
  recipes: { id: string; memoryGB: number; preset: Record<string, unknown>; fitGB?: Record<string, number>; editionOf?: string }[];
};

describe('GPU memory budget', () => {
  it('matches the 64 GB test PC (40,960 MiB dedicated, 24.4 GB seen by Windows)', () => {
    const b = gpuBudget('40960 MiB', 24.4)!;
    expect(b.dedicatedGB).toBe(42.9);
    expect(b.sharedGB).toBe(12.2); // 24.4 - 16 = 8.4, raised to the 50% floor
    expect(b.usableGB).toBe(55.1);
    expect(b.budgetGB).toBe(52.1);
  });
  it('works out a 32 GB PC (14 GB carve-out) from the same formula', () => {
    const b = gpuBudget('14336 MiB', 17.2)!;
    expect(b.dedicatedGB).toBe(15);
    expect(b.sharedGB).toBe(8.6);
    expect(b.budgetGB).toBe(Math.round((15.03 + 8.6 - FIT_RESERVE_GB) * 10) / 10);
  });
  it('caps shared memory at 80% on a large PC', () => {
    expect(gpuBudget('63488 MiB', 70)!.sharedGB).toBe(54);
  });
  it('returns null when the GPU or memory cannot be read', () => {
    expect(gpuBudget(null, 24)).toBeNull();
    expect(gpuBudget('[N/A]', 24)).toBeNull();
    expect(gpuBudget('40960 MiB', null)).toBeNull();
  });
});

describe('recipe fit', () => {
  const recipe = { memoryGB: 28, preset: { 'ctx-size': 262144 }, fitGB: { '32768': 20, '262144': 30 } };
  const budget = (budgetGB: number) => ({ dedicatedGB: 0, sharedGB: 0, usableGB: budgetGB + FIT_RESERVE_GB, budgetGB });

  it('interpolates memory between measured contexts', () => {
    expect(recipeContext(recipe)).toBe(262144);
    expect(memoryAt(recipe, 32768)).toBe(20);
    expect(memoryAt(recipe, 131072)).toBe(24.3);
  });
  it('keeps the full context when it fits, steps down when it does not, and says too big below 32K', () => {
    expect(recipeFit(recipe, budget(40))).toEqual({ status: 'full', context: 262144, needGB: 30 });
    expect(recipeFit(recipe, budget(25))).toEqual({ status: 'reduced', context: 131072, needGB: 24.3 });
    expect(recipeFit(recipe, budget(19))).toEqual({ status: 'too-big', context: 0, needGB: 20 });
    expect(recipeFit(recipe, null).status).toBe('unknown');
  });
  it('falls back to memoryGB at the catalog context when a recipe has no fitGB', () => {
    const old = { memoryGB: 38.3, preset: { 'ctx-size': 202752 } };
    expect(recipeFit(old, budget(52)).status).toBe('full');
    expect(recipeFit(old, budget(30))).toEqual({ status: 'too-big', context: 0, needGB: 38.3 });
  });
  it('fits every shipped recipe on the 64 GB test PC at its full context', () => {
    const b = gpuBudget('40960 MiB', 24.4);
    for (const r of catalog.recipes) expect(recipeFit(r, b).status, r.id).toBe('full');
  });

  it('shows an edition only where its full recipe does not fit at full context', () => {
    const byId = new Map(catalog.recipes.map((r) => [r.id, r]));
    const editions = catalog.recipes.filter((r) => r.editionOf);
    for (const e of editions) {
      expect(byId.has(e.editionOf!), `${e.id} -> ${e.editionOf}`).toBe(true);
      expect(e.id).toMatch(/-(24|32)gb$/); // the PC size it is made for
    }
    const shown = (b: ReturnType<typeof gpuBudget>) => editions.filter((e) => fitsThisPc(e, (id) => byId.get(id), b)).map((e) => e.id);
    expect(shown(gpuBudget('40960 MiB', 24.4))).toEqual([]); // 64 GB test PC: the full recipes fit, so they are shown instead
    const pcs = { 24: gpuBudget('8192 MiB', 15.9)!, 32: gpuBudget('14336 MiB', 17.2)! }; // default carve-outs: about 13.5 and 21 GB
    for (const [size, pc] of Object.entries(pcs)) {
      const made = editions.filter((e) => e.id.endsWith(`-${size}gb`));
      expect(made.length, size).toBeGreaterThan(0);
      expect(shown(pc)).toEqual(expect.arrayContaining(made.map((e) => e.id)));
      for (const e of made) {
        expect(recipeFit(byId.get(e.editionOf!)!, pc).status, e.editionOf).toBe('too-big');
        expect(recipeFit(e, pc).context, e.id).toBeGreaterThanOrEqual(65536);
      }
    }
  });

  it('tags a smaller edition with its full recipe\'s mode', () => {
    const all = catalog.recipes as unknown as Recipe[];
    const byId = new Map(all.map((r) => [r.id, r]));
    const editions = all.filter((r) => r.editionOf);
    expect(editions.some(isThinking)).toBe(true);
    for (const e of editions) expect(tagsOf(e), e.id).toEqual(tagsOf(byId.get(e.editionOf!)!));
  });

  it('gives the same answer as the scripts that write the router presets (scripts/common.ps1)', () => {
    const common = path.resolve(__dirname, '../../scripts/common.ps1').replace(/'/g, "''");
    const budgets = [40, 25, 19];
    const command = `
$ErrorActionPreference = 'Stop'
. '${common}'
$r = '${JSON.stringify(recipe)}' | ConvertFrom-Json
$out = foreach ($b in ${budgets.join(',')}) { $f = Get-RecipeFit $r ([pscustomobject]@{ BudgetGB = [double]$b }); "$($f.Status):$($f.Context):$($f.NeedGB)" }
$out -join ';'`;
    const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    const expected = budgets.map((b) => { const f = recipeFit(recipe, budget(b)); return `${f.status}:${f.context}:${f.needGB}`; }).join(';');
    expect(res.stdout.trim()).toBe(expected);
  }, 60000);

  it('writes router presets for a 32 GB PC: smaller context where needed, too-big recipes left out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fit-'));
    try {
      const models = path.join(dir, 'models');
      fs.mkdirSync(models);
      for (const name of ['small.gguf', 'mid.gguf', 'big.gguf']) fs.writeFileSync(path.join(models, name), 'x');
      const file = (saveAs: string) => ({ role: 'model', repo: 'a/b', path: saveAs, saveAs, size: 1, sha256: '0'.repeat(64) });
      const mk = (id: string, saveAs: string, fitGB: Record<string, number>) => ({ id, title: id, summary: id, memoryGB: 1, fitGB, files: [file(saveAs)],
        preset: { 'ctx-size': 262144, temp: 1.0 }, copilot: { name: id, vision: false, maxPromptTokens: 253952 } });
      fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify({ recipes: [
        mk('small', 'small.gguf', { '32768': 5, '262144': 9 }),
        mk('mid', 'mid.gguf', { '32768': 20, '262144': 30 }),
        mk('big', 'big.gguf', { '32768': 26, '262144': 33 }),
      ] }));
      const q = (v: string) => v.replace(/'/g, "''");
      const command = `
$ErrorActionPreference = 'Stop'
. '${q(path.resolve(__dirname, '../../scripts/common.ps1'))}'
$settings = [pscustomobject]@{ ConfigDir = '${q(dir)}'; CatalogPath = '${q(path.join(dir, 'catalog.json'))}'; RepoRoot = '${q(dir)}';
  ModelsDir = '${q(models)}'; PresetPath = '${q(path.join(dir, 'local-models.ini'))}'; LogDir = '${q(path.join(dir, 'logs'))}';
  AutoFit = $true; GpuMemoryGB = '24' }
$ready = @(Write-LocalModelsIni $settings (Get-RecipeCatalog $settings) 3>$null 6>$null)
($ready -join ',')`;
      const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout.trim()).toBe('small,mid');
      const ini = fs.readFileSync(path.join(dir, 'local-models.ini'), 'utf8');
      const section = (id: string) => ini.split(/\r?\n\[/).find((s) => s.startsWith(`${id}]`) || s.startsWith(`[${id}]`)) ?? '';
      expect(section('small')).toContain('ctx-size = 262144');
      expect(section('mid')).toContain('ctx-size = 32768'); // 21 GB allowed: 256K (30), 128K (24.3) and 64K (21.4) are too big
      expect(section('mid')).toMatch(/temp = 1(\.0)?\r?\n/); // its other settings stay
      expect(ini).not.toContain('[big]');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
