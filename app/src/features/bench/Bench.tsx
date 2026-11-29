import { useEffect, useMemo, useState } from 'react';
import { bridge, invoke, preview, type Recipe } from '../../bridge';
import { Button } from '../../components/Button';
import { Card, SectionHeader } from '../../components/Card';
import { Field, Select } from '../../components/Controls';
import { benchCopy } from './copy';
import { CompareChart, HistoryChart } from './charts';
import type { BenchKind, BenchRun } from '../../../electron/features/bench/parse';
import { compareKind, historyPoints } from '../../../electron/features/bench/series';
import './bench.css';

const KINDS: { id: BenchKind; label: string }[] = [
  { id: 'prose', label: benchCopy.prose },
  { id: 'codeEdit', label: benchCopy.codeEdit },
  { id: 'longPrompt', label: benchCopy.longPrompt },
];

function when(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
}

function num(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

export function BenchLab({ recipes }: { recipes: Recipe[] }) {
  const [runs, setRuns] = useState<BenchRun[]>([]);
  const [expected, setExpected] = useState<Record<string, Partial<Record<BenchKind, number>>>>({});
  const [standardErrors, setStandardErrors] = useState<{ id: string; error: string }[]>([]);
  const [recipe, setRecipe] = useState('');
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [kind, setKind] = useState<BenchKind>('prose');

  const refresh = async () => {
    const [listed, standards] = await Promise.all([
      invoke<BenchRun[]>('bench:list'),
      invoke<{ expected: Record<string, Partial<Record<BenchKind, number>>>; errors: { id: string; error: string }[] }>('bench:standards'),
    ]);
    setRuns(listed);
    setExpected(standards.expected);
    setStandardErrors(standards.errors.filter((item) => item.id || item.error));
  };

  useEffect(() => {
    if (preview) return;
    void refresh().catch((err) => setNote(err instanceof Error ? err.message : String(err)));
    invoke<{ running: boolean; recipe: string | null; log: string[] }>('bench:status').then((status) => {
      setRunning(status.running);
      setLog(status.log ?? []);
      if (status.recipe) setRecipe(status.recipe);
    }).catch(() => undefined);
    invoke<{ running: boolean; loaded?: string[] }>('router:status').then((router) => {
      const loaded = router.loaded?.[0];
      if (loaded) setRecipe((current) => current || loaded);
    }).catch(() => undefined);
    if (!bridge) return;
    const offLog = bridge.on('bench:log', (payload) => {
      const line = (payload as { line?: string })?.line;
      if (line) setLog((rows) => [...rows, line].slice(-200));
    });
    const offDone = bridge.on('bench:done', () => {
      setRunning(false);
      void refresh().catch(() => undefined);
    });
    return () => { offLog(); offDone(); };
  }, []);

  useEffect(() => {
    if (!recipe && recipes[0]) setRecipe(recipes[0].id);
  }, [recipe, recipes]);

  const options = useMemo(() => {
    const ids = new Set(recipes.map((item) => item.id));
    for (const run of runs) ids.add(run.recipe);
    return [...ids];
  }, [recipes, runs]);

  const history = KINDS.map((item) => ({ name: item.label, points: historyPoints(runs, recipe, item.id) }));
  const bars = compareKind(runs, expected, kind);

  const run = async () => {
    setNote('');
    setLog([]);
    const result = await invoke<{ ok: boolean; error?: string }>('bench:start', recipe);
    if (!result.ok) { setNote(result.error || 'The benchmark did not start.'); return; }
    setRunning(true);
  };

  const exp = async (format: 'csv' | 'md', runId?: string) => {
    const result = await invoke<{ ok: boolean; canceled?: boolean; error?: string }>('bench:export', { format, runId });
    if (result.canceled) return;
    setNote(result.ok ? benchCopy.saved : (result.error || 'Could not export.'));
  };

  return (
    <section>
      <SectionHeader eyebrow={benchCopy.eyebrow} title={benchCopy.title} desc={benchCopy.desc} />
      {preview && <p className="muted">{benchCopy.preview}</p>}
      <Card>
        <div className="build-form">
          <Field label={benchCopy.model} note={benchCopy.modelNote}>
            <Select value={recipe} onChange={(event) => setRecipe(event.target.value)} disabled={preview || running}>
              {options.map((id) => <option key={id} value={id}>{recipes.find((item) => item.id === id)?.title ?? id}</option>)}
            </Select>
          </Field>
        </div>
        <div className="row">
          <Button variant="primary" disabled={preview || !recipe || running} loading={running} onClick={() => { void run(); }}>{benchCopy.run}</Button>
          {running && <Button onClick={() => { void invoke('bench:stop'); }}>{benchCopy.stop}</Button>}
        </div>
        {note && <p className={note === benchCopy.saved ? 'ok' : 'warn'}>{note}</p>}
      </Card>
      <Card>
        <h3>{benchCopy.log}</h3>
        <pre className="log bench-log">{log.length ? log.join('\n') : benchCopy.logEmpty}</pre>
      </Card>
      <Card>
        <h3>{benchCopy.history}</h3>
        {preview || !runs.length ? <p className="muted">{preview ? benchCopy.preview : benchCopy.empty}</p> : <HistoryChart series={history} />}
      </Card>
      <Card>
        <div className="build-live-head">
          <h3>{benchCopy.compare}</h3>
          <Select value={kind} onChange={(event) => setKind(event.target.value as BenchKind)} aria-label={benchCopy.compare}>
            {KINDS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </Select>
        </div>
        {preview || !runs.length ? <p className="muted">{preview ? benchCopy.preview : benchCopy.empty}</p> : <CompareChart rows={bars} kind={KINDS.find((item) => item.id === kind)?.label ?? kind} />}
        {bars.some((row) => row.documented === null) && !preview && runs.length > 0 && <p className="fine muted">{benchCopy.noDocumented}</p>}
        {standardErrors.length > 0 && <p className="warn">{benchCopy.standardsIssue}</p>}
      </Card>
      <Card>
        <div className="row">
          <Button disabled={preview || !runs.length} onClick={() => { void exp('csv'); }}>{benchCopy.exportCsv}</Button>
          <Button disabled={preview || !runs.length} onClick={() => { void exp('md'); }}>{benchCopy.exportMd}</Button>
        </div>
        <table className="bench-table">
          <thead>
            <tr>
              <th>{benchCopy.when}</th>
              <th>{benchCopy.model}</th>
              {KINDS.map((item) => <th key={item.id}>{item.label}</th>)}
              <th>{benchCopy.engine}</th>
              <th>{benchCopy.driver}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {[...runs].reverse().map((item) => (
              <tr key={item.id}>
                <td>{when(item.at)}</td>
                <td>{item.recipe}{item.error ? <small className="warn" style={{ display: 'block' }}>{item.error}</small> : null}</td>
                {KINDS.map((kindId) => {
                  const row = item.kinds[kindId.id];
                  return (
                    <td key={kindId.id} className="num">
                      <div className="bench-kind">
                        <span>{row?.error ? row.error : num(row?.genTokS)}</span>
                        {row && !row.error && <span className="fine muted">{benchCopy.prompt} {num(row.promptTokS)}</span>}
                        {row?.draftAccept !== null && row?.draftAccept !== undefined && <span className="fine muted">{benchCopy.draft} {Math.round(row.draftAccept * 100)}%</span>}
                      </div>
                    </td>
                  );
                })}
                <td>{item.engineBuild ?? item.engineNote ?? '—'}</td>
                <td>{item.driver ?? item.driverNote ?? '—'}</td>
                <td>
                  <div className="row">
                    <Button disabled={preview} onClick={() => { void exp('csv', item.id); }}>{benchCopy.exportOneCsv}</Button>
                    <Button disabled={preview} onClick={() => { void exp('md', item.id); }}>{benchCopy.exportOneMd}</Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!runs.length && <p className="muted">{preview ? benchCopy.preview : benchCopy.empty}</p>}
      </Card>
    </section>
  );
}
