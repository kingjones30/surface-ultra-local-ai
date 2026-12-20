import { dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { ChildProcess } from 'child_process';
import { spawn } from 'child_process';
import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import { scriptChildEnv, validRecipeId } from '../../buildLaunch';
import { forgetPid, rememberPid } from '../../tracked';
import { toolPath } from '../../childProcess';
import { parseBenchOutput, parseExpectedTokS, runId, type BenchKind, type BenchRun } from './parse';
import { listRuns, runsToCsv, runsToMarkdown, saveRun } from './store';
import { runCaptured, stopPid } from '../monitor/proc';
import { redactSecrets } from '../../redact';

export const prefixes = ['bench'] as const;

const LOG_CAP = 400;
const BENCH_TIMEOUT_MS = 2 * 60 * 60 * 1000;

let child: ChildProcess | null = null;
let running = false;
let stopRequested = false;
let activeRecipe: string | null = null;
let log: string[] = [];

function benchDir(ctx: Host): string {
  const base = process.env.LOCALAPPDATA;
  if (!base) throw new Error('LOCALAPPDATA is not set, so benchmark runs cannot be saved.');
  return path.join(base, ctx.brand.productName, 'bench');
}

function pushLog(ctx: Host, line: string) {
  log = [...log, line].slice(-LOG_CAP);
  ctx.log(line);
  ctx.send('bench:log', { line });
}

function readStandards(repoRoot: string): { expected: Record<string, Partial<Record<BenchKind, number>>>; errors: { id: string; error: string }[] } {
  const dir = path.join(repoRoot, 'standards', 'recipes');
  const expected: Record<string, Partial<Record<BenchKind, number>>> = {};
  const errors: { id: string; error: string }[] = [];
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return { expected, errors: [{ id: '', error: 'The documented speed files are not in this copy of the app.' }] }; }
  for (const name of names) {
    if (!/^[\w.-]+\.json$/.test(name)) continue;
    const id = name.replace(/\.json$/, '');
    try {
      const parsed = parseExpectedTokS(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as unknown);
      if (!parsed.ok) errors.push({ id, error: parsed.error });
      else expected[id] = parsed.expected;
    } catch {
      errors.push({ id, error: 'The documented speed file could not be read.' });
    }
  }
  return { expected, errors };
}

async function engineLine(ctx: Host): Promise<{ engineBuild: string | null; engineNote: string | null }> {
  const exe = path.join(ctx.loadSettings().engineDir, 'llama-server.exe');
  if (!fs.existsSync(exe)) return { engineBuild: null, engineNote: 'llama-server.exe is not in the engine folder.' };
  const result = await runCaptured(exe, ['--version'], 15000);
  if (result.timedOut) return { engineBuild: null, engineNote: 'llama-server.exe --version did not finish.' };
  const line = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).map((item) => item.trim()).find(Boolean);
  if (!line) return { engineBuild: null, engineNote: result.error || 'llama-server.exe did not print a version.' };
  return { engineBuild: line.slice(0, 300), engineNote: null };
}

async function driverLine(): Promise<{ driver: string | null; driverNote: string | null }> {
  const result = await runCaptured('nvidia-smi', ['--query-gpu=driver_version', '--format=csv,noheader,nounits'], 8000);
  if (result.error && /ENOENT/i.test(result.error)) return { driver: null, driverNote: 'nvidia-smi is not on PATH.' };
  const line = result.stdout.split(/\r?\n/).map((item) => item.trim()).find(Boolean);
  if (!line || /n\/a/i.test(line)) return { driver: null, driverNote: result.stderr.trim() || result.error || 'nvidia-smi did not report a driver version.' };
  return { driver: line.slice(0, 80), driverNote: null };
}

