import type { BuildEvent, GateProgress, GateReport } from '../../electron/buildEvents';
import type { BuildProgress } from '../../electron/buildEvents';

export type TimelineStatus = 'running' | 'ok' | 'fail' | 'error';

export interface TimelineEntry {
  key: string;
  kind: 'step' | 'agent' | 'gates' | 'rollback';
  at: string;
  title: string;
  status: TimelineStatus;
  detail?: string;
  attempt?: number;
  toolCalls?: number;
  reverted?: number;
}

export interface DoneState {
  at: string;
  pass: boolean;
  summary: string;
  report: GateReport | null;
}

export interface BuildTimelineState {
  entries: TimelineEntry[];
  report: GateReport | null;
  rollbacks: { at: string; reverted: number }[];
  done: DoneState | null;
  /** Latest real download numbers (bytes on disk over the catalog total). */
  download: (BuildProgress & { at: string }) | null;
  /** Latest agent attempt progress (k of max, time used of the budget). */
  agentProgress: (BuildProgress & { at: string }) | null;
  /** Live gate events for the latest measurement run, in the order they arrived. */
  gateProgress: (GateProgress & { at: string })[];
  /** The recipe files were already on this PC, so no download was needed. */
  filesPresent: boolean;
}

export function emptyTimeline(): BuildTimelineState {
  return { entries: [], report: null, rollbacks: [], done: null, download: null, agentProgress: null, gateProgress: [], filesPresent: false };
}

const STEP_LABELS: Record<string, string> = {
  check_pc: 'Check this PC',
  download_recipe: 'Download the recipe',
  download_builder: 'Download the builder model',
  start_router: 'Start the router',
  register_copilot: 'Add the model to Copilot',
  'dry-run': 'Dry run',
};

export function stepTitle(step: string): string {
  const known = STEP_LABELS[step];
  if (known) return known;
  if (step === 'run_gates') return 'Measure the result';
  if (step.startsWith('run_gates ')) return `Measure (${step.slice('run_gates '.length)})`;
  return step;
}

export function gateLabel(id: string): string {
  const labels: Record<string, string> = {
    files: 'Files',
    router: 'Router',
    load: 'Load',
    chat: 'Chat',
    'prompt-cache': 'Prompt cache',
    speed: 'Speed',
    quality: 'Quality',
    'long-answer': 'Long answer',
    copilot: 'Copilot',
  };
  return Object.prototype.hasOwnProperty.call(labels, id) ? labels[id] : id;
}

/** The step title of the builder model's own download (a repair that asks a model not on this PC yet). */
export const BUILDER_DOWNLOAD_TITLE = 'Download the builder model';

/** True when the latest download step is the builder model's, so the Download bar names it. */
export function downloadIsBuilder(state: BuildTimelineState): boolean {
  for (let i = state.entries.length - 1; i >= 0; i -= 1) {
    const entry = state.entries[i];
    if (entry.kind !== 'step') continue;
    if (entry.title === BUILDER_DOWNLOAD_TITLE) return true;
    if (entry.title === 'Download the recipe') return false;
  }
  return false;
}

export function formatMeasure(value: number | string | boolean): string {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    if (Number.isInteger(value)) return String(value);
    return String(Math.round(value * 1000) / 1000);
  }
  return value;
}

export interface MeasureRow { key: string; measured: string; threshold: string }

/** Keys from the measurement first, then threshold-only keys. Missing side is an em dash. */
export function measureRows(
  measured: Record<string, number | string | boolean>,
  threshold: Record<string, number | string | boolean>,
): MeasureRow[] {
  const keys = [...Object.keys(measured)];
  for (const key of Object.keys(threshold)) if (!keys.includes(key)) keys.push(key);
  return keys.map((key) => ({
    key,
    measured: Object.prototype.hasOwnProperty.call(measured, key) ? formatMeasure(measured[key]) : '—',
    threshold: Object.prototype.hasOwnProperty.call(threshold, key) ? formatMeasure(threshold[key]) : '—',
  }));
}

function withDetail(entry: TimelineEntry, detail?: string): TimelineEntry {
  return detail === undefined ? entry : { ...entry, detail };
}

function replaceAt(entries: TimelineEntry[], index: number, entry: TimelineEntry): TimelineEntry[] {
  const next = entries.slice();
  next[index] = entry;
  return next;
}

function latestRunning(entries: TimelineEntry[], pred: (entry: TimelineEntry) => boolean): number {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i].status === 'running' && pred(entries[i])) return i;
  }
  return -1;
}

