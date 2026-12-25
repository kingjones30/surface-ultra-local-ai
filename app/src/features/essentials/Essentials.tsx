import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, preview } from '../../bridge';
import { essentialsCopy } from '../../copy/essentials';
import { Button } from '../../components/Button';
import { Card, Chip, PageFooter, SectionHeader } from '../../components/Card';
import { Icon, Spinner } from '../../components/Icon';
import { ProgressBar } from '../../components/Feedback';
import type { RunFn } from '../../types';
import { engineProgressText, useEngine } from '../engine/useEngine';

const WINGET = essentialsCopy.items;

export function Essentials({ run, busy, go, onInstalled }: { run: RunFn; busy: string; go: () => void; onInstalled?: () => void }) {
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<string[]>([]);
  const engine = useEngine();
  const refresh = useCallback(async () => {
    if (preview) return {} as Record<string, boolean>;
    try {
      const r = await invoke<{ id: string; installed: boolean }[]>('winget:status');
      const next = Object.fromEntries(r.map((x) => [x.id, x.installed]));
      setStatus(next);
      return next;
    } catch { return {} as Record<string, boolean>; }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const installOne = async (id: string) => {
    await invoke('winget:install', id);
    const next = await refresh();
    onInstalled?.();  // the stepper and sidebar count installs too
    setFailed((list) => (next[id] ? list.filter((x) => x !== id) : [...new Set([...list, id])]));
  };
  const install = (id: string) => run(id, () => installOne(id));
  const installEngine = () => run('engine', async () => {
    const ok = await engine.download();
    onInstalled?.();
    setFailed((list) => (ok ? list.filter((x) => x !== 'engine') : [...new Set([...list, 'engine'])]));
  });
  const installAll = () => run('all', async () => {
    for (const w of WINGET) if (!status[w.id]) await installOne(w.id);
    if (!engine.status?.present && engine.status?.published) {
      const ok = await engine.download();
      if (!ok) setFailed((list) => [...new Set([...list, 'engine'])]);
    }
  });

  const installingAll = busy === 'all';
  const engineReady = engine.status?.present === true;
  const total = WINGET.length + 1;
  const installedCount = WINGET.filter((w) => status[w.id]).length + (engineReady ? 1 : 0);
  const overallPct = useMemo(() => {
    if (installingAll) return Math.round(((installedCount + 0.5) / total) * 100);
    return Math.round((installedCount / total) * 100);
  }, [installingAll, installedCount, total]);
  const engineShown = engineProgressText(engine.progress);

  return (
    <section>
      <SectionHeader eyebrow={essentialsCopy.eyebrow} title={essentialsCopy.title} desc={essentialsCopy.desc} />
      <div className="grid essentials-grid">
        {WINGET.map((w, i) => {
          const installed = status[w.id];
          const installing = busy === w.id || (installingAll && !installed && !engine.installing);
          return (
            <Card key={w.id} delay={i * 0.07} hover>
              <h3>{w.label}</h3><p>{w.desc}</p>
              <div className="card-foot">
                {preview ? <Chip tone="muted">{essentialsCopy.unknown}</Chip>
                  : installing ? <Chip><Spinner size={13} /> {essentialsCopy.installing}</Chip>
                  : installed === undefined ? <Chip tone="muted">{essentialsCopy.checking}</Chip>
                  : installed ? <Chip tone="ok"><Icon name="checkmark" size={13} strokeWidth={2.5} /> {essentialsCopy.installed}</Chip>
                  : <Chip tone="warn">{failed.includes(w.id) ? essentialsCopy.failed : essentialsCopy.missing}</Chip>}
                <Button variant="primary" loading={installing} disabled={!!busy || installed}
                  onClick={() => install(w.id)}>{installed ? essentialsCopy.installed : essentialsCopy.install}</Button>
              </div>
            </Card>
          );
        })}
        <Card delay={WINGET.length * 0.07} hover>
          <h3>{essentialsCopy.engine.label}</h3><p>{essentialsCopy.engine.desc}</p>
          {engine.installing && (
            <div className="overall" role="status">
              <span className="fine">{engineShown?.text ?? essentialsCopy.engine.starting}</span>
              <ProgressBar value={engineShown?.value ?? 2} label={essentialsCopy.engine.label} />
            </div>
          )}
          <div className="card-foot">
            {preview ? <Chip tone="muted">{essentialsCopy.unknown}</Chip>
              : engine.installing ? <Chip><Spinner size={13} /> {essentialsCopy.engine.downloading}</Chip>
              : engine.status === null ? <Chip tone="muted">{essentialsCopy.checking}</Chip>
              : engineReady ? <Chip tone="ok"><Icon name="checkmark" size={13} strokeWidth={2.5} /> {essentialsCopy.installed}</Chip>
              : !engine.status.published ? <Chip tone="muted">{essentialsCopy.engine.unpublished}</Chip>
              : <Chip tone="warn">{failed.includes('engine') ? essentialsCopy.failed : essentialsCopy.missing}</Chip>}
            <Button variant="primary" loading={engine.installing} disabled={!!busy || engineReady || engine.status?.published === false}
              onClick={() => installEngine()}>{engineReady ? essentialsCopy.installed : essentialsCopy.engine.download}</Button>
          </div>
          {engine.error && <p className="fine warn">{engine.error}</p>}
        </Card>
      </div>
      {(installingAll || installedCount > 0) && (
        <div className="overall" role="status">
          <span>{installingAll ? essentialsCopy.progressBusy(installedCount, total) : essentialsCopy.progressIdle(installedCount, total)}</span>
          <ProgressBar value={overallPct} label="Essentials installed" />
          <b>{overallPct}%</b>
        </div>
      )}
      {failed.length > 0 && !busy && <p className="warn">{essentialsCopy.failedHint}</p>}
      <PageFooter>
        <Button disabled={!!busy} loading={installingAll} onClick={() => void installAll()}>{essentialsCopy.installAll}</Button>
        <Button variant="primary" onClick={go}>{essentialsCopy.continue}<Icon name="arrow" size={17} /></Button>
      </PageFooter>
    </section>
  );
}