function startBench(ctx: Host, recipe: string): { ok: boolean; error?: string } {
  if (running) return { ok: false, error: 'A benchmark is already running.' };
  const id = validRecipeId(recipe, ctx.recipeIds());
  if (!id) return { ok: false, error: 'Pick a model from the catalog.' };
  const script = path.join(ctx.repoRoot(), 'scripts', 'Bench-Model.ps1');
  if (!fs.existsSync(script)) return { ok: false, error: 'The benchmark script is not in this copy of the app.' };

  const settings = ctx.loadSettings();
  running = true;
  stopRequested = false;
  activeRecipe = id;
  log = [];
  const startedAt = new Date().toISOString();
  const meta = Promise.all([engineLine(ctx), driverLine()]);

  const proc = spawn(toolPath('powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Model', id], {
    cwd: ctx.repoRoot(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // A script like any other: no token reaches it (builderChildEnv would pass the Copilot sign-in).
    env: scriptChildEnv(process.env, {
      modelsDir: settings.modelsDir,
      llamaServer: path.join(settings.engineDir, 'llama-server.exe'),
      routerPort: settings.routerPort,
      servicesDir: ctx.servicePaths().servicesDir,
      servicesPort: ctx.servicePaths().servicesPort,
    }) as NodeJS.ProcessEnv,
  });
  child = proc;
  // Tracked like the router and builds: quitting the app stops it, and an engine update waits for it.
  rememberPid('bench', proc.pid);
  let stdout = '';
  let stderr = '';
  let settled = false;
  const take = (chunk: string) => {
    const source = chunk;
    for (const line of source.split(/\r?\n/)) if (line.trim()) pushLog(ctx, line);
  };
  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');
  proc.stdout?.on('data', (chunk: string) => { stdout += chunk; take(chunk); });
  proc.stderr?.on('data', (chunk: string) => { stderr += chunk; take(chunk); });
  const timer = setTimeout(() => { if (proc.pid) stopPid(proc.pid); }, BENCH_TIMEOUT_MS);

  const finish = (code: number | null, error: string | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    forgetPid('bench', proc.pid);
    if (child === proc) child = null;
    void (async () => {
      const [engine, driver] = await meta;
      const parsed = parseBenchOutput(`${stdout}\n${stderr}`);
      let runError = parsed.error;
      if (stopRequested) runError = runError || 'Stopped before the benchmark finished.';
      else if (error) runError = runError || error;
      else if (code && !runError && Object.keys(parsed.kinds).length === 0) runError = `The benchmark stopped with code ${code}.`;
      const run: BenchRun = {
        id: runId(startedAt, id),
        at: startedAt,
        recipe: id,
        exitCode: code,
        stopped: stopRequested,
        kinds: parsed.kinds,
        error: runError,
        engineBuild: engine.engineBuild,
        engineNote: engine.engineNote,
        driver: driver.driver,
        driverNote: driver.driverNote,
      };
      try { saveRun(benchDir(ctx), run); }
      catch (err) { pushLog(ctx, err instanceof Error ? err.message : String(err)); }
      running = false;
      activeRecipe = null;
      ctx.send('bench:done', { run });
    })();
  };
  proc.on('error', (err) => finish(1, err.message));
  proc.on('close', (code) => finish(code, null));
  pushLog(ctx, `Benchmarking ${id}`);
  return { ok: true };
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('bench:list', () => {
    try { return listRuns(benchDir(ctx)); } catch { return []; }
  });
  ipc.handle('bench:standards', () => readStandards(ctx.repoRoot()));
  ipc.handle('bench:status', () => ({ running, recipe: activeRecipe, log }));
  ipc.handle('bench:start', (_event, recipe: string) => startBench(ctx, recipe));
  ipc.handle('bench:stop', () => {
    const pid = child?.pid;
    if (!running || !pid) return { ok: false };
    stopRequested = true;
    stopPid(pid);
    return { ok: true };
  });
  ipc.handle('bench:export', async (_event, payload: { format?: string; runId?: string }) => {
    const format = payload?.format === 'md' ? 'md' : payload?.format === 'csv' ? 'csv' : null;
    if (!format) return { ok: false, error: 'Choose CSV or Markdown.' };
    let runs: BenchRun[];
    try { runs = listRuns(benchDir(ctx)); } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
    if (payload.runId) runs = runs.filter((run) => run.id === payload.runId);
    if (!runs.length) return { ok: false, error: 'There is no saved run to export.' };
    const standards = readStandards(ctx.repoRoot());
    const text = format === 'csv' ? runsToCsv(runs) : runsToMarkdown(runs, standards.expected);
    const result = await dialog.showSaveDialog({
      defaultPath: runs.length === 1 ? `${runs[0].recipe}.${format === 'csv' ? 'csv' : 'md'}` : `benchmarks.${format === 'csv' ? 'csv' : 'md'}`,
      filters: [{ name: format === 'csv' ? 'CSV' : 'Markdown', extensions: [format === 'csv' ? 'csv' : 'md'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(result.filePath, redactSecrets(text), 'utf8');
    return { ok: true };
  });
}
