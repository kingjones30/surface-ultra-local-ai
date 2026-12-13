import { useEffect, useMemo, useState } from 'react';
import { bridge, invoke, preview, type Recipe } from '../../bridge';
import { hermesCopy as copy } from '../../copy/hermes';
import { Button } from '../../components/Button';
import { SectionHeader } from '../../components/Card';
import { Field, Select, Switch } from '../../components/Controls';
import { Icon, Spinner } from '../../components/Icon';
import { autoBuilderPick, gpuBudget, type GpuBudget } from '../../lib/fit';
import {
  HERMES_PROVIDER_REF, hermesDefaultIsOurs, hermesModelPlan, readKeepHermesUpdated, saveKeepHermesUpdated,
  type HermesModelPlan, type HermesStatus,
} from '../../lib/hermes';
import type { RunFn } from '../../types';
import { useHermes } from './useHermes';

/** "" in the default-model list: leave Hermes' own choice as it is. */
const KEEP = '';

/**
 * The default model the list starts on: Hermes' current Super Ultra model; when Hermes has no model yet, the best
 * measured builder for this PC (else the first usable model); when Hermes uses another provider, leave it alone.
 */
export function suggestedHermesDefault(status: HermesStatus | null, plan: HermesModelPlan, bestId: string | null): string {
  if (!status) return KEEP;
  const usable = (id: string | null | undefined) => !!id && plan.usable.some((m) => m.id === id);
  if (hermesDefaultIsOurs(status) && usable(status.hermesDefault.model)) return status.hermesDefault.model!;
  if (status.hermesDefault.provider) return KEEP;
  if (usable(bestId)) return bestId!;
  return plan.usable[0]?.id ?? KEEP;
}

function defaultText(status: HermesStatus): string {
  const { provider, model } = status.hermesDefault;
  if (!model) return copy.defaultNone;
  if (provider === HERMES_PROVIDER_REF) return copy.defaultOurs(model);
  return copy.defaultOther(model, provider ?? '?');
}

