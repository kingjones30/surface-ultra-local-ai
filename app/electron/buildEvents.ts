// One JSON BuildEvent per stdout line. Non-JSON lines and unknown event types are ignored.
// Extra fields on a known event are ignored so a newer builder does not break this app.

/** warn: measured below target and not a failure (speed only); the user decides whether to tune it. */
export type GateStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface GateResult {
  id: string;
  status: GateStatus;
  measured: Record<string, number | string | boolean>;
  threshold: Record<string, number | string | boolean>;
  detail: string;
  durationMs: number;
}

export interface GateReport {
  recipe: string;
  startedAt: string;
  finishedAt: string;
  gates: GateResult[];
  pass: boolean;
}

export type BuildProgressScope = 'download' | 'agent';

export interface BuildProgress {
  scope: BuildProgressScope;
  /** The recipe file being written (download), set while bytes are moving. */
  label?: string;
  /** Bytes written (download) or attempts used, 1-based (agent). */
  done?: number;
  /** Total bytes (download) or maxAttempts (agent). */
  total?: number;
  /** Measured bytes per second (download) or milliseconds used of the budget (agent). */
  rate?: number;
  /** Milliseconds of time budget (agent). */
  budgetMs?: number;
  /** downloading, done, or error (download). */
  state?: string;
}

export type GateProgressStatus = 'start' | GateStatus;

export interface GateProgress {
  id: string;
  status: GateProgressStatus;
  index: number;
  total: number;
  durationMs?: number;
  detail?: string;
  elapsedSec?: number;
}

export type BuildEvent =
  | { type: 'step'; at: string; step: string; status: 'start' | 'ok' | 'fail'; detail?: string }
  | { type: 'gate'; at: string; gate: GateProgress }
  | { type: 'gates'; at: string; report: GateReport }
  | { type: 'agent'; at: string; attempt: number; status: 'start' | 'done' | 'error'; summary?: string; toolCalls?: number }
  | { type: 'progress'; at: string; progress: BuildProgress }
  | { type: 'rollback'; at: string; reverted: number }
  | { type: 'done'; at: string; pass: boolean; summary: string; report: GateReport | null };

export interface ReportSummary {
  file: string;
  recipe: string;
  startedAt: string;
  finishedAt: string;
  pass: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scalarMap(value: unknown): Record<string, number | string | boolean> {
  if (!isRecord(value)) return {};
  const out: Record<string, number | string | boolean> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number' || typeof item === 'string' || typeof item === 'boolean') out[key] = item;
  }
  return out;
}

export function parseGateResult(value: unknown): GateResult | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (value.status !== 'pass' && value.status !== 'warn' && value.status !== 'fail' && value.status !== 'skip') return null;
  const durationMs = typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) ? value.durationMs : 0;
  return {
    id: value.id,
    status: value.status,
    measured: scalarMap(value.measured),
    threshold: scalarMap(value.threshold),
    detail: typeof value.detail === 'string' ? value.detail : '',
    durationMs,
  };
}

/** A report with a broken gate keeps the gates that did parse. */
export function parseGateReport(value: unknown): GateReport | null {
  if (!isRecord(value)) return null;
  if (typeof value.recipe !== 'string' || value.recipe.length === 0) return null;
  if (typeof value.startedAt !== 'string' || typeof value.finishedAt !== 'string') return null;
  if (typeof value.pass !== 'boolean') return null;
  if (!Array.isArray(value.gates)) return null;
  const gates: GateResult[] = [];
  for (const gate of value.gates) {
    const parsed = parseGateResult(gate);
    if (parsed) gates.push(parsed);
  }
  return {
    recipe: value.recipe,
    startedAt: value.startedAt,
    finishedAt: value.finishedAt,
    gates,
    pass: value.pass,
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function parseBuildProgress(value: unknown): BuildProgress | null {
  if (!isRecord(value)) return null;
  if (value.scope !== 'download' && value.scope !== 'agent') return null;
  const progress: BuildProgress = { scope: value.scope };
  const label = optionalString(value.label);
  if (label !== undefined) progress.label = label;
  const done = optionalNumber(value.done);
  if (done !== undefined) progress.done = done;
  const total = optionalNumber(value.total);
  if (total !== undefined) progress.total = total;
  const rate = optionalNumber(value.rate);
  if (rate !== undefined) progress.rate = rate;
  const budgetMs = optionalNumber(value.budgetMs);
  if (budgetMs !== undefined) progress.budgetMs = budgetMs;
  const state = optionalString(value.state);
  if (state !== undefined) progress.state = state;
  return progress;
}

/** Gate ids are short lowercase words (files, prompt-cache, long-answer); anything else is not a gate event. */
const GATE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** A gate's detail is one sentence or two; a longer one is cut so a bad line cannot flood the page. */
export const GATE_DETAIL_CAP = 600;

export function parseGateProgress(value: unknown): GateProgress | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || !GATE_ID_RE.test(value.id)) return null;
  if (value.status !== 'start' && value.status !== 'pass' && value.status !== 'warn' && value.status !== 'fail' && value.status !== 'skip') return null;
  if (typeof value.index !== 'number' || !Number.isInteger(value.index) || value.index < 0) return null;
  if (typeof value.total !== 'number' || !Number.isInteger(value.total) || value.total <= 0 || value.index >= value.total) return null;
  const progress: GateProgress = { id: value.id, status: value.status, index: value.index, total: value.total };
  const durationMs = optionalNumber(value.durationMs);
  if (durationMs !== undefined) progress.durationMs = durationMs;
  const detail = optionalString(value.detail);
  if (detail !== undefined) progress.detail = detail.length > GATE_DETAIL_CAP ? `${detail.slice(0, GATE_DETAIL_CAP)}…` : detail;
  const elapsedSec = optionalNumber(value.elapsedSec);
  if (elapsedSec !== undefined) progress.elapsedSec = elapsedSec;
  return progress;
}

