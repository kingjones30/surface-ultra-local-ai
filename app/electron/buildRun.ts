// Spawns the builder CLI and owns that one child by PID. Stdout is JSONL. Stderr is the progress log.
import { app, clipboard, ipcMain, shell } from 'electron';
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { feedJsonl, finishJsonl, parseGateReport, sortReports, summarizeReport, type BuildEvent, type GateReport, type ReportSummary } from './buildEvents';
import { buildCliArgs, builderChildEnv, safeReportName, taskkillArgs, validModelId, validRecipeId, wholeNumber, type LaunchRequest } from './buildLaunch';
import { forgetPid, rememberPid } from './tracked';
import { findOnPath, safeCwd, toolPath } from './childProcess';
import { parseCopilotModels, type CopilotModelList } from './copilotModels';
import { runCaptured } from './features/monitor/proc';
import { SAC_BLOCKED_ERROR, sacBlockedText, type SacCheck } from './smartAppControl';
import { cancelLogin, loginWaiting, startLogin, waitForLogin } from './copilotLogin';
import { clearSignIn, loadSignIn } from './copilotSignInStore';

/** Shown when a real build starts with no Build with Copilot sign-in; the page shows the sign-in card. */
export const SIGN_IN_FIRST = 'Sign in to GitHub Copilot first: press Sign in with GitHub on this page. Without it every Copilot attempt fails.';

/** The token the contained Copilot signs in with: the saved sign-in, else COPILOT_GITHUB_TOKEN from the environment. */
function buildToken(): string | undefined {
  return loadSignIn()?.token ?? (process.env.COPILOT_GITHUB_TOKEN?.trim() || undefined);
}

/**
 * The real Copilot CLI. VS Code also puts a `copilot` shim on PATH (…\Microsoft VS Code\bin\copilot-shim), often
 * before the real one; it works here but not inside the build sandbox, so the installed CLI comes first.
 */
