import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { Host } from '../../host';
import { COPILOT_OPEN_REFUSAL, withCopilotClosed } from '../../copilotApp';
import { validRecipeId } from '../../buildLaunch';
import { childEnv } from '../../childProcess';
import { parseNvidiaSmiCsv } from '../monitor/parse';
import { runCaptured } from '../monitor/proc';
import { engineBlockedBySac, isSacBlockCode, readSacState } from '../../smartAppControl';
import {
  filesGateArgs, filesGateFromReport, judgeHashFile, providerGaps, reduceDoctor, summarizeRecipes,
  type CheckId, type DoctorFacts, type DoctorReport, type FileSeen, type FixId, type ProviderRow,
} from './reduce';

type Recipe = { id: string; title: string; files: { saveAs: string; size: number; sha256: string }[] };

function blankFacts(): DoctorFacts {
  return {
    platform: process.platform,
    archLabel: '',
    arm64: false,
    driverVersion: null,
    driverName: null,
    driverError: null,
    enginePresent: false,
    engineVersion: null,
    engineError: null,
    engineSacBlocked: false,
    routerRunning: false,
    routerError: null,
    servicesRunning: false,
    servicesError: null,
    npuReady: null,
    npuError: null,
    recipes: { intact: [], partial: [] },
    copilotInstalled: false,
    copilotDbFound: false,
    copilotDbError: null,
    providers: [],
    freeBytes: null,
    diskError: null,
  };
}

function emitDone(ctx: Host, facts: DoctorFacts, id: CheckId) {
  const row = reduceDoctor(facts).find((item) => item.id === id);
  if (row) ctx.send('doctor:progress', { phase: 'done', item: row });
}

function httpOk(urlStr: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: boolean) => { if (!settled) { settled = true; resolve(value); } };
    try {
      const url = new URL(urlStr);
      if (url.hostname !== '127.0.0.1') { done(false); return; }
      const req = http.get({ hostname: '127.0.0.1', port: url.port, path: url.pathname, timeout: 4000 }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try { done(res.statusCode === 200 && (JSON.parse(body) as { status?: string }).status === 'ok'); }
          catch { done(false); }
        });
      });
      req.on('timeout', () => { req.destroy(); done(false); });
      req.on('error', () => done(false));
    } catch { done(false); }
  });
}

function safeName(name: string): boolean {
  return !!name && !name.includes('..') && !path.isAbsolute(name) && !name.includes('/') && !name.includes('\\');
}

function seenFiles(modelsDir: string, recipes: Recipe[]): Record<string, FileSeen> {
  const seen: Record<string, FileSeen> = {};
  for (const recipe of recipes) {
    for (const file of recipe.files) {
      if (!safeName(file.saveAs) || seen[file.saveAs]) continue;
      const full = path.join(modelsDir, file.saveAs);
      let exists: boolean;
      let size: number | null = null;
      try {
        const st = fs.statSync(full);
        exists = st.isFile();
        size = exists ? st.size : null;
      } catch { exists = false; }
      let part: boolean;
      try { part = fs.statSync(`${full}.part`).isFile(); } catch { part = false; }
      seen[file.saveAs] = { exists, size, part };
    }
  }
  return seen;
}

function copilotInstalled(): boolean {
  const base = process.env.LOCALAPPDATA;
  if (!base) return false;
  return [
    path.join(base, 'Programs', 'GitHub Copilot', 'GitHub Copilot.exe'),
    path.join(base, 'Programs', 'GitHub Copilot', 'github.exe'),
  ].some((file) => fs.existsSync(file));
}

async function copilotRows(recipeIds: string[]): Promise<{ found: boolean; error: string | null; rows: ProviderRow[] }> {
  const dbPath = path.join(process.env.USERPROFILE || os.homedir(), '.copilot', 'data.db');
  if (!fs.existsSync(dbPath)) return { found: false, error: null, rows: [] };
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 3000 });
    try {
      const placeholders = recipeIds.map(() => '?').join(', ');
      const sql = recipeIds.length
        ? `SELECT pm.model_id AS model_id, mp.settings_json AS settings_json
           FROM provider_models pm
           JOIN model_providers mp ON mp.id = pm.provider_id
           WHERE pm.model_id IN (${placeholders})`
        : '';
      const table = sql
        ? db.prepare(sql).all(...recipeIds) as { model_id: string; settings_json: string }[]
        : [];
      const rows: ProviderRow[] = [];
      for (const row of table) {
        try {
          const settings = JSON.parse(row.settings_json) as { baseUrl?: unknown };
          if (typeof settings.baseUrl === 'string') rows.push({ modelId: row.model_id, baseUrl: settings.baseUrl });
        } catch { /* skip a row with unreadable settings */ }
      }
      return { found: true, error: null, rows };
    } finally { db.close(); }
  } catch (err) {
    return { found: true, error: `Copilot's model list could not be read. ${err instanceof Error ? err.message : String(err)}`, rows: [] };
  }
}

