// Spawns the builder CLI and owns that one child by PID. Stdout is JSONL. Stderr is the progress log.
import { app, ipcMain } from 'electron';
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { feedJsonl, finishJsonl, parseGateReport, sortReports, summarizeReport, type BuildEvent, type GateReport, type ReportSummary } from './buildEvents';
import { buildCliArgs, builderChildEnv, safeReportName, taskkillArgs, validModelId, validRecipeId, wholeNumber, type LaunchRequest } from './buildLaunch';
import { forgetPid, rememberPid } from './tracked';
import { safeCwd, toolPath } from './childProcess';

const LOG_CAP = 400;

export interface BuildSnapshot {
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

interface Host {
  repoRoot: () => string;
  settings: () => { modelsDir: string; routerPort: number; engineDir: string; servicesDir: string; servicesPort: number };
  recipeIds: () => string[];
  /** The engine is installed, or is installed now. A build starts and checks the router, which needs it. */
  ensureEngine: () => Promise<{ ok: boolean; error?: string }>;
  send: (channel: string, payload: unknown) => void;
  log: (line: string) => void;
}

function emptySnapshot(): BuildSnapshot {
  return { running: false, started: false, dryRun: false, stopped: false, exitCode: null, error: null, events: [], log: [], seq: 0 };
}

let session: BuildSnapshot = emptySnapshot();
let child: ChildProcess | null = null;
let starting = false;
let stdoutBuf = '';
let seq = 0;

function stateDir(host: Host): string {
  const env = process.env.SURFACE_ULTRA_BUILDER_STATE;
  if (env && env.trim()) return env.trim();
  return path.join(host.repoRoot(), 'builder', 'state');
}

function reportsDir(host: Host): string {
  return path.join(stateDir(host), 'reports');
}

function publish(host: Host, payload: Record<string, unknown>) {
  seq += 1;
  session = { ...session, seq };
  host.send('build-stream', { ...payload, seq });
}

function pushLog(host: Host, line: string) {
  session = { ...session, log: [...session.log, line].slice(-LOG_CAP) };
  host.log(line);
  publish(host, { kind: 'log', line });
}

function pushEvent(host: Host, event: BuildEvent) {
  session = { ...session, events: [...session.events, event] };
  publish(host, { kind: 'event', event });
}

function takeEvents(chunk: string, host: Host) {
  const fed = feedJsonl(stdoutBuf, chunk);
  stdoutBuf = fed.buffer;
  for (const event of fed.events) pushEvent(host, event);
}

function stopChild() {
  if (!session.running && !child) return;
  session = { ...session, stopped: true };
  const pid = child?.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    const killer = spawn(toolPath('taskkill.exe'), taskkillArgs(pid), { windowsHide: true, stdio: 'ignore', cwd: safeCwd() });
    killer.on('error', () => { try { process.kill(pid); } catch { /* already gone */ } });
    return;
  }
  try { process.kill(pid); } catch { /* already gone */ }
}