export function copilotCli(env: Record<string, string | undefined> = process.env, exists: (file: string) => boolean = fs.existsSync): string | null {
  const local = env.LOCALAPPDATA;
  const installed = local ? path.join(local, 'GitHubCopilotCLI', 'copilot.exe') : '';
  if (installed && exists(installed)) return installed;
  // Same rule as the builder's findCopilotCli: never VS Code's shim folder.
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  const dirs = (key ? env[key] ?? '' : '').split(';').filter((dir) => !/[\\/]copilot-shim[\\/]?"?$/i.test(dir.trim()));
  return findOnPath('copilot', { env: { PATH: dirs.join(';') }, exists });
}

const LOG_CAP = 400;
/** A crash can print a whole minified source file as one line; the log keeps the start of it. */
const LINE_CAP = 600;

export interface BuildSnapshot {
  running: boolean;
  started: boolean;
  dryRun: boolean;
  stopped: boolean;
  exitCode: number | null;
  error: string | null;
  /** Windows Smart App Control stopped the build tool or the engine. */
  smartAppControl: boolean;
  events: BuildEvent[];
  log: string[];
  seq: number;
}

interface Host {
  repoRoot: () => string;
  /** Resolves once the builder's packages are in the user's copy of the repo (host.builderReady). */
  builderReady: () => Promise<void>;
  settings: () => { modelsDir: string; routerPort: number; engineDir: string; servicesDir: string; servicesPort: number };
  recipeIds: () => string[];
  /** The engine is installed, or is installed now. A build starts and checks the router, which needs it. */
  ensureEngine: () => Promise<{ ok: boolean; error?: string }>;
  /** Smart App Control's setting and whether it stops the engine (smartAppControl.ts). */
  smartAppControl: () => Promise<SacCheck>;
  send: (channel: string, payload: unknown) => void;
  log: (line: string) => void;
}

function emptySnapshot(): BuildSnapshot {
  return { running: false, started: false, dryRun: false, stopped: false, exitCode: null, error: null, smartAppControl: false, events: [], log: [], seq: 0 };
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

function pushLog(host: Host, raw: string) {
  const line = raw.length > LINE_CAP ? `${raw.slice(0, LINE_CAP)}… (${raw.length - LINE_CAP} more characters)` : raw;
  if (sacBlockedText(raw)) session = { ...session, smartAppControl: true };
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

async function start(host: Host, raw: unknown): Promise<{ ok: boolean; error?: string; smartAppControl?: boolean; needsSignIn?: boolean }> {
  if (session.running || starting) return { ok: false, error: 'A build is already running.' };
  const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const recipe = validRecipeId(body.recipe, host.recipeIds());
  if (!recipe) return { ok: false, error: 'Pick a recipe from the catalog.' };
  // A script deploy asks no model: no Copilot model, no builder model, no sign-in, no repair attempts.
  const scripted = body.script === true;
  if (scripted && (body.builderModel || body.model)) return { ok: false, error: 'A script deploy uses no model. Pick Script or a model, not both.' };
  const builderModel = typeof body.builderModel === 'string' && body.builderModel
    ? validRecipeId(body.builderModel, host.recipeIds())
    : null;
  if (body.builderModel && !builderModel) return { ok: false, error: 'Pick a builder model from the list.' };
  const rawMode = typeof body.builderMode === 'string' ? body.builderMode : 'auto';
  const builderMode = rawMode === 'agent' || rawMode === 'guided' || rawMode === 'auto' ? rawMode : null;
  if (body.builderMode !== undefined && builderMode === null) return { ok: false, error: 'Pick a builder mode: agent, guided or auto.' };
  const model = scripted ? '' : builderModel ?? validModelId(body.model);
  if (model === null || (!scripted && !model)) return { ok: false, error: 'Pick a Copilot model.' };
  const maxAttempts = scripted ? 0 : wholeNumber(body.maxAttempts);
  if (maxAttempts === null) return { ok: false, error: 'Attempts must be a whole number, 0 or more.' };
  const timeBudgetMin = wholeNumber(body.timeBudgetMin);
  if (timeBudgetMin === null) return { ok: false, error: 'Time budget must be a whole number of minutes, 0 or more.' };
  const script = path.join(host.repoRoot(), 'builder', 'dist', 'cli.js');
  if (!fs.existsSync(script)) return { ok: false, error: 'The build tool is not installed with this copy of the app.' };

  const request: LaunchRequest = { recipe, model, maxAttempts, timeBudgetMin, dryRun: body.dryRun === true, tuneSpeed: !scripted && body.tuneSpeed === true };
  if (scripted) request.script = true;
  else if (builderModel) {
    request.builderModel = builderModel;
    request.builderMode = builderMode ?? 'auto';
  }
  // A script deploy sends nothing to GitHub, so it gets no token.
  const token = scripted ? undefined : buildToken();
  // Checked first: without a sign-in the run would measure for minutes and then fail every Copilot attempt.
  // A local builder model and a script deploy need no sign-in: nothing is sent to GitHub.
  if (!request.dryRun && !request.script && !request.builderModel && !token) return { ok: false, error: SIGN_IN_FIRST, needsSignIn: true };
  if (!request.dryRun) {
    // A dry run changes nothing, so only a real build installs the engine.
    starting = true;
    try {
      const engine = await host.ensureEngine();
      if (!engine.ok) return { ok: false, error: engine.error ?? 'The AI engine is not installed. Open Engine to install it.' };
      // Smart App Control stops the unsigned engine; without this check the build runs for minutes and fails on Load.
      const sac = await host.smartAppControl().catch(() => null);
      if (sac?.blocked) return { ok: false, error: SAC_BLOCKED_ERROR, smartAppControl: true };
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
      githubToken: token,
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

/** The models the installed Copilot CLI lists: the same `copilot` on PATH that a build runs. */
async function listModels(): Promise<CopilotModelList> {
  const exe = copilotCli();
  if (!exe) return { ok: false, models: [], error: 'GitHub Copilot CLI was not found. Install it from Essentials, then open this page again.' };
  const run = await runCaptured(exe, ['help', 'config'], 20000);
  const models = parseCopilotModels(run.stdout);
  if (models.length) return { ok: true, models };
  if (run.timedOut) return { ok: false, models: [], error: 'GitHub Copilot CLI did not answer within 20 seconds.' };
  return { ok: false, models: [], error: 'GitHub Copilot CLI did not list its models. Update it with "copilot update", then open this page again.' };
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
  ipcMain.handle('build:start', async (_e, body: unknown) => {
    // Right after a first start or an update the builder's packages may still be copying in the background.
    try { await host.builderReady(); } catch { return { ok: false, error: 'Copilot Build Mode could not be copied into place. See Logs.' }; }
    return start(host, body);
  });
  ipcMain.handle('build:stop', () => { stopChild(); return { ok: true }; });
  ipcMain.handle('build:reset', () => {
    if (session.running) return { ok: false, error: 'A build is still running.' };
    session = { ...emptySnapshot(), seq };
    return { ok: true };
  });
  ipcMain.handle('build:models', () => listModels());
  ipcMain.handle('build:signin-status', () => {
    const saved = loadSignIn();
    if (saved) return { signedIn: true, login: saved.login };
    const waiting = loginWaiting();
    if (waiting) return { signedIn: false, login: '', waiting };
    return { signedIn: Boolean(process.env.COPILOT_GITHUB_TOKEN?.trim()), login: '', fromEnvironment: true };
  });
  // Sign in with GitHub: the Copilot CLI's own device sign-in. The page shows the code; GitHub opens in the browser
  // with the code on the clipboard, and the user presses Authorize there.
  ipcMain.handle('build:signin-start', async () => {
    const exe = copilotCli();
    if (!exe) return { ok: false, error: 'GitHub Copilot CLI was not found. Install it from Essentials, then sign in again.' };
    const started = await startLogin(exe, host.log);
    if (!started.ok) return started;
    clipboard.writeText(started.code);
    shell.openExternal(started.url).catch(() => undefined);
    return started;
  });
  ipcMain.handle('build:signin-wait', () => waitForLogin());
  ipcMain.handle('build:signin-cancel', () => { cancelLogin(); return { ok: true }; });
  ipcMain.handle('build:signin-clear', () => { clearSignIn(); return { ok: true }; });
  ipcMain.handle('build:reports', () => listReports(host));
  ipcMain.handle('build:report', (_e, file: unknown) => readReport(host, file));
  app.on('before-quit', () => { stopChild(); cancelLogin(); });
}
