import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import type { Recipe } from '../src/bridge';
import { autoDeployer, BUILDER_AUTO, deployRequest, localDeployers } from '../src/features/models/DeployPanel';
import { AUTO_MODEL } from '../src/lib/copilotModels';
import { keptBuilderChoice } from '../src/lib/builderChoice';
import { gpuBudget, recommendBuilders } from '../src/lib/fit';
import { parseSignInResult, renameOldStartupLinks, ROUTER_LINK, SERVICES_LINK, signInValuesChanged } from '../electron/signInStart';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const catalog = JSON.parse(read('../recipes/catalog.json')) as { recipes: Recipe[] };
const recipes = catalog.recipes;

describe('Deploy from the model card', () => {
  it('sends build:start the same shapes as the Build page', () => {
    expect(deployRequest('script', 'gemma-4-12b-fast', 'ignored', 'ignored')).toEqual({ recipe: 'gemma-4-12b-fast', script: true, timeBudgetMin: '90', dryRun: false });
    expect(deployRequest('local', 'gemma-4-12b-fast', 'gemma-4-e4b-fast', 'ignored')).toEqual({
      recipe: 'gemma-4-12b-fast', model: 'gemma-4-e4b-fast', builderModel: 'gemma-4-e4b-fast', builderMode: 'auto', maxAttempts: '5', timeBudgetMin: '90', dryRun: false,
    });
    expect(deployRequest('copilot', 'gemma-4-12b-fast', '', 'gpt-5.6-sol')).toEqual({ recipe: 'gemma-4-12b-fast', model: 'gpt-5.6-sol', maxAttempts: '5', timeBudgetMin: '90', dryRun: false });
    expect(deployRequest('copilot', 'gemma-4-12b-fast', '', '')).toMatchObject({ model: AUTO_MODEL });
  });

  it('offers only other downloaded models, tested builders first', () => {
    const budget = gpuBudget('40960 MiB', 24.4); // the 64 GB test PC
    const testedIds = recommendBuilders(recipes, budget).map((pick) => pick.id);
    expect(testedIds.length).toBeGreaterThan(1);
    const target = recipes.find((r) => r.id === testedIds[0])!;
    const otherTested = recipes.find((r) => r.id === testedIds[1])!;
    const untested = recipes.find((r) => !testedIds.includes(r.id))!;
    const notDownloaded = recipes.filter((r) => testedIds.includes(r.id) && r.id !== target.id && r.id !== otherTested.id);
    const picks = localDeployers(target, recipes, [target, untested, otherTested], budget);
    // A model never deploys itself, and only downloaded models are offered.
    expect(picks.tested.map((r) => r.id)).toEqual([otherTested.id]);
    expect(picks.other.map((r) => r.id)).toEqual([untested.id]);
    for (const r of notDownloaded) expect([...picks.tested, ...picks.other].some((p) => p.id === r.id)).toBe(false);
    // Without a GPU reading nothing is called tested, but downloaded models are still offered.
    const blind = localDeployers(target, recipes, [target, untested, otherTested], null);
    expect(blind.tested).toEqual([]);
    expect(blind.other.map((r) => r.id).sort()).toEqual([untested.id, otherTested.id].sort());
    expect(localDeployers(target, recipes, [target], budget)).toEqual({ tested: [], other: [] });
  });

  it('offers Auto first on the card, as the top builder for this PC and never the target', () => {
    const budget = gpuBudget('40960 MiB', 24.4);
    const picks = recommendBuilders(recipes, budget);
    const target = recipes.find((r) => r.id === picks[0].id)!;
    expect(autoDeployer(target, recipes, budget)?.id).toBe(picks[1].id);
    const other = recipes.find((r) => r.id === picks[1].id)!;
    expect(autoDeployer(other, recipes, budget)?.id).toBe(picks[0].id);
    expect(BUILDER_AUTO).toBe('auto');
    const panel = read('src/features/models/DeployPanel.tsx');
    expect(panel).toContain('deployCopy.autoBuilder(autoRecipe.title)');
    expect(panel).toContain('deployCopy.recommendedForThisPc(autoRecipe.title, autoPick.score)');
    const build = read('src/features/build/Build.tsx');
    expect(build).toContain('buildCopy.autoBuilder(autoRecipe.title)');
    expect(build).toContain('buildCopy.recommendedForThisPc(autoRecipe.title, autoPick.score)');
  });

  it('keeps Auto selected while this PC is read, and falls back to Auto when a picked model goes away', () => {
    // Before the budget arrives there is no Auto pick and only other models to offer: Auto must stay.
    expect(keptBuilderChoice(BUILDER_AUTO, [])).toBe(BUILDER_AUTO);
    expect(keptBuilderChoice(BUILDER_AUTO, recipes)).toBe(BUILDER_AUTO);
    expect(keptBuilderChoice(recipes[1].id, recipes)).toBe(recipes[1].id);
    expect(keptBuilderChoice('no-longer-offered', recipes)).toBe(BUILDER_AUTO);
    // Both pickers start on Auto and run the same rule; neither picks a model for the user.
    for (const file of ['src/features/models/DeployPanel.tsx', 'src/features/build/Build.tsx']) {
      const src = read(file);
      expect(src, file).toContain('useState(BUILDER_AUTO)');
      expect(src, file).toContain('keptBuilderChoice(builderId,');
      expect(src, file).not.toMatch(/setBuilderId\([^)]*\[0\]/);
      expect(src, file).toMatch(/<option value=\{BUILDER_AUTO\}>\{autoRecipe \?/);
    }
  });

  it('is on the model card and opens the Build page once it starts', () => {
    const details = read('src/features/models/ModelDetails.tsx');
    expect(details).toContain('<DeployPanel recipe={recipe}');
    const app = read('src/App.tsx');
    expect(app).toMatch(/deploy=\{\{ recipes, downloaded, onStarted: \(\) => \{ setDetail\(null\); setPage\('build'\); \}/);
    const panel = read('src/features/models/DeployPanel.tsx');
    expect(panel).toContain("invoke<StartAnswer>('build:start', deployRequest(method, recipe.id, effectiveBuilderId, copilotModel))");
    expect(panel).toContain("invoke<{ ok: boolean; models: string[]; error?: string }>('build:models')");
  });
});

describe('start at sign-in', () => {
  it('follows a change to the engine, models folder or port', () => {
    const base = { engineDir: 'C:\\e', modelsDir: 'C:\\m', routerPort: 9930 };
    expect(signInValuesChanged(base, { ...base })).toBe(false);
    expect(signInValuesChanged(base, { ...base, engineDir: 'D:\\e' })).toBe(true);
    expect(signInValuesChanged(base, { ...base, modelsDir: 'D:\\m' })).toBe(true);
    expect(signInValuesChanged(base, { ...base, routerPort: 9931 })).toBe(true);
  });

  it('reads the result Start-At-SignIn.ps1 writes', () => {
    // ConvertTo-Json from Windows PowerShell 5.1, as the script writes it (UTF-8, no BOM; a BOM is tolerated).
    const text = '\uFEFF{\r\n    "at":  "2026-12-12T17:40:02.1234567Z",\r\n    "ok":  true,\r\n    "detail":  "The model router is running at http://127.0.0.1:9930."\r\n}';
    expect(parseSignInResult(text)).toEqual({ at: '2026-12-12T17:40:02.1234567Z', ok: true, detail: 'The model router is running at http://127.0.0.1:9930.' });
    expect(parseSignInResult('{"at":"not a date","ok":true}')).toBeNull();
    expect(parseSignInResult('{"at":"2026-12-12T17:40:02Z"}')).toBeNull();
    expect(parseSignInResult('{')).toBeNull();
    expect(parseSignInResult(null)).toBeNull();
  });

  it('renames shortcuts made under the old name, and never leaves two', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-links-'));
    try {
      fs.writeFileSync(path.join(folder, 'Surface Ultra Local Models Router.lnk'), 'router');
      fs.writeFileSync(path.join(folder, 'Surface Ultra AI Services.lnk'), 'old services');
      fs.writeFileSync(path.join(folder, SERVICES_LINK), 'services');
      renameOldStartupLinks(folder);
      expect(fs.readdirSync(folder).sort()).toEqual([SERVICES_LINK, ROUTER_LINK].sort());
      expect(fs.readFileSync(path.join(folder, ROUTER_LINK), 'utf8')).toBe('router');
      expect(fs.readFileSync(path.join(folder, SERVICES_LINK), 'utf8')).toBe('services');
      expect(read('../scripts/Install-Startup.ps1')).toContain(ROUTER_LINK);
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
  });

  it('points the shortcut at the launcher that sets the app values, and refreshes it', () => {
    const install = read('../scripts/Install-Startup.ps1');
    expect(install).toContain("$startScript = Join-Path $PSScriptRoot 'Start-At-SignIn.ps1'");
    expect(install).toContain("config\\sign-in.json");
    const launcher = read('../scripts/Start-At-SignIn.ps1');
    expect(launcher).toContain('SURFACE_ULTRA_$($name.ToUpperInvariant())');
    expect(launcher).toContain("& (Join-Path $PSScriptRoot 'Start-Local-Models.ps1')");
    const host = read('electron/host.ts');
    expect(host).toContain("if (app.isPackaged && startupStatus()) void runScript('Install-Startup.ps1');");
    expect(host).toContain('if (signInValuesChanged(before, s)) refreshSignInStart();');
    expect(host).toContain('refreshSignInStart(); void builderReady()');
  });
});