export function parseBuildEvent(value: unknown): BuildEvent | null {
  if (!isRecord(value) || typeof value.type !== 'string' || typeof value.at !== 'string') return null;
  switch (value.type) {
    case 'step': {
      if (typeof value.step !== 'string' || value.step.length === 0) return null;
      if (value.status !== 'start' && value.status !== 'ok' && value.status !== 'fail') return null;
      const detail = optionalString(value.detail);
      return detail === undefined
        ? { type: 'step', at: value.at, step: value.step, status: value.status }
        : { type: 'step', at: value.at, step: value.step, status: value.status, detail };
    }
    case 'gate': {
      const gate = parseGateProgress(value);
      if (!gate) return null;
      return { type: 'gate', at: value.at, gate };
    }
    case 'gates': {
      const report = parseGateReport(value.report);
      if (!report) return null;
      return { type: 'gates', at: value.at, report };
    }
    case 'agent': {
      if (typeof value.attempt !== 'number' || !Number.isInteger(value.attempt) || value.attempt < 0) return null;
      if (value.status !== 'start' && value.status !== 'done' && value.status !== 'error') return null;
      const summary = optionalString(value.summary);
      const toolCalls = typeof value.toolCalls === 'number' && Number.isFinite(value.toolCalls) && value.toolCalls >= 0
        ? value.toolCalls
        : undefined;
      return {
        type: 'agent',
        at: value.at,
        attempt: value.attempt,
        status: value.status,
        ...(summary !== undefined ? { summary } : {}),
        ...(toolCalls !== undefined ? { toolCalls } : {}),
      };
    }
    case 'progress': {
      const progress = parseBuildProgress(value);
      if (!progress) return null;
      return { type: 'progress', at: value.at, progress };
    }
    case 'rollback': {
      if (typeof value.reverted !== 'number' || !Number.isInteger(value.reverted) || value.reverted < 0) return null;
      return { type: 'rollback', at: value.at, reverted: value.reverted };
    }
    case 'done': {
      if (typeof value.pass !== 'boolean' || typeof value.summary !== 'string') return null;
      const report = value.report == null ? null : parseGateReport(value.report);
      return { type: 'done', at: value.at, pass: value.pass, summary: value.summary, report };
    }
    default:
      return null;
  }
}

export function parseBuildEventLine(line: string): BuildEvent | null {
  const trimmed = line.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  try {
    return parseBuildEvent(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

/** Append a stdout chunk. Complete lines become events. The remainder stays buffered. */
export function feedJsonl(buffer: string, chunk: string): { buffer: string; events: BuildEvent[] } {
  const text = buffer + chunk;
  const events: BuildEvent[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 10) continue;
    const event = parseBuildEventLine(text.slice(start, i).replace(/\r$/, ''));
    start = i + 1;
    if (event) events.push(event);
  }
  return { buffer: text.slice(start), events };
}

/** Parse a final stdout chunk that never received a newline. */
export function finishJsonl(buffer: string): BuildEvent[] {
  const event = parseBuildEventLine(buffer.replace(/\r$/, ''));
  return event ? [event] : [];
}

export function summarizeReport(file: string, json: string): ReportSummary | null {
  if (!/^[\w.-]+\.json$/.test(file)) return null;
  try {
    const report = parseGateReport(JSON.parse(json));
    if (!report) return null;
    return { file, recipe: report.recipe, startedAt: report.startedAt, finishedAt: report.finishedAt, pass: report.pass };
  } catch {
    return null;
  }
}

/** Newest finishedAt first. Equal times fall back to the file name, descending. */
export function sortReports(items: ReportSummary[]): ReportSummary[] {
  return items.slice().sort((a, b) => {
    if (a.finishedAt !== b.finishedAt) return a.finishedAt < b.finishedAt ? 1 : -1;
    if (a.file === b.file) return 0;
    return a.file < b.file ? 1 : -1;
  });
}
