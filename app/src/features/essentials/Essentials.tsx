import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, preview } from '../../bridge';
import { essentialsCopy } from '../../copy/essentials';
import { Button } from '../../components/Button';
import { Card, Chip, PageFooter, SectionHeader } from '../../components/Card';
import { Icon, Spinner } from '../../components/Icon';
import { ProgressBar } from '../../components/Feedback';
import type { RunFn } from '../../types';

const WINGET = essentialsCopy.items;

export function Essentials({ run, busy, go }: { run: RunFn; busy: string; go: () => void }) {
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const refresh = useCallback(() => {
    if (!preview) invoke<any[]>('winget:status').then((r) => setStatus(Object.fromEntries(r.map((x) => [x.id, x.installed])))).catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);
  const install = (id: string) => run(id, async () => { await invoke('winget:install', id); refresh(); });
  const installingAll = busy === 'all';
  const installedCount = WINGET.filter((w) => status[w.id]).length;
  const overallPct = useMemo(() => {
    if (installingAll) return Math.round(((installedCount + 0.5) / WINGET.length) * 100);
    return Math.round((installedCount / WINGET.length) * 100);
  }, [installingAll, installedCount]);

  return (
    <section>
      <SectionHeader eyebrow={essentialsCopy.eyebrow} title={essentialsCopy.title} desc={essentialsCopy.desc} />
      <div className="grid essentials-grid">
        {WINGET.map((w, i) => {
          const installed = status[w.id];
          const installing = busy === w.id || (installingAll && !installed);
          return (
            <Card key={w.id} delay={i * 0.07} hover>
              <h3>{w.label}</h3><p>{w.desc}</p>
              <div className="card-foot">
                {preview ? <Chip tone="muted">{essentialsCopy.unknown}</Chip>
                  : installing ? <Chip><Spinner size={13} /> {essentialsCopy.installing}</Chip>
                  : installed === undefined ? <Chip tone="muted">{essentialsCopy.checking}</Chip>
                  : installed ? <Chip tone="ok"><Icon name="checkmark" size={13} strokeWidth={2.5} /> {essentialsCopy.installed}</Chip>
                  : <Chip tone="warn">{essentialsCopy.missing}</Chip>}
                <Button variant="primary" loading={installing} disabled={!!busy || installed}
                  onClick={() => install(w.id)}>{installed ? essentialsCopy.installed : essentialsCopy.install}</Button>
              </div>
            </Card>
          );
        })}
      </div>
      {(installingAll || installedCount > 0) && (
        <div className="overall" role="status">
          <span>{installingAll ? essentialsCopy.progressBusy(installedCount, WINGET.length) : essentialsCopy.progressIdle(installedCount, WINGET.length)}</span>
          <ProgressBar value={overallPct} label="Essentials installed" />
          <b>{overallPct}%</b>
        </div>
      )}
      <PageFooter>
        <Button disabled={!!busy} onClick={() => run('all', async () => { for (const w of WINGET) if (!status[w.id]) await invoke('winget:install', w.id); refresh(); })}>{essentialsCopy.installAll}</Button>
        <Button variant="primary" onClick={go}>{essentialsCopy.continue}<Icon name="arrow" size={17} /></Button>
      </PageFooter>
    </section>
  );
}