export function reduceBuildEvent(state: BuildTimelineState, event: BuildEvent): BuildTimelineState {
  if (event.type === 'step') {
    const title = stepTitle(event.step);
    const filesPresent = state.filesPresent || (event.step === 'files' && event.status === 'ok');
    if (event.status === 'start') {
      const entry: TimelineEntry = {
        key: `step-${state.entries.length}-${event.step}`,
        kind: 'step',
        at: event.at,
        title,
        status: 'running',
      };
      return { ...state, filesPresent, entries: [...state.entries, withDetail(entry, event.detail)] };
    }
    const status: TimelineStatus = event.status === 'ok' ? 'ok' : 'fail';
    const index = latestRunning(state.entries, (entry) => entry.kind === 'step' && entry.title === title);
    if (index >= 0) {
      const prev = state.entries[index];
      return { ...state, filesPresent, entries: replaceAt(state.entries, index, withDetail({ ...prev, at: event.at, status }, event.detail ?? prev.detail)) };
    }
    const entry: TimelineEntry = { key: `step-${state.entries.length}-${event.step}`, kind: 'step', at: event.at, title, status };
    return { ...state, filesPresent, entries: [...state.entries, withDetail(entry, event.detail)] };
  }

  if (event.type === 'gate') {
    const gate = { ...event.gate, at: event.at };
    const startsNewRun = gate.index === 0 && gate.status === 'start'
      && state.gateProgress.some((item) => item.index === 0 && item.status !== 'start');
    return { ...state, gateProgress: startsNewRun ? [gate] : [...state.gateProgress, gate] };
  }

  if (event.type === 'agent') {
    const title = `Copilot attempt ${event.attempt}`;
    if (event.status === 'start') {
      const entry: TimelineEntry = {
        key: `agent-${state.entries.length}-${event.attempt}`,
        kind: 'agent',
        at: event.at,
        title,
        status: 'running',
        attempt: event.attempt,
      };
      return { ...state, entries: [...state.entries, entry] };
    }
    const status: TimelineStatus = event.status === 'done' ? 'ok' : 'error';
    const apply = (prev: TimelineEntry): TimelineEntry => {
      const next: TimelineEntry = { ...prev, at: event.at, status, attempt: event.attempt };
      if (event.summary !== undefined) next.detail = event.summary;
      if (event.toolCalls !== undefined) next.toolCalls = event.toolCalls;
      return next;
    };
    const index = latestRunning(state.entries, (entry) => entry.kind === 'agent' && entry.attempt === event.attempt);
    if (index >= 0) return { ...state, entries: replaceAt(state.entries, index, apply(state.entries[index])) };
    const entry: TimelineEntry = {
      key: `agent-${state.entries.length}-${event.attempt}`,
      kind: 'agent',
      at: event.at,
      title,
      status,
      attempt: event.attempt,
    };
    return { ...state, entries: [...state.entries, apply(entry)] };
  }

  if (event.type === 'gates') {
    const entry: TimelineEntry = {
      key: `gates-${state.entries.length}`,
      kind: 'gates',
      at: event.at,
      title: 'Measured gates',
      status: event.report.pass ? 'ok' : 'fail',
      detail: event.report.pass ? 'Passed' : 'Not there yet',
    };
    return { ...state, report: event.report, entries: [...state.entries, entry] };
  }

  if (event.type === 'progress') {
    const progress = { ...event.progress, at: event.at };
    if (event.progress.scope === 'download') return { ...state, download: progress };
    return { ...state, agentProgress: progress };
  }

  if (event.type === 'rollback') {
    const detail = event.reverted === 0
      ? 'Nothing was undone.'
      : event.reverted === 1
        ? 'Undid 1 change.'
        : `Undid ${event.reverted} changes.`;
    const entry: TimelineEntry = {
      key: `rollback-${state.entries.length}`,
      kind: 'rollback',
      at: event.at,
      title: 'Undo changes',
      status: 'ok',
      reverted: event.reverted,
      detail,
    };
    return {
      ...state,
      rollbacks: [...state.rollbacks, { at: event.at, reverted: event.reverted }],
      entries: [...state.entries, entry],
    };
  }

  return {
    ...state,
    report: event.report ?? state.report,
    done: { at: event.at, pass: event.pass, summary: event.summary, report: event.report },
  };
}

export function reduceBuildEvents(events: BuildEvent[]): BuildTimelineState {
  return events.reduce(reduceBuildEvent, emptyTimeline());
}

export type BuildPhase = 'idle' | 'running' | 'stopping' | 'success' | 'failed' | 'stopped' | 'dry-run';

/** Dry runs emit done.pass false. That is a finished plan, not a failed measurement. A stop wins over a late done event. */
export function presentPhase(input: {
  running: boolean;
  started: boolean;
  dryRun: boolean;
  stopped: boolean;
  done: DoneState | null;
}): BuildPhase {
  if (input.stopped && input.running) return 'stopping';
  if (input.running) return 'running';
  if (input.stopped) return 'stopped';
  if (input.dryRun && input.done) return 'dry-run';
  if (input.done?.pass) return 'success';
  if (input.done) return 'failed';
  if (input.running) return 'running';
  if (input.started) return 'failed';
  return 'idle';
}

export type StageStatus = 'todo' | 'running' | 'ok' | 'fail';

export interface BuildStage {
  key: string;
  title: string;
  status: StageStatus;
}

