import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { BuildEvent, GateReport, ReportSummary } from '../../../electron/buildEvents';
import { bridge, invoke, preview, type Recipe } from '../../bridge';
import { buildCopy } from '../../copy/build';
import { Button } from '../../components/Button';
import { Chip, SectionHeader } from '../../components/Card';
import { Drawer } from '../../components/Drawer';
import { Icon, Spinner } from '../../components/Icon';
import { fmtGB, fmtSpeed } from '../../lib/format';
import { familyGradient, monogramOf } from '../../lib/models';
import { AUTO_MODEL, groupCopilotModels } from '../../lib/copilotModels';
import { BUILDER_DOWNLOAD_TITLE, buildStages, downloadIsBuilder, gateLabel, gatesSummary, measureRows, presentPhase, reduceBuildEvents, type BuildTimelineState, type TimelineEntry, type TimelineStatus } from '../../lib/buildTimeline';
import { autoBuilderPick, gpuBudget, recommendBuilders, type GpuBudget } from '../../lib/fit';
import { BUILDER_AUTO, keptBuilderChoice, readBuildWith } from '../../lib/builderChoice';
import { CopilotSignIn } from './SignIn';

interface BuildSnapshot {
  running: boolean;
  started: boolean;
  dryRun: boolean;
  stopped: boolean;
  exitCode: number | null;
  error: string | null;
  /** Windows Smart App Control stopped the build tool or the engine. */
  smartAppControl?: boolean;
  events: BuildEvent[];
  log: string[];
  seq: number;
}

/** What 'build:models' answers (electron/copilotModels.ts). */
interface CopilotModelList {
  ok: boolean;
  models: string[];
  error?: string;
}

interface ModelChoices {
  state: 'reading' | 'ready' | 'failed' | 'preview';
  models: string[];
  error: string;
}

export { BUILDER_AUTO };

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

