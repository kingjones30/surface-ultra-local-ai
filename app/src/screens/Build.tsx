import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { BuildEvent, GateReport, ReportSummary } from '../../electron/buildEvents';
import { bridge, invoke, preview, type Recipe } from '../bridge';
import { Button } from '../components/Button';
import { Chip, SectionHeader } from '../components/Card';
import { Drawer } from '../components/Drawer';
import { Icon, Spinner } from '../components/Icon';
import { fmtGB } from '../lib/format';
import { familyGradient } from '../lib/models';
import { gateLabel, measureRows, presentPhase, reduceBuildEvents, type TimelineEntry, type TimelineStatus } from '../lib/buildTimeline';

interface BuildSnapshot {
  running: boolean;
  started: boolean;
  dryRun: boolean;
  stopped: boolean;
  exitCode: number | null;
  error: string | null;
  events: BuildEvent[];
  log: string[];
  seq: number;
}

const IDLE: BuildSnapshot = {
  running: false, started: false, dryRun: false, stopped: false, exitCode: null, error: null, events: [], log: [], seq: 0,
};

function when(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
}

function recipeBytes(recipe: Recipe): number {
  return recipe.files.reduce((sum, file) => sum + (Number.isFinite(file.size) ? file.size : 0), 0);
}

function StatusIcon({ status }: { status: TimelineStatus }) {
  if (status === 'running') return <Spinner size={15} />;
  if (status === 'ok') {
    return (
      <motion.span initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 320, damping: 18 }}>
        <Icon name="checkmark" size={15} strokeWidth={2.5} />
      </motion.span>
    );
  }
  return <Icon name="x" size={15} strokeWidth={2.5} />;
}

function GateGrid({ report }: { report: GateReport | null }) {
  if (!report) return <p className="muted">No measurements yet.</p>;
  if (!report.gates.length) return <p className="muted">The report listed no gates.</p>;
  return (
    <div className="gate-grid">
      {report.gates.map((gate) => {
        const rows = measureRows(gate.measured, gate.threshold);
        const word = gate.status === 'pass' ? 'Pass' : gate.status === 'fail' ? 'Fail' : 'Skip';
        return (
          <article key={gate.id} className={`card gate-tile ${gate.status}`}>
            <div className="gate-top">
              <h3>{gateLabel(gate.id)}</h3>
              <span className={`gate-word ${gate.status}`}>{word}</span>
            </div>
            {rows.length > 0 && (
              <ul className="gate-nums">
                {rows.map((row) => (
                  <li key={row.key}><b>{row.key}</b> {row.measured} <span>/ {row.threshold}</span></li>
                ))}
              </ul>
            )}
            {gate.detail && <p>{gate.detail}</p>}
            {gate.durationMs > 0 && <p className="fine muted">{Math.round(gate.durationMs)} ms</p>}
          </article>
        );
      })}
    </div>
  );
}

function Timeline({ entries, follow }: { entries: TimelineEntry[]; follow?: boolean }) {
  const endRef = useRef<HTMLLIElement>(null);
  useEffect(() => { if (follow) endRef.current?.scrollIntoView({ block: 'nearest' }); }, [entries.length, follow]);
  if (!entries.length) return <p className="muted">Waiting for the first step.</p>;
  return (
    <ol className="timeline" aria-label="Build progress">
      {entries.map((entry, index) => (
        <motion.li key={entry.key} className="tl-item" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}
          ref={index === entries.length - 1 ? endRef : undefined}>
          <span className="tl-rail" aria-hidden="true" />
          <span className={`tl-icon ${entry.status}`}><StatusIcon status={entry.status} /></span>
          <div>
            <div className="tl-title">{entry.title}</div>
            {entry.kind === 'agent' && entry.toolCalls !== undefined && (
              <p className="tl-detail">{entry.toolCalls === 1 ? '1 tool call' : `${entry.toolCalls} tool calls`}</p>
            )}
            {entry.detail && <p className="tl-detail">{entry.detail}</p>}
          </div>
        </motion.li>
      ))}
    </ol>
  );
}

