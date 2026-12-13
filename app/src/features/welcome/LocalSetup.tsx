import { useEffect, useMemo, useState } from 'react';
import { bridge, invoke, preview, type Progress, type Recipe } from '../../bridge';
import { welcomeCopy } from '../../copy/welcome';
import { Button } from '../../components/Button';
import { Icon, Spinner } from '../../components/Icon';
import { saveBuildWith } from '../../lib/builderChoice';
import { autoBuilderPick, gpuBudget, type GpuBudget } from '../../lib/fit';
import { fmtGB } from '../../lib/format';
import { saveKeepHermesUpdated } from '../../lib/hermes';
import type { Page, RunFn } from '../../types';
import { useEngine } from '../engine/useEngine';
import { useHermes } from '../hermes/useHermes';

const copy = welcomeCopy.localPath;

type FileState = Record<string, { present: boolean; partBytes: number; size: number }>;
export type LocalStep = 'idle' | 'engine' | 'download' | 'configure' | 'hermes' | 'done' | 'failed';

/** Bytes of the recipe on disk or arriving now, for the download bar. */
export function recipeBytes(recipe: Recipe, fileState: FileState, progress: Record<string, Progress>): { got: number; total: number } {
  let got = 0;
  let total = 0;
  for (const file of recipe.files) {
    total += file.size;
    if (fileState[file.saveAs]?.present) { got += file.size; continue; }
    got += Math.min(file.size, Math.max(fileState[file.saveAs]?.partBytes ?? 0, progress[`${recipe.id}:${file.saveAs}`]?.received ?? 0));
  }
  return { got, total };
}

function Mark({ state }: { state: 'waiting' | 'running' | 'ok' | 'fail' }) {
  if (state === 'running') return <Spinner size={15} />;
  if (state === 'ok') return <Icon name="circleCheck" size={15} />;
  if (state === 'fail') return <Icon name="x" size={15} />;
  return <Icon name="circle" size={15} />;
}

const ORDER: LocalStep[] = ['engine', 'download', 'configure', 'hermes', 'done'];

/** One row's state from where the setup is: before the current step done, the current one running. */
export function rowState(row: LocalStep, step: LocalStep, failedAt: LocalStep | null, alreadyDone: boolean): 'waiting' | 'running' | 'ok' | 'fail' {
  if (step === 'failed') {
    if (failedAt === row) return 'fail';
    return alreadyDone || (failedAt !== null && ORDER.indexOf(row) < ORDER.indexOf(failedAt)) ? 'ok' : 'waiting';
  }
  if (alreadyDone || step === 'done') return 'ok';
  if (step === row) return 'running';
  return ORDER.indexOf(row) < ORDER.indexOf(step) ? 'ok' : 'waiting';
}

/**
 * The setup wizard's local-model path: the best tested builder model for this PC, downloaded and set as the builder
 * in one press, and (when the user says yes) every downloaded model published to Hermes Agent. No sign-in anywhere.
 */