/** Steps to turn Smart App Control off, a button that opens its page, and a re-check (electron/smartAppControl.ts). */
function SmartAppControlHelp({ onClear }: { onClear: () => void }) {
  const [msg, setMsg] = useState('');
  const [checking, setChecking] = useState(false);
  const open = async () => {
    if (preview) { setMsg(buildCopy.previewBlock); return; }
    const res = await invoke<{ ok: boolean; error?: string }>('engine:open-smart-app-control').catch(() => ({ ok: false, error: '' }));
    setMsg(res.ok ? '' : (res.error || buildCopy.sacOpenFailed));
  };
  const check = async () => {
    if (preview) { setMsg(buildCopy.previewBlock); return; }
    setChecking(true);
    try {
      const res = await invoke<{ blocked: boolean }>('engine:smart-app-control');
      if (res.blocked) setMsg(buildCopy.sacStillOn);
      else { setMsg(buildCopy.sacClear); onClear(); }
    } catch {
      setMsg(buildCopy.sacStillOn);
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="card wide notice" role="alert">
      <h3>{buildCopy.sacTitle}</h3>
      <p>{buildCopy.sacBody}</p>
      <ol>{buildCopy.sacSteps.map((step) => <li key={step}>{step}</li>)}</ol>
      <p className="muted">{buildCopy.sacNote}</p>
      <div className="row">
        <Button variant="primary" type="button" onClick={open}><Icon name="shield" size={16} />{buildCopy.sacOpen}</Button>
        <Button type="button" onClick={check} disabled={checking}>{checking ? <Spinner size={15} /> : <Icon name="retry" size={16} />}{checking ? buildCopy.sacChecking : buildCopy.sacCheck}</Button>
      </div>
      {msg && <p className={msg === buildCopy.sacClear ? 'ok' : 'warn'} role="status">{msg}</p>}
    </div>
  );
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
  if (!report) return <p className="muted">{buildCopy.noMeasurements}</p>;
  if (!report.gates.length) return <p className="muted">{buildCopy.noGates}</p>;
  return (
    <div className="gate-grid">
      {report.gates.map((gate) => {
        const rows = measureRows(gate.measured, gate.threshold);
        const word = gate.status === 'pass' ? buildCopy.pass : gate.status === 'warn' ? buildCopy.warn : gate.status === 'fail' ? buildCopy.fail : buildCopy.skip;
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
  if (!entries.length) return <p className="muted">{buildCopy.waiting}</p>;
  return (
    <ol className="timeline" aria-label={buildCopy.timeline}>
      {entries.map((entry, index) => (
        <motion.li key={entry.key} className="tl-item" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}
          ref={index === entries.length - 1 ? endRef : undefined}>
          <span className="tl-rail" aria-hidden="true" />
          <span className={`tl-icon ${entry.status}`}><StatusIcon status={entry.status} /></span>
          <div>
            <div className="tl-title">{entry.title}</div>
            {entry.kind === 'agent' && entry.toolCalls !== undefined && (
              <p className="tl-detail">{entry.toolCalls === 1 ? buildCopy.toolCall : buildCopy.toolCalls(entry.toolCalls)}</p>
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

function Bar({ value, total }: { value: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (value / total) * 100)) : 0;
  return (
    <div className="mprogress-bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <motion.span initial={false} animate={{ width: `${pct}%` }} transition={{ duration: 0.4 }} />
    </div>
  );
}

/** No measurable number: a sliding block with the step name, never an invented percent. */
function IndeterminateBar() {
  return (
    <div className="mprogress-bar" aria-hidden="true">
      <motion.span initial={{ x: '-110%' }} animate={{ x: '260%' }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }} style={{ width: '38%' }} />
    </div>
  );
}

function fmtDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

export function ProgressBars({ timeline }: { timeline: BuildTimelineState }) {
  const stages = buildStages(timeline);
  const gates = gatesSummary(timeline);
  const running = stages.stages.find((stage) => stage.status === 'running');
  const download = timeline.download;
  const agent = timeline.agentProgress;
  const lastAttempt = [...timeline.entries].reverse().find((entry) => entry.kind === 'agent')?.attempt;
  const builderDownload = downloadIsBuilder(timeline);
  const downloadRunning = timeline.entries.some((entry) => entry.kind === 'step' && entry.status === 'running'
    && (entry.title === 'Download the recipe' || entry.title === BUILDER_DOWNLOAD_TITLE));
  const agentRunning = timeline.entries.some((entry) => entry.kind === 'agent' && entry.status === 'running');
  const hasAgent = agent !== null || timeline.entries.some((entry) => entry.kind === 'agent');
  const hasFailedGate = (timeline.report?.gates ?? []).some((gate) => gate.status === 'fail');
  const liveGates = timeline.gateProgress.length > 0;
  // While a measurement runs the bar counts finished checks; once it ends it shows what passed, and says what failed.
  const gatesEnded = !gates.running && (liveGates ? gates.done > 0 : (timeline.report?.gates.length ?? 0) > 0);
  const gateValue = liveGates && gates.running ? gates.done : gates.pass;
  const gateText = gates.running
    ? liveGates
      ? `${gates.done} / ${gates.total}${gates.currentLabel ? ` · ${gates.currentLabel}` : ''}${gates.currentDetail ? ` · ${gates.currentDetail}` : ''}`
      : `${gates.pass} / ${gates.total} · ${buildCopy.measuring}`
    : gatesEnded
      ? gates.fail > 0
        ? buildCopy.gatesFailed(gates.pass, gates.total, gates.firstFail ?? '', gates.fail, gates.skip)
        : buildCopy.gatesPassed(gates.pass, gates.total)
      : `${gates.pass} / ${gates.total}`;
  return (
    <div className="build-bars">
      <div className="build-bar">
        <div className="build-bar-top"><span>{buildCopy.overall}</span><span className="muted">{stages.done} / {stages.total}{running ? ` · ${running.title}` : ''}</span></div>
        <Bar value={stages.done} total={stages.total} />
      </div>
      <div className="build-bar">
        <div className="build-bar-top"><span>{builderDownload ? buildCopy.downloadBuilderBar : buildCopy.downloadBar}</span>
          {download && (download.total ?? 0) > 0 ? (
            <span className="muted">{download.state === 'error' ? buildCopy.downloadFailed : `${fmtGB(download.done ?? 0)} / ${fmtGB(download.total ?? 0)}${download.rate ? ` · ${fmtSpeed(download.rate)}` : ''}`}</span>
          ) : timeline.filesPresent ? (
            <span className="muted">{buildCopy.alreadyOnPc}</span>
          ) : download?.state === 'done' ? (
            <span className="muted">{buildCopy.downloadDone}</span>
          ) : download?.state === 'error' ? (
            <span className="warn">{buildCopy.downloadFailed}</span>
          ) : (
            <span className="muted">{download?.label && download.label !== timeline.report?.recipe ? download.label : buildCopy.waiting}</span>
          )}
        </div>
        {download && (download.total ?? 0) > 0 && download.state !== 'error'
          ? <Bar value={download.done ?? 0} total={download.total ?? 0} />
          : timeline.filesPresent && !download
            ? <Bar value={1} total={1} />
            : downloadRunning
              ? <IndeterminateBar />
              : <Bar value={0} total={1} />}
      </div>
      <div className="build-bar">
        <div className="build-bar-top"><span>{buildCopy.gatesBar}</span><span className={gatesEnded && gates.fail > 0 ? 'warn' : 'muted'}>{gateText}</span></div>
        {liveGates
          ? <Bar value={gateValue} total={gates.total} />
          : gates.running
            ? <IndeterminateBar />
            : <Bar value={gates.pass} total={gates.total} />}
      </div>
      <div className="build-bar">
        <div className="build-bar-top"><span>{buildCopy.attemptsBar}</span>
          {timeline.done?.pass && !hasAgent ? (
            <span className="muted">{buildCopy.notNeededPassed}</span>
          ) : agent && agent.total ? (
            <span className="muted">{`${buildCopy.attemptOf(agent.done ?? 0, agent.total)} · ${buildCopy.timeOf(fmtDur(agent.rate ?? 0), fmtDur(agent.budgetMs ?? 0))}${agent.label === 'Switching models' ? ` · ${buildCopy.switchingModels}` : ''}`}</span>
          ) : lastAttempt !== undefined ? (
            <span className="muted">{`Attempt ${lastAttempt}`}</span>
          ) : hasFailedGate ? (
            <span className="muted">{buildCopy.measuring}</span>
          ) : (
            <span className="muted">{buildCopy.notNeeded}</span>
          )}
        </div>
        {timeline.done?.pass && !hasAgent
          ? <Bar value={1} total={1} />
          : agent && agent.total
            ? <Bar value={agent.done ?? 0} total={agent.total} />
            : agentRunning
              ? <IndeterminateBar />
              : <Bar value={0} total={1} />}
      </div>
    </div>
  );
}

export function BuildWithCopilot({ recipes, downloaded }: { recipes: Recipe[]; downloaded: Recipe[] }) {
  const [recipeId, setRecipeId] = useState(recipes[0]?.id ?? '');
  // The setup wizard's local-model path saves 'local', so a PC set up without Copilot opens on the local model.
  const [buildWith, setBuildWith] = useState<'copilot' | 'local' | 'script'>(() => readBuildWith() ?? 'copilot');
  const [builderMode, setBuilderMode] = useState<'agent' | 'guided' | 'auto'>('auto');
  const [pcBudget, setPcBudget] = useState<GpuBudget | null>(null);
  // True once this PC's memory was read (or could not be), so Auto stops saying it is reading.
  const [pcRead, setPcRead] = useState(() => preview || !bridge);
  const downloadedIds = useMemo(() => new Set(downloaded.map((recipe) => recipe.id)), [downloaded]);
  // Measured builders first (best measured score, each in its better mode); the rest say so honestly.
  const recommended = useMemo(() => recommendBuilders(recipes, pcBudget), [recipes, pcBudget]);
  const recommendedIds = useMemo(() => new Set(recommended.map((r) => r.id)), [recommended]);
  const verified = useMemo(() => recommended.map((r) => recipes.find((x) => x.id === r.id)!).filter(Boolean), [recommended, recipes]);
  const builderChoices = useMemo(() => [
    ...verified,
    ...recipes.filter((recipe) => !recommendedIds.has(recipe.id) && downloadedIds.has(recipe.id)),
    ...recipes.filter((recipe) => !recommendedIds.has(recipe.id) && !downloadedIds.has(recipe.id)),
  ], [recipes, verified, recommendedIds, downloadedIds]);
  const autoPick = useMemo(() => autoBuilderPick(recipes, pcBudget, recipeId), [recipes, pcBudget, recipeId]);
  const autoRecipe = useMemo(() => (autoPick ? recipes.find((recipe) => recipe.id === autoPick.id) ?? null : null), [autoPick, recipes]);
  const [builderId, setBuilderId] = useState(BUILDER_AUTO);
  const [model, setModel] = useState(AUTO_MODEL);
  const [choices, setChoices] = useState<ModelChoices>(() => ({ state: preview || !bridge ? 'preview' : 'reading', models: [], error: '' }));
  const [attempts, setAttempts] = useState('5');
  const [budget, setBudget] = useState('90');
  const [formError, setFormError] = useState('');
  const [sacBlocked, setSacBlocked] = useState(false);
  // A start refused for no sign-in highlights the sign-in card.
  const [needsSignIn, setNeedsSignIn] = useState(false);
  // The user answered "Keep it as it is" for a speed below target.
  const [slowKept, setSlowKept] = useState(false);
  const [view, setView] = useState<BuildSnapshot>(IDLE);
  const [reports, setReports] = useState<ReportSummary[] | null>(null);
  const [reportError, setReportError] = useState('');
  const [openReport, setOpenReport] = useState<GateReport | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [openMsg, setOpenMsg] = useState('');
  // null: not starting. '' : starting. Text: what the start is doing first (installing the engine).
  const [starting, setStarting] = useState<string | null>(null);
  const seen = useRef(0);

  useEffect(() => {
    if (recipeId && recipes.some((recipe) => recipe.id === recipeId)) return;
    setRecipeId(recipes[0]?.id ?? '');
  }, [recipes, recipeId]);

  useEffect(() => {
    const kept = keptBuilderChoice(builderId, builderChoices);
    if (kept !== builderId) setBuilderId(kept);
  }, [builderChoices, builderId]);
  const applySnapshot = (snap: BuildSnapshot) => {
    if (snap.seq < seen.current) return;
    seen.current = snap.seq;
    setView(snap);
  };

  const refreshReports = () => {
    if (preview) return;
    invoke<ReportSummary[]>('build:reports').then((items) => { setReports(items); setReportError(''); }).catch(() => setReportError(buildCopy.reportsError));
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

  useEffect(() => {
    if (preview || !bridge) return;
    let cancel = false;
    invoke<CopilotModelList>('build:models')
      .then((res) => {
        if (cancel) return;
        setChoices(res.ok
          ? { state: 'ready', models: res.models, error: '' }
          : { state: 'failed', models: [], error: res.error ?? buildCopy.modelsError });
      })
      .catch(() => { if (!cancel) setChoices({ state: 'failed', models: [], error: buildCopy.modelsError }); });
    invoke<{ gpuMem: string | null; totalMemGB: number | null }>('system')
      .then((info) => { if (!cancel) { setPcBudget(gpuBudget(info?.gpuMem, info?.totalMemGB)); setPcRead(true); } })
      .catch(() => { if (!cancel) { setPcBudget(null); setPcRead(true); } });
    return () => { cancel = true; };
  }, []);

  const modelGroups = useMemo(() => groupCopilotModels(choices.models), [choices.models]);
  const modelNote = choices.state === 'reading' ? buildCopy.modelsReading
    : choices.state === 'failed' ? choices.error
      : choices.state === 'preview' ? buildCopy.modelsPreview
        : buildCopy.modelNote;
  const timeline = useMemo(() => reduceBuildEvents(view.events), [view.events]);
  const phase = presentPhase({ running: view.running, started: view.started, dryRun: view.dryRun, stopped: view.stopped, done: timeline.done });
  const selected = recipes.find((recipe) => recipe.id === recipeId) ?? null;
  const live = phase === 'running' || phase === 'stopping';

  const launch = async (dryRun: boolean, tuneSpeed = false) => {
    if (preview) { setFormError(buildCopy.previewBlock); return; }
    if (!recipeId) { setFormError(buildCopy.pickRecipe); return; }
    const local = buildWith === 'local';
    const script = buildWith === 'script';
    const effectiveBuilderId = builderId === BUILDER_AUTO ? (autoPick?.id ?? '') : builderId;
    if (local) {
      if (!effectiveBuilderId) { setFormError(pcRead ? buildCopy.autoBuilderNoneStart : buildCopy.autoBuilderReading); return; }
      const found = recipes.find((recipe) => recipe.id === effectiveBuilderId);
      if (!found) { setFormError(buildCopy.noDownloadedBuilder); return; }
      if (effectiveBuilderId === recipeId) { setFormError(buildCopy.builderIsTarget); return; }
    } else if (!script && !model) { setFormError(buildCopy.pickModel); return; }
    if ((!script && !/^\d+$/.test(attempts.trim())) || !/^\d+$/.test(budget.trim())) {
      setFormError(buildCopy.wholeNumbers);
      return;
    }
    setFormError('');
    setSacBlocked(false);
    setOpenMsg('');
    setSlowKept(false);
    setStarting('');
    let res: { ok: boolean; error?: string; smartAppControl?: boolean; needsSignIn?: boolean };
    try {
      if (!dryRun) {
        // A real build installs the engine first when it is missing; say so, because that takes a few minutes.
        const engine = await invoke<{ present: boolean }>('engine:status').catch(() => null);
        if (engine && !engine.present) setStarting(buildCopy.installingEngine);
      }
      res = await invoke<{ ok: boolean; error?: string; smartAppControl?: boolean; needsSignIn?: boolean }>('build:start', script
        ? { recipe: recipeId, script: true, timeBudgetMin: budget.trim(), dryRun }
        : {
            recipe: recipeId,
            model: local ? effectiveBuilderId : model,
            builderModel: local ? effectiveBuilderId : undefined,
            builderMode: local ? builderMode : undefined,
            maxAttempts: attempts.trim(), timeBudgetMin: budget.trim(), dryRun, tuneSpeed,
          });
    } catch {
      res = { ok: false };
    } finally {
      setStarting(null);
    }
    if (!res.ok && res.smartAppControl) { setSacBlocked(true); return; }
    setNeedsSignIn(res.needsSignIn === true);
    if (!res.ok) { setFormError(res.error ?? buildCopy.couldNotStart); return; }
    const snap = await invoke<BuildSnapshot>('build:snapshot');
    applySnapshot(snap);
  };

  const stop = async () => {
    await invoke('build:stop');
    const snap = await invoke<BuildSnapshot>('build:snapshot');
    applySnapshot(snap);
  };

  /** Clears the finished build; false when it could not (the error is shown). */
  const tryAgain = async (): Promise<boolean> => {
    setFormError('');
    setOpenMsg('');
    if (!preview) {
      const res = await invoke<{ ok: boolean; error?: string }>('build:reset');
      if (!res.ok) { setFormError(res.error ?? buildCopy.couldNotReset); return false; }
      const snap = await invoke<BuildSnapshot>('build:snapshot');
      applySnapshot(snap);
    }
    return true;
  };

  const openCopilot = async () => {
    if (preview) { setOpenMsg(buildCopy.previewBlock); return; }
    const res = await invoke<{ ok: boolean; error?: string }>('copilot:open');
    setOpenMsg(res.ok ? '' : (res.error ?? buildCopy.couldNotOpen));
  };

  const showReport = async (file: string) => {
    if (preview) return;
    const report = await invoke<GateReport | null>('build:report', file);
    if (!report) { setReportError(buildCopy.reportMissing); return; }
    setReportError('');
    setOpenReport(report);
  };

  /** "Let Copilot tune speed": the same build again, with a slow speed counted as a failure. */
  const tuneSpeed = async () => {
    if (await tryAgain()) await launch(false, true);
  };

  const slowGate = phase === 'success' ? timeline.report?.gates.find((gate) => gate.status === 'warn') ?? null : null;
  const dryDetail = timeline.entries.find((entry) => entry.title === 'Dry run')?.detail;
  const titleFor = (id: string) => recipes.find((recipe) => recipe.id === id)?.title ?? id;

  return (
    <section>
      <SectionHeader eyebrow={buildCopy.eyebrow} title={buildCopy.title} desc={buildCopy.desc} />
      {preview && <div className="card wide notice"><p>{buildCopy.preview}</p></div>}

      {phase === 'success' && (
        <div className="card wide build-result" role="status">
          <ResultMark ok />
          <h3>{buildCopy.met}</h3>
          <p>{timeline.done?.summary}</p>
          <div className="row">
            <Button variant="primary" type="button" onClick={openCopilot}><Icon name="copilot" size={16} />{buildCopy.open}</Button>
          </div>
          {openMsg && <p className="warn">{openMsg}</p>}
        </div>
      )}

      {slowGate && (
        <div className="card wide notice" role="status">
          <h3>{buildCopy.slow.title}</h3>
          <p>{slowGate.detail}</p>
          {slowKept ? <p className="muted">{buildCopy.slow.kept}</p> : (
            <>
              <p>{buildCopy.slow.body}</p>
              <div className="row">
                <Button variant="primary" type="button" onClick={() => setSlowKept(true)}>{buildCopy.slow.keep}</Button>
                {buildWith !== 'script' && <Button type="button" onClick={() => void tuneSpeed()}><Icon name="wand" size={16} />{buildWith === 'local' ? buildCopy.slow.tuneLocal : buildCopy.slow.tune}</Button>}
              </div>
              <p className="fine muted">{buildWith === 'script' ? buildCopy.slow.scriptNote : buildCopy.slow.tuneNote}</p>
            </>
          )}
        </div>
      )}

      {phase === 'failed' && view.smartAppControl && <SmartAppControlHelp onClear={() => undefined} />}

      {phase === 'failed' && (
        <div className="card wide build-result" role="status">
          <ResultMark ok={false} />
          <h3>{buildCopy.missed}</h3>
          <p>{timeline.done?.summary || view.error || buildCopy.notFinished}</p>
          <h3 className="subhead">{buildCopy.undone}</h3>
          {timeline.rollbacks.length === 0
            ? <p>{buildCopy.noRollback}</p>
            : <ul className="rollback-list">{timeline.rollbacks.map((item) => (
              <li key={`${item.at}-${item.reverted}`}>{item.reverted === 0 ? buildCopy.nothingUndone : item.reverted === 1 ? buildCopy.undoneOne : buildCopy.undoneMany(item.reverted)}</li>
            ))}</ul>}
          <Button type="button" onClick={tryAgain}><Icon name="retry" size={16} />{buildCopy.tryAgain}</Button>
        </div>
      )}

      {phase === 'stopped' && (
        <div className="card wide build-result" role="status">
          <ResultMark ok={false} />
          <h3>{buildCopy.stopped}</h3>
          <p>{buildCopy.stoppedBody}</p>
          <h3 className="subhead">{buildCopy.undone}</h3>
          {timeline.rollbacks.length === 0
            ? <p>{buildCopy.noRollback}</p>
            : <ul className="rollback-list">{timeline.rollbacks.map((item) => (
              <li key={`${item.at}-${item.reverted}`}>{item.reverted === 0 ? buildCopy.nothingUndone : item.reverted === 1 ? buildCopy.undoneOne : buildCopy.undoneMany(item.reverted)}</li>
            ))}</ul>}
          <Button type="button" onClick={tryAgain}><Icon name="retry" size={16} />{buildCopy.tryAgain}</Button>
        </div>
      )}

      {phase === 'dry-run' && (
        <div className="card wide build-result" role="status">
          <h3>{buildCopy.dryTitle}</h3>
          <p>{buildCopy.dryBody}</p>
          {dryDetail && <pre className="log">{dryDetail}</pre>}
          <Button type="button" onClick={tryAgain}><Icon name="retry" size={16} />{buildCopy.back}</Button>
        </div>
      )}

      {(phase === 'success' || phase === 'failed' || phase === 'dry-run' || phase === 'stopped') && timeline.report && (
        <div className="card wide">
          <h3>{buildCopy.measurements}</h3>
          <GateGrid report={timeline.report} />
        </div>
      )}

      {live && (
        <div className="card wide">
          <div className="build-live-head">
            <h3>{phase === 'stopping' ? buildCopy.stopping : buildCopy.working}</h3>
            <div className="row">
              <Button variant="danger" type="button" onClick={stop} disabled={phase === 'stopping'}><Icon name="x" size={15} />{buildCopy.stop}</Button>
              <Button type="button" onClick={() => setLogOpen(true)}><Icon name="logs" size={15} />{buildCopy.progressLog}</Button>
            </div>
          </div>
          <p className="muted">{buildCopy.workingBody}</p>
          <ProgressBars timeline={timeline} />
          <GateGrid report={timeline.report} />
          <Timeline entries={timeline.entries} follow />
        </div>
      )}

      {(phase === 'success' || phase === 'failed' || phase === 'stopped' || phase === 'dry-run') && timeline.entries.length > 0 && (
        <div className="card wide">
          <div className="build-live-head">
            <h3>{buildCopy.happened}</h3>
            <Button type="button" onClick={() => setLogOpen(true)}><Icon name="logs" size={15} />{buildCopy.progressLog}</Button>
          </div>
          <Timeline entries={timeline.entries} />
        </div>
      )}

      {!live && buildWith === 'copilot' && (
        <CopilotSignIn highlight={needsSignIn} onChange={(signedIn) => {
          if (signedIn && needsSignIn) { setNeedsSignIn(false); setFormError(''); }
        }} />
      )}

      {!live && (
        <div className="card wide">
          <h3>{buildCopy.setup}</h3>
          {!recipes.length && <p>{buildCopy.noRecipes}</p>}
          <div className="build-form">
            <label className="span-2">{buildCopy.recipe}
              <select value={recipeId} onChange={(e) => setRecipeId(e.target.value)} disabled={!recipes.length}>
                {recipes.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.title}</option>)}
              </select>
            </label>
            {selected && (
              <div className="build-recipe span-2">
                <div className="build-recipe-head">
                  <span className="mtile" style={{ background: `linear-gradient(140deg, ${familyGradient(selected)[0]}, ${familyGradient(selected)[1]})` }} aria-hidden="true">{monogramOf(selected)}</span>
                  <span className="build-recipe-title">{selected.title}</span>
                </div>
                <div className="build-recipe-body">
                  <p>{selected.summary}</p>
                  {selected.highlight && <span className="highlight-pill"><Icon name="gauge" size={14} />{selected.highlight}</span>}
                  <div className="chip-row">
                    <Chip><Icon name="disk" size={13} />{buildCopy.toDownload(fmtGB(recipeBytes(selected)))}</Chip>
                    <Chip><Icon name="memory" size={13} />{buildCopy.memory(selected.memoryGB)}</Chip>
                  </div>
                </div>
              </div>
            )}
            <label className="span-2">{buildCopy.buildWith}
              <div className="row" role="radiogroup" aria-label={buildCopy.buildWith}>
                <label><input type="radio" checked={buildWith === 'copilot'} onChange={() => setBuildWith('copilot')} />{buildCopy.copilotOption}</label>
                <label><input type="radio" checked={buildWith === 'local'} onChange={() => setBuildWith('local')} />{buildCopy.localOption}</label>
                <label><input type="radio" checked={buildWith === 'script'} onChange={() => setBuildWith('script')} />{buildCopy.scriptOption}</label>
              </div>
              <span className="field-note fine muted">{buildWith === 'copilot' ? buildCopy.copilotOptionBody : buildWith === 'local' ? buildCopy.localOptionBody : buildCopy.scriptOptionBody}</span>
            </label>
            {buildWith === 'script' ? null : buildWith === 'copilot' ? (
              <label className="span-2">{buildCopy.model}
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value={AUTO_MODEL}>{buildCopy.modelAuto}</option>
                  {modelGroups.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.models.map((id) => <option key={id} value={id}>{id}</option>)}
                    </optgroup>
                  ))}
                </select>
                <span className={`field-note fine ${choices.state === 'failed' ? 'warn' : 'muted'}`}>{modelNote}</span>
              </label>
            ) : (
              <label className="span-2">{buildCopy.builderModel}
                <select value={builderId} onChange={(e) => setBuilderId(e.target.value)}>
                  <option value={BUILDER_AUTO}>{autoRecipe ? buildCopy.autoBuilder(autoRecipe.title) : pcRead ? buildCopy.autoBuilderNone : buildCopy.autoBuilderReading}</option>
                  {verified.length > 0 && (
                    <optgroup label={pcBudget ? buildCopy.recommendedForPc(String(pcBudget.budgetGB)) : buildCopy.recommendedUnknownPc}>
                      {verified.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.title}</option>)}
                    </optgroup>
                  )}
                  {builderChoices.filter((recipe) => !recommendedIds.has(recipe.id)).map((recipe) => (
                    <option key={recipe.id} value={recipe.id}>
                      {recipe.title}{downloadedIds.has(recipe.id) ? '' : ` (${buildCopy.notDownloaded}, ${buildCopy.notMeasuredYet})`}
                    </option>
                  ))}
                </select>
                <span className="field-note fine muted">
                  {builderId === BUILDER_AUTO && autoRecipe && autoPick
                    ? `${buildCopy.recommendedForThisPc(autoRecipe.title, autoPick.score)} ${buildCopy.builderDownloadsWhenNeeded}`
                    : verified.length === 0 ? buildCopy.noVerifiedBuilder : `${buildCopy.localNote} ${buildCopy.builderDownloadsWhenNeeded}`}
                </span>
              </label>
            )}
            {buildWith === 'local' && (
              <label className="span-2">{buildCopy.builderMode}
                <div className="row" role="radiogroup" aria-label={buildCopy.builderMode}>
                  <label><input type="radio" checked={builderMode === 'auto'} onChange={() => setBuilderMode('auto')} />{buildCopy.autoMode}</label>
                  <label><input type="radio" checked={builderMode === 'agent'} onChange={() => setBuilderMode('agent')} />{buildCopy.agentMode}</label>
                  <label><input type="radio" checked={builderMode === 'guided'} onChange={() => setBuilderMode('guided')} />{buildCopy.guidedMode}</label>
                </div>
                <span className="field-note fine muted">{builderMode === 'agent' ? buildCopy.agentModeBody : builderMode === 'guided' ? buildCopy.guidedModeBody : buildCopy.autoModeBody}</span>
              </label>
            )}
            {buildWith === 'local' && autoRecipe && !downloadedIds.has(autoRecipe.id) && (
              <p className="field-note fine muted">{buildCopy.suggestedDownload(autoRecipe.title, fmtGB(recipeBytes(autoRecipe)))}</p>
            )}
            {buildWith !== 'script' && (
              <label>{buildCopy.attempts}
                <input value={attempts} onChange={(e) => setAttempts(e.target.value)} inputMode="numeric" />
              </label>
            )}
            <label>{buildCopy.budget}
              <input value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="numeric" />
            </label>
          </div>
          {formError && <p className="warn">{formError}</p>}
          {sacBlocked && <SmartAppControlHelp onClear={() => setSacBlocked(false)} />}
          {starting && <p className="muted" role="status">{starting}</p>}
          <div className="row">
            <Button variant="primary" type="button" onClick={() => launch(false)} disabled={preview || starting !== null} loading={starting !== null}><Icon name="wand" size={16} />{buildCopy.start}</Button>
            <Button type="button" onClick={() => launch(true)} disabled={preview || starting !== null}>{buildCopy.dry}</Button>
          </div>
          <p className="fine muted">{buildCopy.dryNote}</p>
        </div>
      )}

      <div className="card wide">
        <h3>{buildCopy.reports}</h3>
        {preview && <p>{buildCopy.reportsPreview}</p>}
        {!preview && reportError && <p className="warn">{reportError}</p>}
        {!preview && reports === null && <p className="muted">{buildCopy.reportsReading}</p>}
        {!preview && reports && reports.length === 0 && <p className="muted">{buildCopy.reportsEmpty}</p>}
        {!preview && reports && reports.length > 0 && (
          <div className="report-list">
            {reports.map((item) => (
              <button type="button" key={item.file} className="report-row" onClick={() => showReport(item.file)}>
                <span>{titleFor(item.recipe)}</span>
                <span className={item.pass ? 'ok' : 'warn'}>{item.pass ? buildCopy.passed : buildCopy.failed}</span>
                <span className="muted">{when(item.finishedAt)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <AnimatePresence>
        {logOpen && (
          <Drawer key="build-log" title={buildCopy.logTitle} close={() => setLogOpen(false)}>
            <pre className="log">{view.log.length ? view.log.join('\n') : buildCopy.logEmpty}</pre>
          </Drawer>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {openReport && (
          <Drawer key="build-report" title={titleFor(openReport.recipe)} close={() => setOpenReport(null)} wide>
            <p className={openReport.pass ? 'ok' : 'warn'}>{openReport.pass ? buildCopy.passed : buildCopy.failed}</p>
            <p className="fine muted">{when(openReport.startedAt)} – {when(openReport.finishedAt)}</p>
            <GateGrid report={openReport} />
          </Drawer>
        )}
      </AnimatePresence>
    </section>
  );
}