function stepStatus(state: BuildTimelineState, title: string): StageStatus | null {
  const matching = state.entries.filter((entry) => entry.kind === 'step' && entry.title === title);
  if (matching.length === 0) return null;
  const last = matching[matching.length - 1];
  if (last.status === 'running') return 'running';
  return last.status === 'ok' ? 'ok' : 'fail';
}

function agentRunning(state: BuildTimelineState): boolean {
  return state.entries.some((entry) => entry.kind === 'agent' && entry.status === 'running');
}

/**
 * The overall bar: six fixed stages, each done, running, waiting, or failed from the
 * events that really arrived. No invented percentages: a stage counts only when its
 * step finished. Denominator never moves.
 */
export function buildStages(state: BuildTimelineState): { stages: BuildStage[]; done: number; total: number } {
  // 'files' (already on disk, download skipped) or 'Download the recipe' (step title).
  const files = stepStatus(state, 'Download the recipe') ?? stepStatus(state, 'files');
  const filesDone = files === 'ok' || files === 'fail' ? files : (state.download ? 'running' : null);
  const gatesRunning = stepStatus(state, 'Measure the result') === 'running'
    || state.entries.some((entry) => entry.kind === 'step' && entry.status === 'running' && entry.title.startsWith('Measure'));
  const measured = state.entries.some((entry) => entry.kind === 'gates');
  const agentDone = state.entries.some((entry) => entry.kind === 'agent' && entry.status !== 'running');
  const fix: StageStatus = agentRunning(state)
    ? 'running'
    : agentDone
      ? 'ok'
      : state.done && !state.done.pass
        ? 'fail'
        : state.report?.pass
          ? 'ok'
          : 'todo';
  const stages: BuildStage[] = [
    { key: 'check', title: 'Check this PC', status: stepStatus(state, 'Check this PC') ?? 'todo' },
    { key: 'files', title: 'Get the files', status: filesDone ?? 'todo' },
    { key: 'router', title: 'Start the router', status: stepStatus(state, 'Start the router') ?? 'todo' },
    { key: 'measure', title: 'Measure', status: measured ? 'ok' : gatesRunning ? 'running' : 'todo' },
    { key: 'fix', title: 'Fix and re-measure', status: fix },
    {
      key: 'finish',
      title: 'Finish',
      status: state.done ? (state.done.pass ? 'ok' : 'fail') : 'todo',
    },
  ];
  return { stages, done: stages.filter((stage) => stage.status === 'ok').length, total: stages.length };
}

export interface GatesSummary {
  pass: number;
  /** Gates that failed, and gates skipped because an earlier one failed, in the latest run. */
  fail: number;
  skip: number;
  /** The first gate that failed in the latest run, as a label. */
  firstFail: string | null;
  total: number;
  running: boolean;
  /** Gates that have finished in the latest live run, whatever their result. */
  done: number;
  currentId: string | null;
  currentLabel: string | null;
  currentDetail: string | null;
  currentIndex: number | null;
}

/** Gates bar: live gate events step it; without them, the latest report and the Measure step say what is true. */
export function gatesSummary(state: BuildTimelineState): GatesSummary {
  if (state.gateProgress.length > 0) {
    const total = state.gateProgress[state.gateProgress.length - 1].total;
    const finished = new Map<number, GateProgress & { at: string }>();
    for (const gate of state.gateProgress) {
      if (gate.status !== 'start') finished.set(gate.index, gate);
    }
    const last = state.gateProgress[state.gateProgress.length - 1];
    const running = last.status === 'start';
    const ended = [...finished.values()].sort((a, b) => a.index - b.index);
    const pass = ended.filter((gate) => gate.status === 'pass' || gate.status === 'warn').length;
    const failed = ended.filter((gate) => gate.status === 'fail');
    return {
      pass,
      fail: failed.length,
      skip: ended.filter((gate) => gate.status === 'skip').length,
      firstFail: failed.length > 0 ? gateLabel(failed[0].id) : null,
      total,
      running,
      done: finished.size,
      currentId: running ? last.id : null,
      currentLabel: running ? gateLabel(last.id) : null,
      currentDetail: running ? (last.detail ?? null) : null,
      currentIndex: running ? last.index : null,
    };
  }
  const GATES_TOTAL = 9;
  const reportGates = state.report?.gates ?? [];
  const pass = reportGates.filter((gate) => gate.status === 'pass' || gate.status === 'warn').length;
  const failed = reportGates.filter((gate) => gate.status === 'fail');
  const running = state.entries.some((entry) => entry.kind === 'step' && entry.status === 'running' && entry.title.startsWith('Measure'));
  return {
    pass,
    fail: failed.length,
    skip: reportGates.filter((gate) => gate.status === 'skip').length,
    firstFail: failed.length > 0 ? gateLabel(failed[0].id) : null,
    total: GATES_TOTAL,
    running,
    done: state.report?.gates.length ?? 0,
    currentId: null,
    currentLabel: null,
    currentDetail: null,
    currentIndex: null,
  };
}