async function start(host: Host, raw: unknown): Promise<{ ok: boolean; error?: string }> {
  if (session.running || starting) return { ok: false, error: 'A build is already running.' };
  const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const recipe = validRecipeId(body.recipe, host.recipeIds());
  if (!recipe) return { ok: false, error: 'Pick a recipe from the catalog.' };
  const model = validModelId(body.model);
  if (!model) return { ok: false, error: 'Enter a Copilot model id.' };
  const maxAttempts = wholeNumber(body.maxAttempts);
  if (maxAttempts === null) return { ok: false, error: 'Attempts must be a whole number, 0 or more.' };
  const timeBudgetMin = wholeNumber(body.timeBudgetMin);
  if (timeBudgetMin === null) return { ok: false, error: 'Time budget must be a whole number of minutes, 0 or more.' };
  const script = path.join(host.repoRoot(), 'builder', 'dist', 'cli.js');
  if (!fs.existsSync(script)) return { ok: false, error: 'The build tool is not installed with this copy of the app.' };

  const request: LaunchRequest = { recipe, model, maxAttempts, timeBudgetMin, dryRun: body.dryRun === true };
  if (!request.dryRun) {
    // A dry run changes nothing, so only a real build installs the engine.
    starting = true;
    try {
      const engine = await host.ensureEngine();
      if (!engine.ok) return { ok: false, error: engine.error ?? 'The AI engine is not installed. Open Engine to install it.' };
    } finally {
      starting = false;
    }
    if (session.running) return { ok: false, error: 'A build is already running.' };
  }
  const settings = host.settings();
  const repo = host.repoRoot();
  const kept = seq;
  session = { ...emptySnapshot(), running: true, started: true, dryRun: request.dryRun, seq: kept };
  stdoutBuf = '';

  const proc = spawn(process.execPath, [script, ...buildCliArgs(request)], {
    cwd: repo,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: builderChildEnv(process.env, {
      repoRoot: repo,
      modelsDir: settings.modelsDir,
      llamaServer: path.join(settings.engineDir, 'llama-server.exe'),
      routerPort: settings.routerPort,
      servicesDir: settings.servicesDir,
      servicesPort: settings.servicesPort,
    }) as NodeJS.ProcessEnv,
  });
  child = proc;
  rememberPid('build', proc.pid);
  let settled = false;
  const finish = (code: number | null, error?: string) => {
    if (settled) return;
    settled = true;
    for (const event of finishJsonl(stdoutBuf)) pushEvent(host, event);
    stdoutBuf = '';
    session = { ...session, running: false, exitCode: code, error: error ?? session.error };
    forgetPid('build', proc.pid);
    if (child === proc) child = null;
    if (error) pushLog(host, error);
    pushLog(host, `Build finished with code ${code ?? 1}`);
    publish(host, { kind: 'exit', code, error: error ?? null, stopped: session.stopped, dryRun: session.dryRun });
  };

  pushLog(host, `> builder ${buildCliArgs(request).join(' ')}`);
  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');
  proc.stdout?.on('data', (chunk: string | Buffer) => takeEvents(String(chunk), host));
  proc.stderr?.on('data', (chunk: string) => {
    for (const line of String(chunk).split(/\r?\n/)) if (line) pushLog(host, line);
  });
  proc.on('error', (err) => finish(1, err.message));
  proc.on('close', (code) => finish(code));
  return { ok: true };
}

function listReports(host: Host): ReportSummary[] {
  const dir = reportsDir(host);
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const items: ReportSummary[] = [];
  for (const name of names) {
    const safe = safeReportName(name);
    if (!safe) continue;
    let json: string;
    try { json = fs.readFileSync(path.join(dir, safe), 'utf8'); } catch { continue; }
    const item = summarizeReport(safe, json);
    if (item) items.push(item);
  }
  return sortReports(items);
}

function readReport(host: Host, file: unknown): GateReport | null {
  const safe = safeReportName(file);
  if (!safe) return null;
  const dir = path.resolve(reportsDir(host));
  const full = path.resolve(dir, safe);
  const rel = path.relative(dir, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    return parseGateReport(JSON.parse(fs.readFileSync(full, 'utf8')));
  } catch {
    return null;
  }
}

export function registerBuild(host: Host) {
  ipcMain.handle('build:snapshot', () => session);
  ipcMain.handle('build:start', (_e, body: unknown) => start(host, body));
  ipcMain.handle('build:stop', () => { stopChild(); return { ok: true }; });
  ipcMain.handle('build:reset', () => {
    if (session.running) return { ok: false, error: 'A build is still running.' };
    session = { ...emptySnapshot(), seq };
    return { ok: true };
  });
  ipcMain.handle('build:reports', () => listReports(host));
  ipcMain.handle('build:report', (_e, file: unknown) => readReport(host, file));
  app.on('before-quit', () => { stopChild(); });
}
