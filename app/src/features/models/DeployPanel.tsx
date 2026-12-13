import { useEffect, useMemo, useState } from 'react';
import { bridge, invoke, preview, type Recipe } from '../../bridge';
import { deployCopy } from '../../copy/deploy';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { AUTO_MODEL, groupCopilotModels } from '../../lib/copilotModels';
import { autoBuilderPick, gpuBudget, recommendBuilders, type GpuBudget } from '../../lib/fit';
import { BUILDER_AUTO, keptBuilderChoice } from '../../lib/builderChoice';

export type DeployMethod = 'script' | 'local' | 'copilot';

/** What 'build:start' gets for each way to deploy (electron/buildRun.ts checks it again). */
export function deployRequest(method: DeployMethod, recipeId: string, builderId: string, copilotModel: string): Record<string, unknown> {
  if (method === 'script') return { recipe: recipeId, script: true, timeBudgetMin: '90', dryRun: false };
  if (method === 'local') {
    return { recipe: recipeId, model: builderId, builderModel: builderId, builderMode: 'auto', maxAttempts: '5', timeBudgetMin: '90', dryRun: false };
  }
  return { recipe: recipeId, model: copilotModel || AUTO_MODEL, maxAttempts: '5', timeBudgetMin: '90', dryRun: false };
}

export { BUILDER_AUTO };

/** The Auto deployer for this card: the top recommended builder for this PC, never the recipe being deployed. */
export function autoDeployer(recipe: Recipe, recipes: Recipe[], budget: GpuBudget | null): Recipe | null {
  const pick = autoBuilderPick(recipes, budget, recipe.id);
  return pick ? recipes.find((item) => item.id === pick.id) ?? null : null;
}

/**
 * Models on this PC that can deploy `recipe`: downloaded, not the recipe itself (a model cannot repair its own
 * load), tested builders for this PC first.
 */
export function localDeployers(recipe: Recipe, recipes: Recipe[], downloaded: Recipe[], budget: GpuBudget | null): { tested: Recipe[]; other: Recipe[] } {
  const have = new Set(downloaded.map((item) => item.id));
  const usable = (item: Recipe) => item.id !== recipe.id && have.has(item.id);
  const testedIds = recommendBuilders(recipes, budget).map((pick) => pick.id);
  const tested = testedIds.map((id) => recipes.find((item) => item.id === id)).filter((item): item is Recipe => !!item && usable(item));
  const other = downloaded.filter((item) => usable(item) && !tested.some((t) => t.id === item.id));
  return { tested, other };
}

interface StartAnswer { ok: boolean; error?: string; smartAppControl?: boolean; needsSignIn?: boolean }

/**
 * Deploy from the model card: the same pipeline as the Build page (download, start the engine, gates, add to
 * Copilot), run by Super Ultra's own script, a model on this PC, or Copilot with any model it offers. Progress shows
 * on the Build page, which `onStarted` opens.
 */