export function Hermes({ recipes, downloaded, run }: { recipes: Recipe[]; downloaded: Recipe[]; run: RunFn }) {
  const hermes = useHermes();
  const [budget, setBudget] = useState<GpuBudget | null>(null);
  const [router, setRouter] = useState<{ running: boolean } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [keep, setKeep] = useState(readKeepHermesUpdated);
  const [busy, setBusy] = useState<'publish' | 'remove' | 'router' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const readRouter = () => invoke<{ running: boolean }>('router:status').then(setRouter).catch(() => setRouter({ running: false }));
  useEffect(() => {
    if (preview || !bridge) return;
    invoke<{ gpuMem: string | null; totalMemGB: number | null }>('system')
      .then((info) => setBudget(gpuBudget(info?.gpuMem, info?.totalMemGB)))
      .catch(() => setBudget(null));
    void readRouter();
  }, []);

  const plan = useMemo(() => hermesModelPlan(downloaded, budget), [downloaded, budget]);
  const best = useMemo(() => autoBuilderPick(recipes, budget)?.id ?? null, [recipes, budget]);
  const status = hermes.status;
  const chosen = picked ?? suggestedHermesDefault(status, plan, best);

  const publish = () => run('hermes', async () => {
    setBusy('publish');
    setMsg(null);
    const res = await hermes.publish(chosen || null, downloaded.map((r) => r.id));
    setBusy(null);
    setPicked(null);
    const n = res.status?.provider?.models.length ?? 0;
    setMsg(res.ok && n > 0 ? { ok: true, text: copy.published(n) } : { ok: false, text: copy.publishFailed });
  });

  const remove = () => run('hermes', async () => {
    setBusy('remove');
    setMsg(null);
    const res = await hermes.remove();
    setBusy(null);
    setPicked(null);
    setMsg(res.ok ? { ok: true, text: copy.removed } : { ok: false, text: copy.removeFailed });
  });

  const open = () => run('hermes-open', async () => {
    const res = await hermes.open();
    if (!res.ok) setMsg({ ok: false, text: copy.openFailed });
  });

  const startRouter = () => run('router', async () => {
    setBusy('router');
    await invoke<number>('script:run', 'Start-Local-Models.ps1', []).catch(() => 1);
    await readRouter();
    setBusy(null);
  }, { log: true });

  const listed = status?.provider?.models.length ?? 0;
  const listedText = !status?.provider ? copy.notListed : status.matchesRouter ? copy.listed(listed) : copy.otherPort;

  return (
    <section>
      <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />

      {hermes.read === 'preview' && <div className="card wide notice"><p>{copy.preview}</p></div>}
      {hermes.read === 'reading' && !status && (
        <div className="card wide" role="status"><p className="row"><Spinner size={15} />{copy.reading}</p></div>
      )}
      {hermes.read === 'failed' && (
        <div className="card wide notice">
          <p>{copy.readFailed}</p>
          <div className="row"><Button onClick={() => void hermes.refresh()}>{copy.refresh}</Button></div>
        </div>
      )}

      {status && !status.installed && (
        <div className="card wide notice" role="status">
          <h3>{copy.notInstalled}</h3>
          <p>{copy.notInstalledBody}</p>
          <div className="row"><Button loading={hermes.read === 'reading'} onClick={() => void hermes.refresh()}>{copy.refresh}</Button></div>
        </div>
      )}

      {status?.installed && (
        <>
          <div className="card wide" role="status" aria-live="polite">
            <h3>{copy.statusTitle}</h3>
            <ul className="needs">
              <li className="ok"><Icon name="circleCheck" size={15} />{copy.rowHermes}: {copy.installed}</li>
              <li className={status.provider && status.matchesRouter ? 'ok' : ''}>
                <Icon name={status.provider && status.matchesRouter ? 'circleCheck' : 'circle'} size={15} />{copy.rowListed}: {listedText}
              </li>
              <li className={hermesDefaultIsOurs(status) ? 'ok' : ''}>
                <Icon name={status.hermesDefault.model ? 'circleCheck' : 'circle'} size={15} />{copy.rowDefault}: {defaultText(status)}
              </li>
              <li className={router?.running ? 'ok' : ''}>
                <Icon name={router?.running ? 'circleCheck' : 'circle'} size={15} />{copy.rowRouter}: {router === null ? '…' : router.running ? copy.routerRunning : copy.routerStopped}
                {router && !router.running && <Button size="sm" loading={busy === 'router'} disabled={busy !== null} onClick={() => void startRouter()}>{copy.startRouter}</Button>}
              </li>
            </ul>
            {status.error && <p className="field-note warn">{status.error}</p>}
          </div>

          <div className="card wide">
            <h3>{copy.publishTitle}</h3>
            {plan.usable.length > 0 ? (
              <>
                <p className="fine muted">{copy.willList(plan.usable.length)}</p>
                <div className="tags">{plan.usable.map((m) => <span key={m.id} className="tag">{m.title}</span>)}</div>
              </>
            ) : <p>{copy.noneUsable}</p>}
            {plan.leftOut.length > 0 && (
              <p className="fine muted">
                {copy.leftOut} {plan.leftOut.map((m) => `${m.title}: ${m.reason === 'too-big' ? copy.tooBig : copy.tooShort(Math.round(m.context / 1024))}`).join('; ')}
              </p>
            )}
            <Field label={copy.defaultLabel} note={copy.defaultNote}>
              <Select value={chosen} onChange={(e) => setPicked(e.target.value)} disabled={busy !== null || plan.usable.length === 0}>
                <option value={KEEP}>{status.hermesDefault.model ? copy.keepDefault : copy.keepDefaultNone}</option>
                {plan.usable.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
              </Select>
            </Field>
            <div className="row">
              <Switch checked={keep} label={copy.keepUpdated} onChange={(next) => { setKeep(next); saveKeepHermesUpdated(next); }} />
              <span className="fine">{copy.keepUpdated}</span>
            </div>
            <div className="row">
              <Button variant="primary" loading={busy === 'publish'} disabled={busy !== null || plan.usable.length === 0} onClick={() => void publish()}>
                <Icon name="hermes" size={15} />{busy === 'publish' ? copy.publishing : copy.publish}
              </Button>
              <Button disabled={busy !== null} onClick={() => void open()}><Icon name="external" size={15} />{copy.open}</Button>
              {status.provider && (
                <Button variant="ghost" loading={busy === 'remove'} disabled={busy !== null} onClick={() => void remove()}>
                  {busy === 'remove' ? copy.removing : copy.remove}
                </Button>
              )}
            </div>
            {msg && (msg.ok
              ? <div className="notice-ok" role="status"><Icon name="circleCheck" size={16} />{msg.text}</div>
              : <p className="field-note warn" role="alert">{msg.text}</p>)}
          </div>

          <div className="card wide">
            <h3>{copy.howTitle}</h3>
            <ol className="fine">{copy.how.map((line) => <li key={line}>{line}</li>)}</ol>
          </div>
        </>
      )}
    </section>
  );
}