async function measure(ctx: Host): Promise<DoctorFacts> {
  const facts = blankFacts();
  const settings = ctx.loadSettings();
  const recipes = (ctx.catalogRecipes() as Recipe[]).filter((recipe) => recipe && typeof recipe.id === 'string');

  ctx.send('doctor:progress', { phase: 'start', id: 'arm' });
  const envArch = process.env.PROCESSOR_ARCHITECTURE || '';
  const wow = process.env.PROCESSOR_ARCHITEW6432 || '';
  facts.archLabel = envArch || process.arch;
  facts.arm64 = process.platform === 'win32' && (process.arch === 'arm64' || /ARM64/i.test(envArch) || /ARM64/i.test(wow));
  emitDone(ctx, facts, 'arm');

  ctx.send('doctor:progress', { phase: 'start', id: 'driver' });
  const smi = await runCaptured('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader,nounits'], 8000);
  if (smi.error && /ENOENT/i.test(smi.error) && !smi.stdout.trim()) {
    facts.driverError = 'nvidia-smi is not on PATH, so the driver could not be read.';
  } else {
    const reading = parseNvidiaSmiCsv(smi.stdout.trim() ? smi.stdout : `${smi.stderr}\n${smi.error ?? ''}`, ['name', 'driver_version']);
    facts.driverName = reading.name;
    facts.driverVersion = reading.driver;
    facts.driverError = reading.driver ? null : (reading.unavailable || reading.notes.driver || 'nvidia-smi did not report a driver version.');
  }
  emitDone(ctx, facts, 'driver');

  ctx.send('doctor:progress', { phase: 'start', id: 'engine' });
  const exe = path.join(settings.engineDir, 'llama-server.exe');
  facts.enginePresent = fs.existsSync(exe);
  if (!facts.enginePresent) facts.engineError = 'The engine program llama-server.exe is not in the engine folder.';
  else {
    const version = await runCaptured(exe, ['--version'], 15000);
    if (version.timedOut) facts.engineError = 'llama-server.exe --version did not finish in time.';
    else {
      const line = `${version.stdout}\n${version.stderr}`.split(/\r?\n/).map((item) => item.trim()).find(Boolean);
      facts.engineVersion = line ? line.slice(0, 300) : null;
      if (!line) facts.engineError = version.error || 'llama-server.exe did not print a version.';
    }
    if (!facts.engineVersion || isSacBlockCode(version.code)) {
      const state = isSacBlockCode(version.code) ? 'on' : await readSacState((command, args, ms) => runCaptured(command, args, ms));
      facts.engineSacBlocked = engineBlockedBySac(state, version);
    }
  }
  emitDone(ctx, facts, 'engine');

  ctx.send('doctor:progress', { phase: 'start', id: 'router' });
  facts.routerRunning = await httpOk(`http://127.0.0.1:${settings.routerPort}/health`);
  facts.routerError = facts.routerRunning ? null : 'The model router is not running.';
  emitDone(ctx, facts, 'router');

  ctx.send('doctor:progress', { phase: 'start', id: 'services' });
  try {
    const health = await ctx.servicesHealth();
    if (health.running && !('error' in health)) {
      facts.servicesRunning = true;
      facts.npuReady = typeof health.npuReady === 'boolean' ? health.npuReady : null;
      facts.npuError = typeof health.npuError === 'string' ? health.npuError : null;
    } else {
      facts.servicesRunning = false;
      facts.servicesError = 'error' in health && health.error ? health.error : 'Voice and search is not running.';
    }
  } catch (err) {
    facts.servicesError = err instanceof Error ? err.message : String(err);
  }
  emitDone(ctx, facts, 'services');

  ctx.send('doctor:progress', { phase: 'start', id: 'recipes' });
  facts.recipes = summarizeRecipes(recipes, seenFiles(settings.modelsDir, recipes));
  emitDone(ctx, facts, 'recipes');

  ctx.send('doctor:progress', { phase: 'start', id: 'copilot' });
  facts.copilotInstalled = copilotInstalled();
  if (facts.copilotInstalled) {
    const db = await copilotRows(facts.recipes.intact.map((recipe) => recipe.id));
    facts.copilotDbFound = db.found;
    facts.copilotDbError = db.error;
    facts.providers = providerGaps(facts.recipes.intact, db.rows, `http://127.0.0.1:${settings.routerPort}/v1`);
  }
  emitDone(ctx, facts, 'copilot');

  ctx.send('doctor:progress', { phase: 'start', id: 'disk' });
  try {
    if (!settings.modelsDir) throw new Error('unset');
    const st = await fs.promises.statfs(path.parse(settings.modelsDir).root);
    const bytes = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(bytes) || bytes < 0) facts.diskError = 'Free space on the models drive could not be read.';
    else facts.freeBytes = bytes;
  } catch {
    facts.diskError = settings.modelsDir ? 'Free space on the models drive could not be read.' : 'The models folder is not set.';
  }
  emitDone(ctx, facts, 'disk');

  return facts;
}