export function DeployPanel({ recipe, recipes, downloaded, onStarted, openBuild }: {
  recipe: Recipe; recipes: Recipe[]; downloaded: Recipe[];
  /** The deploy started: close the card and show its progress. */
  onStarted: () => void;
  /** Open the Build page without starting anything (sign-in, Smart App Control help, a build already running). */
  openBuild: () => void;
}) {
  const [method, setMethod] = useState<DeployMethod>('script');
  const [budget, setBudget] = useState<GpuBudget | null>(null);
  // True once this PC's memory was read (or could not be), so Auto stops saying it is reading.
  const [budgetRead, setBudgetRead] = useState(() => preview || !bridge);
  const [builderId, setBuilderId] = useState(BUILDER_AUTO);
  const [copilotModel, setCopilotModel] = useState(AUTO_MODEL);
  const [models, setModels] = useState<{ state: 'idle' | 'reading' | 'ready' | 'failed'; list: string[]; error: string }>({ state: 'idle', list: [], error: '' });
  const [starting, setStarting] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ text: string; toBuild: boolean } | null>(null);

  useEffect(() => {
    if (preview || !bridge) return;
    let cancel = false;
    invoke<{ gpuMem: string | null; totalMemGB: number | null }>('system')
      .then((info) => { if (!cancel) { setBudget(gpuBudget(info?.gpuMem, info?.totalMemGB)); setBudgetRead(true); } })
      .catch(() => { if (!cancel) setBudgetRead(true); });
    return () => { cancel = true; };
  }, []);

  // The Copilot model list costs a CLI call, so it is read only once Copilot is picked.
  useEffect(() => {
    if (method !== 'copilot' || models.state !== 'idle' || preview || !bridge) return;
    setModels({ state: 'reading', list: [], error: '' });
    invoke<{ ok: boolean; models: string[]; error?: string }>('build:models')
      .then((res) => setModels(res.ok ? { state: 'ready', list: res.models, error: '' } : { state: 'failed', list: [], error: res.error ?? deployCopy.modelsError }))
      .catch(() => setModels({ state: 'failed', list: [], error: deployCopy.modelsError }));
  }, [method, models.state]);

  const deployers = useMemo(() => localDeployers(recipe, recipes, downloaded, budget), [recipe, recipes, downloaded, budget]);
  const choices = useMemo(() => [...deployers.tested, ...deployers.other], [deployers]);
  const autoPick = useMemo(() => autoBuilderPick(recipes, budget, recipe.id), [recipe, recipes, budget]);
  const autoRecipe = useMemo(() => autoDeployer(recipe, recipes, budget), [recipe, recipes, budget]);
  useEffect(() => {
    const kept = keptBuilderChoice(builderId, choices);
    if (kept !== builderId) setBuilderId(kept);
  }, [choices, builderId]);
  const groups = useMemo(() => groupCopilotModels(models.list), [models.list]);

  const effectiveBuilderId = builderId === BUILDER_AUTO ? (autoRecipe?.id ?? '') : builderId;
  const deploy = async () => {
    if (preview || !bridge) { setProblem({ text: deployCopy.preview, toBuild: false }); return; }
    if (method === 'local' && !effectiveBuilderId) {
      setProblem({ text: !budgetRead ? deployCopy.autoBuilderReading : deployCopy.autoBuilderNoneStart, toBuild: false });
      return;
    }
    setProblem(null);
    setStarting('');
    let res: StartAnswer;
    try {
      // The engine is installed first when it is missing; say so, because that takes a few minutes.
      const engine = await invoke<{ present: boolean }>('engine:status').catch(() => null);
      if (engine && !engine.present) setStarting(deployCopy.installingEngine);
      res = await invoke<StartAnswer>('build:start', deployRequest(method, recipe.id, effectiveBuilderId, copilotModel));
    } catch {
      res = { ok: false };
    } finally {
      setStarting(null);
    }
    if (res.ok) { onStarted(); return; }
    if (res.needsSignIn) { setProblem({ text: deployCopy.signIn, toBuild: true }); return; }
    if (res.smartAppControl) { setProblem({ text: res.error ?? deployCopy.couldNotStart, toBuild: true }); return; }
    const running = /already running/i.test(res.error ?? '');
    setProblem({ text: running ? deployCopy.alreadyRunning : (res.error ?? deployCopy.couldNotStart), toBuild: running });
  };

  const note = method === 'script' ? deployCopy.scriptBody : method === 'local' ? deployCopy.localBody : deployCopy.copilotBody;

  return (
    <div className="deploy">
      <p className="fine muted">{deployCopy.what}</p>
      <div className="row" role="radiogroup" aria-label={deployCopy.how}>
        <label><input type="radio" name={`deploy-${recipe.id}`} checked={method === 'script'} onChange={() => setMethod('script')} />{deployCopy.script}</label>
        <label><input type="radio" name={`deploy-${recipe.id}`} checked={method === 'local'} onChange={() => setMethod('local')} />{deployCopy.local}</label>
        <label><input type="radio" name={`deploy-${recipe.id}`} checked={method === 'copilot'} onChange={() => setMethod('copilot')} />{deployCopy.copilot}</label>
      </div>
      <p className="field-note fine muted">{note}</p>

      {method === 'local' && (
        <label className="deploy-pick">{deployCopy.localPick}
          <select value={builderId} onChange={(e) => setBuilderId(e.target.value)}>
            <option value={BUILDER_AUTO}>{autoRecipe ? deployCopy.autoBuilder(autoRecipe.title) : budgetRead ? deployCopy.autoBuilderNone : deployCopy.autoBuilderReading}</option>
            {deployers.tested.length > 0 && (
              <optgroup label={budget ? deployCopy.tested(String(budget.budgetGB)) : deployCopy.testedNoBudget}>
                {deployers.tested.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </optgroup>
            )}
            {deployers.other.length > 0 && (
              <optgroup label={deployCopy.otherDownloaded}>
                {deployers.other.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </optgroup>
            )}
          </select>
          <span className="field-note fine muted">{builderId === BUILDER_AUTO && autoRecipe && autoPick ? `${deployCopy.recommendedForThisPc(autoRecipe.title, autoPick.score)} ${deployCopy.builderDownloadsWhenNeeded}` : choices.length || autoRecipe ? `${deployCopy.localNote} ${deployCopy.builderDownloadsWhenNeeded}` : deployCopy.noLocal}</span>
        </label>
      )}

      {method === 'copilot' && (
        <label className="deploy-pick">{deployCopy.copilotPick}
          <select value={copilotModel} onChange={(e) => setCopilotModel(e.target.value)}>
            <option value={AUTO_MODEL}>{deployCopy.auto}</option>
            {groups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.models.map((id) => <option key={id} value={id}>{id}</option>)}
              </optgroup>
            ))}
          </select>
          <span className={`field-note fine ${models.state === 'failed' ? 'warn' : 'muted'}`}>
            {models.state === 'reading' ? deployCopy.modelsReading : models.state === 'failed' ? models.error : preview ? deployCopy.modelsPreview : deployCopy.modelsNote}
          </span>
        </label>
      )}

      {problem && (
        <div className="deploy-problem" role="alert">
          <p className="warn">{problem.text}</p>
          {problem.toBuild && <Button size="sm" type="button" onClick={openBuild}>{deployCopy.openBuild}<Icon name="chevron" size={14} /></Button>}
        </div>
      )}
      {starting && <p className="muted" role="status">{starting}</p>}
      <div className="row">
        <Button variant="primary" type="button" onClick={() => void deploy()} disabled={starting !== null} loading={starting !== null}>
          <Icon name="wand" size={16} />{deployCopy.deploy}
        </Button>
      </div>
    </div>
  );
}
