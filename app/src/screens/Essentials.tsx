import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, preview } from '../bridge';
import { Button } from '../components/Button';
import { Card, Chip, PageFooter, SectionHeader } from '../components/Card';
import { Icon, Spinner } from '../components/Icon';
import type { RunFn } from '../types';

const WINGET = [
  { id: 'GitHub.CopilotApp', label: 'GitHub Copilot app', desc: 'The app you will chat in.' },
  { id: 'GitHub.Copilot', label: 'GitHub Copilot CLI', desc: 'Copilot in the terminal, if you want it.' },
  { id: 'Git.Git', label: 'Git', desc: 'Downloads and manages code.' },
  { id: 'Python.Python.3.13', label: 'Python 3.13', desc: 'Needed to add local models to Copilot.' },
];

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
      <SectionHeader title="Install the essentials" desc="Clicking an install button means accepting that package's licence. Windows may ask for permission — that prompt comes from the package, not from this app." />
      <div className="grid essentials-grid">
        {WINGET.map((w, i) => {
          const installed = status[w.id]; const installing = busy === w.id || (installingAll && !installed);
          return (
            <Card key={w.id} delay={i * 0.07} hover>
              <h3>{w.label}</h3><p>{w.desc}</p>
              <div className="card-foot">
                {preview ? <Chip tone="muted">Unknown in preview</Chip>
                  : installing ? <Chip><Spinner size={13} /> Installing…</Chip>
                  : installed === undefined ? <Chip tone="muted">Checking…</Chip>
                  : installed ? <Chip tone="ok"><Icon name="checkmark" size={13} strokeWidth={2.5} /> Installed</Chip>
                  : <Chip tone="warn">Not installed</Chip>}
                <Button variant="primary" loading={installing} disabled={!!busy || installed}
                  onClick={() => install(w.id)}>{installed ? 'Installed' : 'Install'}</Button>
              </div>
            </Card>
          );
        })}
      </div>
      {(installingAll || installedCount > 0) && (
        <div className="overall" role="status">
          <span>{installingAll ? `Installing everything — ${installedCount} of ${WINGET.length} done` : `${installedCount} of ${WINGET.length} installed`}</span>
          <div className="bar"><span style={{ width: `${overallPct}%` }} /></div><b>{overallPct}%</b>
        </div>
      )}
      <PageFooter>
        <Button disabled={!!busy} onClick={() => run('all', async () => { for (const w of WINGET) if (!status[w.id]) await invoke('winget:install', w.id); refresh(); })}>Install everything</Button>
        <Button variant="primary" onClick={go}>Continue<Icon name="arrow" size={17} /></Button>
      </PageFooter>
    </section>
  );
}