export async function runChecks(ctx: Host): Promise<DoctorReport> {
  const facts = await measure(ctx);
  return { at: new Date().toISOString(), items: reduceDoctor(facts), hash: null };
}

function hashFile(file: string, total: number, onBytes: (seen: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    let seen = 0;
    stream.on('data', (chunk) => { seen += chunk.length; if (seen === total || seen % (32 * 1024 * 1024) < chunk.length) onBytes(seen); hash.update(chunk); });
    stream.on('error', reject);
    stream.on('end', () => { onBytes(total); resolve(hash.digest('hex')); });
  });
}

async function hashLocal(ctx: Host, recipe: Recipe, modelsDir: string): Promise<{ ok: boolean; detail: string }> {
  const lines: string[] = [];
  let ok = true;
  for (const file of recipe.files) {
    if (!safeName(file.saveAs)) { ok = false; lines.push(`${file.saveAs} was skipped because the name is not a single file name.`); continue; }
    const full = path.join(modelsDir, file.saveAs);
    let exists: boolean;
    let size: number | null = null;
    try {
      const st = await fs.promises.stat(full);
      exists = st.isFile();
      size = exists ? st.size : null;
    } catch { exists = false; }
    let sha: string | null = null;
    if (exists && size === file.size) {
      try { sha = await hashFile(full, file.size, (seen) => ctx.send('doctor:hash-progress', { saveAs: file.saveAs, seen, total: file.size })); }
      catch (err) { lines.push(`${file.saveAs} could not be hashed. ${err instanceof Error ? err.message : String(err)}`); ok = false; continue; }
    }
    const judged = judgeHashFile(file, { exists, size, sha256: sha });
    if (!judged.ok) ok = false;
    lines.push(judged.detail);
  }
  return { ok, detail: lines.join(' ') };
}

async function hashViaCli(ctx: Host, recipeId: string): Promise<{ ran: boolean; ok: boolean; detail: string } | null> {
  // The builder's packages may still be copying in the background after a first start or an update.
  try { await ctx.builderReady(); } catch { return null; }
  const cli = path.join(ctx.repoRoot(), 'builder', 'dist', 'cli.js');
  if (!fs.existsSync(cli)) return null;
  // Hashing needs no secrets: the app's environment without tokens or keys, plus Node mode for this binary.
  const env = { ...childEnv(), ELECTRON_RUN_AS_NODE: '1' } as NodeJS.ProcessEnv;
  const help = await runCaptured(process.execPath, [cli, '--help'], 20000, { cwd: ctx.repoRoot(), env });
  const args = filesGateArgs(`${help.stdout}\n${help.stderr}`, recipeId);
  if (!args) return { ran: false, ok: false, detail: '' };
  const run = await runCaptured(process.execPath, [cli, ...args], 20 * 60 * 1000, { cwd: ctx.repoRoot(), env });
  const start = run.stdout.indexOf('{');
  const end = run.stdout.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { ran: false, ok: false, detail: run.stderr.trim() || run.error || 'The build tool did not print a files result.' };
  }
  try {
    const parsed = filesGateFromReport(JSON.parse(run.stdout.slice(start, end + 1)) as unknown);
    if (!parsed) return { ran: false, ok: false, detail: 'The build tool finished without a files result.' };
    return { ran: true, ok: parsed.ok, detail: parsed.detail };
  } catch {
    return { ran: false, ok: false, detail: 'The build tool answer was not a files result.' };
  }
}