function ResultMark({ ok }: { ok: boolean }) {
  return (
    <motion.div className={`build-mark ${ok ? 'ok' : 'bad'}`} initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 280, damping: 18 }}>
      {ok ? (
        <svg viewBox="0 0 48 48" width="36" height="36" aria-hidden="true">
          <motion.path d="M14 25 l7 7 l13 -16" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, ease: 'easeOut' }} />
        </svg>
      ) : <Icon name="x" size={28} strokeWidth={2.5} />}
    </motion.div>
  );
}

export function BuildWithCopilot({ recipes }: { recipes: Recipe[] }) {
  const [recipeId, setRecipeId] = useState(recipes[0]?.id ?? '');
  const [model, setModel] = useState('');
  const [attempts, setAttempts] = useState('5');
  const [budget, setBudget] = useState('90');
  const [formError, setFormError] = useState('');
  const [view, setView] = useState<BuildSnapshot>(IDLE);
  const [reports, setReports] = useState<ReportSummary[] | null>(null);
  const [reportError, setReportError] = useState('');
  const [openReport, setOpenReport] = useState<GateReport | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [openMsg, setOpenMsg] = useState('');
  const seen = useRef(0);

  useEffect(() => {
    if (recipeId && recipes.some((recipe) => recipe.id === recipeId)) return;
    setRecipeId(recipes[0]?.id ?? '');
  }, [recipes, recipeId]);

  const applySnapshot = (snap: BuildSnapshot) => {
    if (snap.seq < seen.current) return;
    seen.current = snap.seq;
    setView(snap);
  };

  const refreshReports = () => {
    if (preview) return;
    invoke<ReportSummary[]>('build:reports').then((items) => { setReports(items); setReportError(''); }).catch(() => setReportError('Could not read past reports.'));
  };

  useEffect(() => {
    if (preview || !bridge) return;
    let cancel = false;
    const pull = () => {
      invoke<BuildSnapshot>('build:snapshot').then((snap) => { if (!cancel) applySnapshot(snap); }).catch(() => undefined);
    };
    const off = bridge.onBuild((msg) => {
      pull();
      if (msg && typeof msg === 'object' && (msg as { kind?: string }).kind === 'exit') refreshReports();
    });
    pull();
    refreshReports();
    return () => { cancel = true; off(); };
  }, []);

  const timeline = useMemo(() => reduceBuildEvents(view.events), [view.events]);
  const phase = presentPhase({ running: view.running, started: view.started, dryRun: view.dryRun, stopped: view.stopped, done: timeline.done });
  const selected = recipes.find((recipe) => recipe.id === recipeId) ?? null;
  const live = phase === 'running' || phase === 'stopping';

  const launch = async (dryRun: boolean) => {
    if (preview) { setFormError('Unavailable in preview.'); return; }
    if (!recipeId) { setFormError('Pick a recipe from the catalog.'); return; }
    if (!model.trim()) { setFormError('Enter a Copilot model id.'); return; }
    if (!/^\d+$/.test(attempts.trim()) || !/^\d+$/.test(budget.trim())) {
      setFormError('Attempts and time budget must be whole numbers, 0 or more.');
      return;
    }
    setFormError('');
    setOpenMsg('');
    const res = await invoke<{ ok: boolean; error?: string }>('build:start', {
      recipe: recipeId, model: model.trim(), maxAttempts: attempts.trim(), timeBudgetMin: budget.trim(), dryRun,
    });
    if (!res.ok) { setFormError(res.error ?? 'Could not start.'); return; }
    const snap = await invoke<BuildSnapshot>('build:snapshot');
    applySnapshot(snap);
  };

  const stop = async () => {
    await invoke('build:stop');
    const snap = await invoke<BuildSnapshot>('build:snapshot');
    applySnapshot(snap);
  };

  const tryAgain = async () => {
    setFormError('');
    setOpenMsg('');
    if (!preview) {
      const res = await invoke<{ ok: boolean; error?: string }>('build:reset');
      if (!res.ok) { setFormError(res.error ?? 'Could not reset.'); return; }
      const snap = await invoke<BuildSnapshot>('build:snapshot');
      applySnapshot(snap);
    }
  };

  const openCopilot = async () => {
    if (preview) { setOpenMsg('Unavailable in preview.'); return; }
    const res = await invoke<{ ok: boolean; error?: string }>('copilot:open');
    setOpenMsg(res.ok ? '' : (res.error ?? 'Could not open GitHub Copilot.'));
  };

  const showReport = async (file: string) => {
    if (preview) return;
    const report = await invoke<GateReport | null>('build:report', file);
    if (!report) { setReportError('Could not read that report.'); return; }
    setReportError('');
    setOpenReport(report);
  };

  const dryDetail = timeline.entries.find((entry) => entry.title === 'Dry run')?.detail;
  const titleFor = (id: string) => recipes.find((recipe) => recipe.id === id)?.title ?? id;

  return (
    <section>
      <SectionHeader title="Build with Copilot" desc="Copilot does the setup work. It can only use Super Ultra's safe tools. Super Ultra measures every result and undoes changes if the standard is not met." />
      {preview && <div className="card wide notice"><p>Unavailable in preview. A build runs in the installed app.</p></div>}

      {phase === 'success' && (
        <div className="card wide build-result" role="status">
          <ResultMark ok />
          <h3>The standard was met</h3>
          <p>{timeline.done?.summary}</p>
          <div className="row">
            <Button variant="primary" type="button" onClick={openCopilot}><Icon name="copilot" size={16} />Open Copilot</Button>
          </div>
          {openMsg && <p className="warn">{openMsg}</p>}
        </div>
      )}

      {phase === 'failed' && (
        <div className="card wide build-result" role="status">
          <ResultMark ok={false} />
          <h3>The standard was not met</h3>
          <p>{timeline.done?.summary || view.error || 'The build did not finish.'}</p>
          <h3 className="subhead">What was undone</h3>
          {timeline.rollbacks.length === 0
            ? <p>No rollback was reported.</p>
            : <ul className="rollback-list">{timeline.rollbacks.map((item) => (
              <li key={`${item.at}-${item.reverted}`}>{item.reverted === 0 ? 'Nothing was undone.' : item.reverted === 1 ? 'Undid 1 change.' : `Undid ${item.reverted} changes.`}</li>
            ))}</ul>}
          <Button type="button" onClick={tryAgain}><Icon name="retry" size={16} />Try again</Button>
        </div>
      )}

      {phase === 'stopped' && (
        <div className="card wide build-result" role="status">
          <ResultMark ok={false} />
          <h3>Stopped</h3>
          <p>The build process was stopped. Stopping it does not undo changes by itself.</p>
          <h3 className="subhead">What was undone</h3>
          {timeline.rollbacks.length === 0
            ? <p>No rollback was reported.</p>
            : <ul className="rollback-list">{timeline.rollbacks.map((item) => (
              <li key={`${item.at}-${item.reverted}`}>{item.reverted === 0 ? 'Nothing was undone.' : item.reverted === 1 ? 'Undid 1 change.' : `Undid ${item.reverted} changes.`}</li>
            ))}</ul>}
          <Button type="button" onClick={tryAgain}><Icon name="retry" size={16} />Try again</Button>
        </div>
      )}

      {phase === 'dry-run' && (
        <div className="card wide build-result" role="status">
          <h3>Dry run finished</h3>
          <p>Nothing was changed.</p>
          {dryDetail && <pre className="log">{dryDetail}</pre>}
          <Button type="button" onClick={tryAgain}><Icon name="retry" size={16} />Back to setup</Button>
        </div>
      )}

      {(phase === 'success' || phase === 'failed' || phase === 'dry-run' || phase === 'stopped') && timeline.report && (
        <div className="card wide">
          <h3>Final measurements</h3>
          <GateGrid report={timeline.report} />
        </div>
      )}

      {live && (
        <div className="card wide">
          <div className="build-live-head">
            <h3>{phase === 'stopping' ? 'Stopping…' : 'Working'}</h3>
            <div className="row">
              <Button variant="danger" type="button" onClick={stop} disabled={phase === 'stopping'}><Icon name="x" size={15} />Stop</Button>
              <Button type="button" onClick={() => setLogOpen(true)}><Icon name="logs" size={15} />Progress log</Button>
            </div>
          </div>
          <p className="muted">Copilot is doing the setup. Each measurement is checked here.</p>
          <GateGrid report={timeline.report} />
          <Timeline entries={timeline.entries} follow />
        </div>
      )}

      {(phase === 'success' || phase === 'failed' || phase === 'stopped' || phase === 'dry-run') && timeline.entries.length > 0 && (
        <div className="card wide">
          <div className="build-live-head">
            <h3>What happened</h3>
            <Button type="button" onClick={() => setLogOpen(true)}><Icon name="logs" size={15} />Progress log</Button>
          </div>
          <Timeline entries={timeline.entries} />
        </div>
      )}

      {!live && (
        <div className="card wide">
          <h3>Setup</h3>
          {!recipes.length && <p>No recipes could be read.</p>}
          <div className="build-form">
            <label className="span-2">Recipe
              <select value={recipeId} onChange={(e) => setRecipeId(e.target.value)} disabled={!recipes.length}>
                {recipes.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.title}</option>)}
              </select>
            </label>
            {selected && (
              <div className="build-recipe span-2">
                <div className="model-band" style={{ background: `linear-gradient(120deg, ${familyGradient(selected)[0]}, ${familyGradient(selected)[1]})` }}>
                  <span className="model-band-title">{selected.title}</span>
                </div>
                <div className="build-recipe-body">
                  <p>{selected.summary}</p>
                  {selected.highlight && <span className="highlight-pill"><Icon name="gauge" size={14} />{selected.highlight}</span>}
                  <div className="chip-row">
                    <Chip><Icon name="disk" size={13} />{fmtGB(recipeBytes(selected))} to download</Chip>
                    <Chip><Icon name="memory" size={13} />About {selected.memoryGB} GB when loaded</Chip>
                  </div>
                </div>
              </div>
            )}
            <label className="span-2">Copilot model
              <input value={model} onChange={(e) => setModel(e.target.value)} autoComplete="off" spellCheck={false} placeholder="Model id" />
              <span className="field-note fine muted">Use a model your Copilot plan offers, as listed by /model in Copilot CLI.</span>
            </label>
            <label>Attempts
              <input value={attempts} onChange={(e) => setAttempts(e.target.value)} inputMode="numeric" />
            </label>
            <label>Time budget (minutes)
              <input value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="numeric" />
            </label>
          </div>
          {formError && <p className="warn">{formError}</p>}
          <div className="row">
            <Button variant="primary" type="button" onClick={() => launch(false)} disabled={preview}><Icon name="wand" size={16} />Start build</Button>
            <Button type="button" onClick={() => launch(true)} disabled={preview}>Dry run</Button>
          </div>
          <p className="fine muted">A dry run prints the plan and changes nothing. Attempts default to 5. The time budget defaults to 90 minutes.</p>
        </div>
      )}

      <div className="card wide">
        <h3>Past reports</h3>
        {preview && <p>Past reports are unavailable in preview.</p>}
        {!preview && reportError && <p className="warn">{reportError}</p>}
        {!preview && reports === null && <p className="muted">Reading reports…</p>}
        {!preview && reports && reports.length === 0 && <p className="muted">No reports yet. A finished build writes one here.</p>}
        {!preview && reports && reports.length > 0 && (
          <div className="report-list">
            {reports.map((item) => (
              <button type="button" key={item.file} className="report-row" onClick={() => showReport(item.file)}>
                <span>{titleFor(item.recipe)}</span>
                <span className={item.pass ? 'ok' : 'warn'}>{item.pass ? 'Passed' : 'Failed'}</span>
                <span className="muted">{when(item.finishedAt)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <AnimatePresence>
        {logOpen && (
          <Drawer key="build-log" title="Progress log" close={() => setLogOpen(false)}>
            <pre className="log">{view.log.length ? view.log.join('\n') : 'No progress yet.'}</pre>
          </Drawer>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {openReport && (
          <Drawer key="build-report" title={titleFor(openReport.recipe)} close={() => setOpenReport(null)} wide>
            <p className={openReport.pass ? 'ok' : 'warn'}>{openReport.pass ? 'Passed' : 'Failed'}</p>
            <p className="fine muted">{when(openReport.startedAt)} – {when(openReport.finishedAt)}</p>
            <GateGrid report={openReport} />
          </Drawer>
        )}
      </AnimatePresence>
    </section>
  );
}
