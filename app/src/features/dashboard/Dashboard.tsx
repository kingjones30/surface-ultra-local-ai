import { useCallback, useEffect, useState } from 'react';
import { invoke, preview, type ModelMode } from '../../bridge';
import { Button } from '../../components/Button';
import { Card, SectionHeader } from '../../components/Card';
import { Skeleton } from '../../components/Feedback';
import { createTicker } from '../../lib/ticker';
import { dashboardCopy as copy } from '../../copy/dashboard';
import type { DashboardModel, DashboardSnapshot } from '../../../electron/features/dashboard/index';
import { Missing } from '../monitor/Missing';
import { engineProgressText, engineUpdateWords, useEngine } from '../engine/useEngine';
import './dashboard.css';

function gb(value: number | null): string {
  return value === null ? '—' : `${value} GB`;
}

function stateWord(model: DashboardModel): string {
  if (model.mode === 'iced') return copy.stateIced;
  if (model.loaded) return copy.stateLoaded;
  if (model.mode === 'always') return copy.stateAlways;
  return copy.stateOnDemand;
}

export function Dashboard() {
  const [snap, setSnap] = useState<DashboardSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const engine = useEngine();
  const engineUpdate = engine.status?.present ? engine.status.update ?? null : null;
  const updating = engine.installing ? engineProgressText(engine.progress) : null;

  const refresh = useCallback(async () => {
    if (preview) return;
    try {
      setSnap(await invoke<DashboardSnapshot>('dashboard:snapshot'));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (preview) return;
    let stopped = false;
    void refresh();
    const ticker = createTicker(() => { if (!stopped) void refresh(); }, 5000, (fn, ms) => window.setInterval(fn, ms), (id) => window.clearInterval(id));
    if (!document.hidden) ticker.start();
    const onVis = () => { if (document.hidden) ticker.stop(); else ticker.start(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { stopped = true; ticker.stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [refresh]);

  const act = async (label: string, fn: () => Promise<{ ok: boolean; detail: string }>) => {
    setBusy(label);
    setNote(null);
    try {
      const result = await fn();
      setNote(result.detail);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const loading = !preview && !snap && !error;
  const reason = preview ? copy.preview : (error ?? copy.waiting);

  return (
    <section>
      <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
      {preview && <p className="muted">{copy.preview}</p>}
      {error && !preview && <p className="warn">{error}</p>}
      {note && <p role="status">{note}</p>}

      <div className="dash-grid">
        <Card wide>
          <span className="stat-label">{copy.engine}</span>
          {loading ? <Skeleton height={44} width="50%" /> : !snap ? <Missing reason={reason} /> : (
            <>
              <p className={snap.engine.running ? 'ok' : 'mon-name'}>{snap.engine.running ? copy.running : copy.stopped} · {copy.port(snap.engine.port)}</p>
              <p className="muted">{snap.engine.version ? copy.version(snap.engine.version) : copy.versionUnknown}</p>
              {!snap.engine.running && snap.engine.error && <p className="muted">{snap.engine.error}</p>}
              {engineUpdate && <p className="warn">{copy.engineUpdate(engineUpdate.tag)}</p>}
              {updating && <p className="muted" role="status">{updating.text}</p>}
              <div className="row">
                {engineUpdate && (
                  <Button variant="primary" loading={busy === 'engine-update'} disabled={busy !== null} onClick={() => void act('engine-update', async () => {
                    const r = await engine.update();
                    return { ok: r?.ok === true, detail: engineUpdateWords(r) };
                  })}>{copy.updateEngine}</Button>
                )}
                {snap.engine.running
                  ? <Button loading={busy === 'engine'} onClick={() => void act('engine', () => invoke('dashboard:engine', false))}>{copy.stopEngine}</Button>
                  : <Button variant="primary" loading={busy === 'engine'} onClick={() => void act('engine', () => invoke('dashboard:engine', true))}>{copy.startEngine}</Button>}
              </div>
            </>
          )}
        </Card>

        <Card>
          <span className="stat-label">{copy.gpu}</span>
          {loading ? <Skeleton height={44} width="60%" /> : !snap || snap.gpu.unavailable ? <Missing reason={snap?.gpu.unavailable || reason} /> : (
            <>
              <div className="dash-value">{gb(snap.gpu.freeMiB === null ? null : Math.round(((snap.gpu.freeMiB * 1048576) / 1e9) * 10) / 10)}</div>
              <p className="muted">{copy.free(gb(snap.gpu.freeMiB === null ? null : Math.round(((snap.gpu.freeMiB * 1048576) / 1e9) * 10) / 10))}</p>
              <p className="muted">
                {snap.gpu.memoryUsedMiB === null || snap.gpu.memoryTotalMiB === null
                  ? (snap.gpu.notes.memory || copy.gpuUnavailable)
                  : copy.used(`${snap.gpu.memoryUsedMiB.toLocaleString()} MiB`, `${snap.gpu.memoryTotalMiB.toLocaleString()} MiB`)}
              </p>
              <p className="muted">{snap.budget ? copy.budget(snap.budget.budgetGB) : copy.budgetUnknown}</p>
            </>
          )}
        </Card>

        <Card>
          <span className="stat-label">{copy.services}</span>
          {loading ? <Skeleton height={44} width="60%" /> : !snap ? <Missing reason={reason} /> : !snap.services.running ? (
            <p className="mon-name">{snap.services.error || copy.servicesStopped}</p>
          ) : (
            <>
              <p className="ok">{copy.servicesRunning}</p>
              <p className="mon-name">{snap.services.npuReady === true ? copy.npuReady : snap.services.npuReady === false ? `${copy.npuNotReady}${snap.services.npuError ? ` ${snap.services.npuError}` : ''}` : copy.npuUnknown}</p>
              {snap.services.loaded.length
                ? <ul className="dash-list">{snap.services.loaded.map((name) => <li key={name}>{name}</li>)}</ul>
                : <p className="muted">{copy.noneLoaded}</p>}
            </>
          )}
        </Card>
      </div>

      <h3 className="dash-models-title">{copy.models}</h3>
      {loading ? <Skeleton height={44} width="70%" /> : !snap ? <Missing reason={reason} /> : snap.models.length === 0 ? (
        <p className="muted">{copy.noModels}</p>
      ) : (
        <>
          <p className="muted">{snap.together.ids.length ? copy.together(snap.together.ids.join(', '), snap.together.totalGB) : copy.togetherNone}</p>
          <div className="dash-models">
            {snap.models.map((model) => (
              <Card key={model.id} wide>
                <div className="dash-model-head">
                  <span className="mon-name">{model.title}</span>
                  <span className="chip">{stateWord(model)}</span>
                </div>
                <p className="muted">
                  {copy.needs(model.needGB)} · {copy.catalog(model.catalogGB)}
                  {model.measuredGB !== null ? ` · ${copy.measured(model.measuredGB)}` : ''}
                </p>
                {model.measuredNote && <p className="muted fine">{model.measuredNote}</p>}
                <p className="muted">{copy.health}: {model.health}</p>
                {model.lastError && <p className="warn">{copy.lastError}: {model.lastError}</p>}
                <p className="muted">
                  {copy.analytics}: {copy.requests(model.analytics.requests)} · {copy.speed(model.analytics.tokensPerSec)} · {copy.lastUsed(model.analytics.lastUsedAt)}
                </p>
                {model.analyticsNote && <p className="muted fine">{model.analyticsNote}</p>}
                <div className="row">
                  {model.mode !== 'iced' && (model.loaded
                    ? <Button size="sm" loading={busy === model.id} onClick={() => void act(model.id, () => invoke('dashboard:unload', model.id))}>{copy.unload}</Button>
                    : <Button size="sm" loading={busy === model.id} onClick={() => void act(model.id, () => invoke('dashboard:load', model.id))}>{copy.loadNow}</Button>)}
                  {model.mode !== 'always' && <Button size="sm" loading={busy === model.id} onClick={() => void act(model.id, () => invoke('dashboard:set-mode', model.id, 'always' satisfies ModelMode))}>{copy.alwaysOn}</Button>}
                  {model.mode !== 'swap' && model.mode !== 'iced' && <Button size="sm" loading={busy === model.id} onClick={() => void act(model.id, () => invoke('dashboard:set-mode', model.id, 'swap' satisfies ModelMode))}>{copy.onDemand}</Button>}
                  {model.mode === 'iced'
                    ? <Button size="sm" loading={busy === model.id} onClick={() => void act(model.id, () => invoke('dashboard:set-mode', model.id, 'swap' satisfies ModelMode))}>{copy.thaw}</Button>
                    : <Button size="sm" loading={busy === model.id} onClick={() => void act(model.id, () => invoke('dashboard:set-mode', model.id, 'iced' satisfies ModelMode))}>{copy.ice}</Button>}
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
