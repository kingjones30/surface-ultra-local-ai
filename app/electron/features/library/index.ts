import { execFile, spawn, type ChildProcess } from 'child_process';
import { app, dialog } from 'electron';
import type { IpcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { Host } from '../../host';
import { scriptChildEnv } from '../../buildLaunch';
import { toolPath } from '../../childProcess';
import { stopPid } from '../monitor/proc';
import { forgetPid, rememberPid } from '../../tracked';
import {
  applyDelete, customRecipesPath, dropCustomRecipe, fileDeletePlan, hashFile,
  prepareImport, readCustomRecipes, readVerifyStore, readyChatRecipes, recipeDeletePlan, snapshotLibrary,
  storeCustomRecipe, verifyStorePath, writeVerifyStore,
  type CatalogRecipeLike,
} from './files';
import { filesOnlyGateArgs, normalizePath, samePath, validateCustomRecipe, type CustomRecipeInput, type VerifyRecord } from './logic';
import { deletableTarget, readableUserFile } from '../../pathGuard';

export const prefixes = ['library'] as const;

let repairChild: ChildProcess | null = null;
let gateHelpCache: string | null | undefined;

function execText(cmd: string, args: string[], cwd?: string, timeout = 20000): Promise<{ code: number; text: string }> {
  return new Promise((resolve) => {
    const options: { cwd?: string; timeout?: number; windowsHide: boolean; maxBuffer: number } = { cwd, windowsHide: true, maxBuffer: 4_000_000 };
    if (timeout > 0) options.timeout = timeout;
    execFile(cmd, args, options, (err, stdout, stderr) => {
      const text = `${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`;
      resolve({ code: err && 'code' in err && typeof err.code === 'number' ? err.code : err ? 1 : 0, text });
    });
  });
}

async function filesGate(repoRoot: string, recipeId: string): Promise<{ supported: false } | { supported: true; pass: boolean; detail: string }> {
  const cli = path.join(repoRoot, 'builder', 'dist', 'cli.js');
  if (!fs.existsSync(cli)) return { supported: false };
  if (gateHelpCache === undefined) {
    const help = await execText('node', [cli, '--help'], repoRoot, 20000);
    gateHelpCache = help.code === 0 || help.text.includes('gates') ? help.text : null;
  }
  if (!gateHelpCache) return { supported: false };
  const args = filesOnlyGateArgs(gateHelpCache, recipeId);
  if (!args) return { supported: false };
  const run = await execText('node', [cli, ...args], repoRoot, 0);
  let detail = run.text.trim();
  let pass = false;
  try {
    const report = JSON.parse(run.text.slice(run.text.indexOf('{'))) as { pass?: boolean; gates?: { id?: string; status?: string; detail?: string }[] };
    const files = report.gates?.find((gate) => gate.id === 'files');
    pass = files?.status === 'pass';
    detail = files?.detail || detail;
  } catch { /* the CLI text is the detail */ }
  return { supported: true, pass, detail };
}

function loadBundle(ctx: Host) {
  const settings = ctx.loadSettings();
  const file = customRecipesPath(ctx.repoRoot());
  const custom = readCustomRecipes(file);
  const catalog = ctx.catalogRecipes() as CatalogRecipeLike[];
  const verified = readVerifyStore(verifyStorePath(app.getPath('userData')));
  const built = snapshotLibrary({ modelsDir: settings.modelsDir, catalog, custom: custom.recipes, verified });
  return { settings, file, custom, catalog, verified, ...built };
}

function remember(absolutePath: string, record: VerifyRecord, verified: Record<string, VerifyRecord>) {
  const next = { ...verified, [normalizePath(absolutePath)]: record };
  writeVerifyStore(verifyStorePath(app.getPath('userData')), next);
  return next;
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('library:list', () => {
    const bundle = loadBundle(ctx);
    return { ok: !bundle.error, snapshot: bundle.snapshot, error: bundle.error, customError: bundle.custom.error };
  });

  ipc.handle('library:sources', () => {
    const file = customRecipesPath(ctx.repoRoot());
    const custom = readCustomRecipes(file);
    return { recipes: readyChatRecipes(custom.recipes), error: custom.error };
  });

  ipc.handle('library:pick', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose a .gguf file',
      properties: ['openFile'],
      filters: [{ name: 'GGUF model', extensions: ['gguf'] }],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false as const };
    return { ok: true as const, path: result.filePaths[0] };
  });

  ipc.handle('library:import', async (_event, input: CustomRecipeInput) => {
    const bundle = loadBundle(ctx);
    const ids = bundle.catalog.map((recipe) => String(recipe.id));
    const checked = validateCustomRecipe(input, ids);
    if (!checked.ok) return checked;
    const measured = [];
    for (const file of checked.files) {
      const opened = readableUserFile(file.absolutePath);
      if (!opened.ok) return { ok: false as const, errors: [opened.error] };
      try {
        const sha256 = await hashFile(opened.path, (received, total) => {
          ctx.send('library:verify-progress', { phase: 'import', absolutePath: file.absolutePath, received, total, state: 'hashing', message: 'Reading the file…' });
        });
        measured.push({ role: file.role, absolutePath: opened.path, size: fs.statSync(opened.path).size, sha256 });
        ctx.send('library:verify-progress', { phase: 'import', absolutePath: file.absolutePath, received: measured.at(-1)!.size, total: measured.at(-1)!.size, state: 'done', message: 'Fingerprint saved.' });
      } catch (e) {
        return { ok: false as const, errors: [e instanceof Error ? e.message : String(e)] };
      }
    }
    const taken = new Set<string>();
    for (const recipe of bundle.catalog) for (const file of recipe.files ?? []) if (file.saveAs) taken.add(file.saveAs.toLowerCase());
    for (const recipe of bundle.custom.recipes) for (const file of recipe.files) taken.add(file.saveAs.toLowerCase());
    const prepared = prepareImport(input, ids, taken, measured);
    if (!prepared.ok) return prepared;
    const saved = storeCustomRecipe(bundle.file, prepared.recipe);
    if ('error' in saved) return { ok: false as const, errors: [saved.error] };
    return { ok: true as const, recipe: prepared.recipe, backup: saved.backup };
  });

  ipc.handle('library:verify', async (_event, absolutePath: string) => {
    const bundle = loadBundle(ctx);
    const row = bundle.snapshot.files.find((file) => samePath(file.absolutePath, absolutePath));
    if (!row) return { ok: false, error: 'That file is not in the library.' };
    if (!row.expected) return { ok: false, error: 'Nothing to check this file against. No recipe lists its size and fingerprint.' };
    if ('conflict' in row.expected) return { ok: false, error: 'Recipes disagree on this file, so it was not checked.' };
    const expected = row.expected;
    let size: number;
    try { size = fs.statSync(row.absolutePath).size; } catch {
      remember(row.absolutePath, { at: new Date().toISOString(), ok: false, size: 0, sha256: '' }, bundle.verified);
      return { ok: false, error: 'The file is not there.' };
    }
    if (size !== expected.size) {
      remember(row.absolutePath, { at: new Date().toISOString(), ok: false, size, sha256: '' }, bundle.verified);
      return { ok: false, error: `Size is ${size} bytes. The recipe lists ${expected.size} bytes.` };
    }
    const catalogOwner = bundle.known.find((file) => !file.custom && samePath(file.absolutePath, row.absolutePath));
    if (catalogOwner) {
      // The builder's packages may still be copying in the background after a first start or an update.
      const builderOk = await ctx.builderReady().then(() => true, () => false);
      const gate = builderOk ? await filesGate(ctx.repoRoot(), catalogOwner.recipeId) : { supported: false as const };
      if (gate.supported) {
        const at = new Date().toISOString();
        remember(row.absolutePath, { at, ok: gate.pass, size, sha256: gate.pass ? expected.sha256 : '' }, bundle.verified);
        ctx.send('library:verify-progress', { phase: 'verify', absolutePath: row.absolutePath, received: size, total: size, state: gate.pass ? 'done' : 'fail', message: gate.detail });
        return { ok: gate.pass, error: gate.pass ? null : gate.detail, via: 'files-gate' };
      }
    }
    try {
      const sha256 = await hashFile(row.absolutePath, (received, total) => {
        ctx.send('library:verify-progress', { phase: 'verify', absolutePath: row.absolutePath, received, total, state: 'hashing', message: 'Checking the fingerprint…' });
      });
      const ok = sha256.toLowerCase() === expected.sha256.toLowerCase();
      remember(row.absolutePath, { at: new Date().toISOString(), ok, size, sha256 }, bundle.verified);
      ctx.send('library:verify-progress', { phase: 'verify', absolutePath: row.absolutePath, received: size, total: size, state: ok ? 'done' : 'fail', message: ok ? 'Fingerprint matches.' : 'Fingerprint does not match.' });
      return { ok, error: ok ? null : `Fingerprint does not match. Got ${sha256}.`, sha256, via: 'hash' };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipc.handle('library:plan-delete', (_event, absolutePath: string) => {
    const bundle = loadBundle(ctx);
    return fileDeletePlan(absolutePath, bundle.known);
  });

  ipc.handle('library:delete', (_event, payload: { absolutePath?: string; confirm?: boolean }) => {
    if (!payload?.confirm) return { ok: false, error: 'Delete was not confirmed.' };
    const bundle = loadBundle(ctx);
    const plan = fileDeletePlan(String(payload.absolutePath ?? ''), bundle.known);
    if ('error' in plan) return { ok: false, error: plan.error };
    const applied = applyDelete(bundle.settings.modelsDir, bundle.known, plan);
    if ('error' in applied) return { ok: false, error: applied.error };
    return { ok: true, removed: applied.removed, recipesStopped: plan.recipesStopped };
  });

  ipc.handle('library:plan-delete-recipe', (_event, id: string) => {
    const bundle = loadBundle(ctx);
    return recipeDeletePlan(id, bundle.known);
  });

  ipc.handle('library:delete-recipe', (_event, payload: { id?: string; confirm?: boolean }) => {
    if (!payload?.confirm) return { ok: false, error: 'Delete was not confirmed.' };
    const bundle = loadBundle(ctx);
    const plan = recipeDeletePlan(String(payload.id ?? ''), bundle.known);
    if ('error' in plan) return { ok: false, error: plan.error };
    const applied = applyDelete(bundle.settings.modelsDir, bundle.known, plan);
    if ('error' in applied) return { ok: false, error: applied.error };
    const dropped = dropCustomRecipe(bundle.file, String(payload.id));
    if ('error' in dropped) return { ok: false, error: dropped.error, removed: applied.removed };
    return { ok: true, removed: applied.removed, kept: plan.keep, recipesStopped: plan.recipesStopped, backup: dropped.backup };
  });

  ipc.handle('library:plan-repair', (_event, absolutePath: string) => {
    const bundle = loadBundle(ctx);
    const row = bundle.snapshot.files.find((file) => samePath(file.absolutePath, absolutePath));
    if (!row) return { error: 'That file is not in the library.' };
    if (!row.repairRecipeId) return { error: 'This file was imported. Copy it back into place yourself. There is no download to repeat.' };
    const owner = bundle.known.find((file) => file.recipeId === row.repairRecipeId && !file.custom && (samePath(file.absolutePath, row.absolutePath) || row.name.toLowerCase() === `${file.saveAs.toLowerCase()}.part`));
    const dest = owner?.absolutePath ?? row.absolutePath;
    const remove = [dest, `${dest}.part`].filter((item, index, all) => all.indexOf(item) === index && fs.existsSync(item));
    const title = bundle.catalog.find((recipe) => String(recipe.id) === row.repairRecipeId)?.title ?? row.repairRecipeId;
    return { recipeId: row.repairRecipeId, recipeTitle: title, remove };
  });

  ipc.handle('library:repair', async (_event, payload: { absolutePath?: string; confirm?: boolean }) => {
    if (!payload?.confirm) return { ok: false, error: 'Repair was not confirmed.' };
    if (repairChild) return { ok: false, error: 'A repair is already running.' };
    const bundle = loadBundle(ctx);
    const row = bundle.snapshot.files.find((file) => samePath(file.absolutePath, String(payload.absolutePath ?? '')));
    if (!row?.repairRecipeId) return { ok: false, error: 'This file was imported. Copy it back into place yourself. There is no download to repeat.' };
    const owner = bundle.known.find((file) => file.recipeId === row.repairRecipeId && !file.custom && (samePath(file.absolutePath, row.absolutePath) || row.name.toLowerCase() === `${file.saveAs.toLowerCase()}.part`));
    const dest = owner?.absolutePath ?? row.absolutePath;
    for (const target of [dest, `${dest}.part`]) {
      const gate = deletableTarget(target, bundle.settings.modelsDir, bundle.known);
      if (!gate.ok) return { ok: false, error: gate.error };
      if ('skip' in gate) continue;
      fs.unlinkSync(gate.path);
    }
    const script = path.join(ctx.repoRoot(), 'scripts', 'Get-Model.ps1');
    const services = ctx.servicePaths();
    const env = scriptChildEnv(process.env, {
      modelsDir: bundle.settings.modelsDir,
      llamaServer: path.join(bundle.settings.engineDir, 'llama-server.exe'),
      routerPort: bundle.settings.routerPort,
      servicesDir: services.servicesDir,
      servicesPort: services.servicesPort,
    }) as NodeJS.ProcessEnv;
    return await new Promise((resolve) => {
      const child = spawn(toolPath('powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Recipe', row.repairRecipeId!], { cwd: ctx.repoRoot(), env, windowsHide: true });
      repairChild = child;
      rememberPid('library:repair', child.pid);
      const clear = () => { forgetPid('library:repair', child.pid); repairChild = null; };
      child.stdout.on('data', (chunk) => String(chunk).split(/\r?\n/).forEach((line) => line && ctx.log(line)));
      child.stderr.on('data', (chunk) => String(chunk).split(/\r?\n/).forEach((line) => line && ctx.log(line)));
      child.on('error', (err) => { clear(); resolve({ ok: false, error: String(err) }); });
      child.on('close', (code) => { clear(); resolve({ ok: code === 0, code: code ?? 1 }); });
    });
  });

  ipc.handle('library:repair-stop', () => {
    const pid = repairChild?.pid;
    if (!pid) return { ok: false, error: 'No repair is running.' };
    stopPid(pid);
    return { ok: true };
  });
}