export function LocalSetup({ recipes, downloaded, progress, fileState, refreshFiles, refreshSetup, run, go }: {
  recipes: Recipe[]; downloaded: Recipe[]; progress: Record<string, Progress>; fileState: FileState;
  refreshFiles: () => Promise<void>; refreshSetup: () => Promise<void>; run: RunFn; go: (page: Page) => void;
}) {
  const engine = useEngine();
  const hermes = useHermes();
  const [budget, setBudget] = useState<GpuBudget | null>(null);
  const [pcRead, setPcRead] = useState(() => preview || !bridge);
  const [hermesWanted, setHermesWanted] = useState(true);
  const [step, setStep] = useState<LocalStep>('idle');
  const [failedAt, setFailedAt] = useState<LocalStep | null>(null);
  const [error, setError] = useState('');
  const [hermesNote, setHermesNote] = useState('');

  useEffect(() => {
    if (preview || !bridge) return;
    invoke<{ gpuMem: string | null; totalMemGB: number | null }>('system')
      .then((info) => { setBudget(gpuBudget(info?.gpuMem, info?.totalMemGB)); setPcRead(true); })
      .catch(() => { setBudget(null); setPcRead(true); });
  }, []);

  const pick = useMemo(() => autoBuilderPick(recipes, budget), [recipes, budget]);
  const recipe = pick ? recipes.find((r) => r.id === pick.id) ?? null : null;
  const have = !!recipe && downloaded.some((r) => r.id === recipe.id);
  const hermesInstalled = hermes.status?.installed === true;
  const publishToHermes = hermesWanted && hermesInstalled;
  const bytes = recipe ? recipeBytes(recipe, fileState, progress) : { got: 0, total: 0 };
  const busy = step !== 'idle' && step !== 'done' && step !== 'failed';

  const fail = (at: LocalStep, text: string) => { setFailedAt(at); setError(text); setStep('failed'); };

  const start = () => run('local-setup', async () => {
    if (!recipe || preview) return;
    setError('');
    setHermesNote('');
    setFailedAt(null);
    if (!engine.status?.present) {
      setStep('engine');
      if (!(await engine.download())) { fail('engine', copy.engineFailed); return; }
      // The setup strip and sidebar read the engine on page changes; this page stays open, so tell them now.
      await refreshSetup();
    }
    if (!have) {
      setStep('download');
      const res = await invoke<{ ok: boolean; error?: string }>('models:download', recipe.id).catch(() => ({ ok: false, error: '' }));
      if (!res.ok) { fail('download', res.error === 'already' ? copy.downloadBusy : copy.downloadFailed); return; }
      await refreshFiles();
    }
    setStep('configure');
    saveBuildWith('local');
    if (publishToHermes) {
      setStep('hermes');
      // Hermes keeps a model it already uses; with none, it starts on this builder.
      const makeDefault = hermes.status?.hermesDefault.model ? null : recipe.id;
      const ids = [...new Set([...downloaded.map((r) => r.id), recipe.id])];
      const res = await hermes.publish(makeDefault, ids);
      if (res.ok) saveKeepHermesUpdated(true);
      else setHermesNote(copy.hermesFailed);
    }
    setStep('done');
  });

  if (preview || !bridge) return <p className="page-desc">{copy.preview}</p>;

  const hermesLine = hermes.read === 'reading' && !hermes.status ? copy.hermesReading
    : !hermesInstalled ? copy.hermesMissing
      : hermes.status?.hermesDefault.model ? copy.hermesKeeps(hermes.status.hermesDefault.model)
        : recipe ? copy.hermesStarts(recipe.title) : '';

  return (
    <>
      <p className="page-desc">{copy.lead}</p>

      <div className="card wide" aria-live="polite">
        <h4 style={{ marginTop: 0 }}>{copy.pickTitle}</h4>
        {!pcRead && <p className="row"><Spinner size={15} />{copy.reading}</p>}
        {pcRead && !recipe && <p>{copy.noneFits}</p>}
        {recipe && pick && (
          <>
            <p className="vstep-title">{recipe.title}</p>
            <p className="fine muted">{copy.pickMeta(fmtGB(bytes.total), pick.score)}</p>
          </>
        )}
      </div>

      <div className="two-col">
        <div className="fact-list">
          <h4>{copy.does}</h4>
          <ul>{copy.doesItems.map((t) => <li key={t}><Icon name="checkmark" size={14} className="ok-icon" />{t}</li>)}</ul>
        </div>
        <div className="fact-list">
          <h4>{copy.same}</h4>
          <ul>{copy.sameItems.map((t) => <li key={t}><Icon name="lock" size={14} />{t}</li>)}</ul>
        </div>
      </div>

      <h4>{copy.hermesQ}</h4>
      <div className="segmented" role="radiogroup" aria-label={copy.hermesQ}>
        <button type="button" role="radio" aria-checked={publishToHermes} className={publishToHermes ? 'on' : ''} disabled={busy || !hermesInstalled} onClick={() => setHermesWanted(true)}>{copy.hermesYes}</button>
        <button type="button" role="radio" aria-checked={!publishToHermes} className={!publishToHermes ? 'on' : ''} disabled={busy} onClick={() => setHermesWanted(false)}>{copy.hermesNo}</button>
      </div>
      {hermesLine && <p className="field-note">{hermesLine}</p>}

      {recipe && step !== 'idle' && (
        <ul className="needs" role="status">
          <li className={rowState('engine', step, failedAt, false) === 'ok' ? 'ok' : ''}>
            <Mark state={rowState('engine', step, failedAt, false)} />{rowState('engine', step, failedAt, false) === 'ok' ? copy.stepEngineDone : copy.stepEngine}
          </li>
          <li className={rowState('download', step, failedAt, false) === 'ok' ? 'ok' : ''}>
            <Mark state={rowState('download', step, failedAt, false)} />
            {rowState('download', step, failedAt, false) === 'ok' ? copy.stepDownloaded(recipe.title) : copy.stepDownload(recipe.title)}
            {step === 'download' && bytes.total > 0 && (
              <>
                <span className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((bytes.got / bytes.total) * 100)} aria-label={copy.stepDownload(recipe.title)}>
                  <span style={{ width: `${Math.floor((bytes.got / bytes.total) * 100)}%` }} />
                </span>
                <span className="fine muted">{fmtGB(bytes.got)} / {fmtGB(bytes.total)}</span>
              </>
            )}
          </li>
          <li className={rowState('configure', step, failedAt, false) === 'ok' ? 'ok' : ''}>
            <Mark state={rowState('configure', step, failedAt, false)} />{copy.stepConfigure}
          </li>
          {publishToHermes && (
            <li className={rowState('hermes', step, failedAt, false) === 'ok' && !hermesNote ? 'ok' : ''}>
              <Mark state={hermesNote ? 'fail' : rowState('hermes', step, failedAt, false)} />{copy.stepHermes}
            </li>
          )}
        </ul>
      )}

      {error && <p className="field-note warn" role="alert">{error}</p>}
      {hermesNote && <p className="field-note warn" role="alert">{hermesNote}</p>}
      {step === 'done' && <div className="notice-ok" role="status"><Icon name="circleCheck" size={16} />{copy.done}</div>}

      <div className="wizard-foot">
        <span className="grow" />
        {step === 'done' ? (
          <>
            {publishToHermes && !hermesNote && <Button onClick={() => void hermes.open()}><Icon name="hermes" size={15} />{copy.openHermes}</Button>}
            <Button variant="primary" onClick={() => go('build')}><Icon name="wand" size={15} />{copy.openBuild}</Button>
          </>
        ) : (
          <Button variant="primary" loading={busy} disabled={busy || !recipe} onClick={() => void start()}>
            <Icon name="download" size={15} />{busy ? copy.working : step === 'failed' ? copy.tryAgain : copy.start}
          </Button>
        )}
      </div>
    </>
  );
}