export async function hashRecipe(ctx: Host, recipeId: string): Promise<{ ok: boolean; detail: string }> {
  const id = validRecipeId(recipeId, ctx.recipeIds());
  if (!id) return { ok: false, detail: 'Pick a model from the catalog.' };
  const recipe = (ctx.catalogRecipes() as Recipe[]).find((item) => item.id === id);
  if (!recipe || !recipe.files?.length) return { ok: false, detail: 'That model has no files in the catalog.' };
  const viaCli = await hashViaCli(ctx, id);
  if (viaCli?.ran) return { ok: viaCli.ok, detail: viaCli.detail };
  const local = await hashLocal(ctx, recipe, ctx.loadSettings().modelsDir);
  const cliMissing = !fs.existsSync(path.join(ctx.repoRoot(), 'builder', 'dist', 'cli.js'));
  const why = cliMissing
    ? 'The build tool is not installed with this copy of the app, so the files were hashed on this PC.'
    : viaCli?.detail
      ? `The build tool did not complete a files-only check (${viaCli.detail}). The files were hashed on this PC.`
      : 'The build tool cannot run the files check on its own, so the files were hashed on this PC.';
  return { ok: local.ok, detail: `${why} ${local.detail}` };
}

export async function applyFix(ctx: Host, action: FixId, recipeIds: string[]): Promise<{ ok: boolean; detail: string }> {
  if (action === 'smart-app-control') {
    const opened = await ctx.engineOpenSmartAppControl();
    return opened.ok
      ? { ok: true, detail: 'Windows Security is open on Smart App Control. Choose Off, then select Run checks again.' }
      : { ok: false, detail: opened.error ?? 'Windows Security did not open.' };
  }
  if (action === 'start-router') {
    const code = await ctx.scriptRun('Start-Local-Models.ps1', []);
    return { ok: code === 0, detail: code === 0 ? 'The router start script finished.' : `The router start script stopped with code ${code}. The log has the details.` };
  }
  if (action === 'start-services') {
    const code = await ctx.scriptRun('Start-AI-Services.ps1', []);
    return { ok: code === 0, detail: code === 0 ? 'The voice and search start script finished.' : `The voice and search start script stopped with code ${code}. The log has the details.` };
  }
  const ids = [...new Set(recipeIds)].filter((recipe) => validRecipeId(recipe, ctx.recipeIds()));
  if (!ids.length) return { ok: false, detail: 'Pick a model from the catalog.' };
  if (action === 'add-copilot') {
    // The provider script refuses while the app runs (it would overwrite the change): close it first, as the
    // Copilot connect flow does, and open it again afterwards.
    let failures: string[];
    try {
      ({ result: failures } = await withCopilotClosed(ctx, async () => {
        const failed: string[] = [];
        for (const recipe of ids) {
          const code = await ctx.scriptRun('Add-Copilot-Provider.ps1', ['-Recipe', recipe]);
          if (code !== 0) failed.push(`${recipe} was not added (script code ${code}). The log has the details.`);
        }
        return failed;
      }));
    } catch {
      return { ok: false, detail: COPILOT_OPEN_REFUSAL };
    }
    return failures.length ? { ok: false, detail: failures.join(' ') } : { ok: true, detail: 'Added to Copilot.' };
  }
  const problems: string[] = [];
  for (const recipe of ids) {
    if (action === 'redownload') {
      const result = await ctx.modelsDownload(recipe);
      if (!result?.ok) problems.push(typeof result?.error === 'string' ? result.error : `${recipe} did not download.`);
    }
  }
  if (action !== 'redownload') return { ok: false, detail: 'That fix is not available.' };
  return problems.length ? { ok: false, detail: problems.join(' ') } : { ok: true, detail: 'The download finished.' };
}
