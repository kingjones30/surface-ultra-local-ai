import { execFile, spawn, type ChildProcess } from 'child_process';
import type { IpcMain } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Host } from '../../host';
import { COPILOT_OPEN_REFUSAL, withCopilotClosed } from '../../copilotApp';
import { stopPid } from '../monitor/proc';
import { forgetPid, rememberPid } from '../../tracked';
import { redactSecrets } from '../../redact';
import { childEnv, safeCwd, toolPath } from '../../childProcess';
import { customRecipesPath, downloadedRecipeIds, readCustomRecipes, type CatalogRecipeLike } from '../library/files';
import { applyMcpMerge, readMcpText, serverNames } from './mcpFile';
import { autoModelOn } from '../copilot';
import { AUTO_MODEL_ID } from '../copilot/auto';
import { INSTALL_TOOLS, decorateProviders, parseProviderListJson, type InstallTool } from './logic';

export const prefixes = ['copilot-center'] as const;

let installChild: ChildProcess | null = null;
let pythonCmd: { cmd: string; prefix: string[] } | null | undefined;

function execText(cmd: string, args: string[]): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    execFile(toolPath(cmd), args, { timeout: 20000, windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv }, (err, stdout, stderr) => {
      resolve({ ok: !err, text: `${stdout ?? ''}${stderr ?? ''}` });
    });
  });
}

/**
 * Finds a Python that can actually read the app's scripts. The `py` launcher from Microsoft's Python Install Manager
 * runs as a packaged app, and Windows gives packaged apps a private view of %APPDATA%, where the app keeps its copy of
 * the scripts: that Python then reports "can't open file". So `python` is tried first, and every candidate must prove
 * it can see the script file before it is used.
 */
async function findPython(probeFile: string): Promise<{ cmd: string; prefix: string[] } | null> {
  if (pythonCmd) return pythonCmd;
  const check = 'import os, sys; sys.exit(0 if os.path.exists(sys.argv[1]) else 3)';
  for (const candidate of [{ cmd: 'python', prefix: [] as string[] }, { cmd: 'py', prefix: ['-3'] }]) {
    // Ask the launcher or alias for the real interpreter, then run that file directly: started by its own path it is
    // an ordinary process with the normal view of %APPDATA%.
    const where = await execText(candidate.cmd, [...candidate.prefix, '-c', 'import sys; print(sys.executable)']);
    const exe = where.ok ? where.text.trim().split(/\r?\n/).pop()?.trim() ?? '' : '';
    for (const run of [exe ? { cmd: exe, prefix: [] as string[] } : null, candidate]) {
      if (!run) continue;
      const probe = await execText(run.cmd, [...run.prefix, '-c', check, probeFile]);
      if (probe.ok) { pythonCmd = run; return run; }
    }
  }
  return null;
}

function runPython(py: { cmd: string; prefix: string[] }, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(py.cmd, [...py.prefix, ...args], { windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (err) => resolve({ code: 1, stdout, stderr: String(err) }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function copilotDb(): string {
  return path.join(os.homedir(), '.copilot', 'data.db');
}

function mcpConfigPath(): string {
  return path.join(os.homedir(), '.copilot', 'mcp-config.json');
}

function recommendedServers(repoRoot: string): { ok: true; servers: Record<string, unknown> } | { ok: false; error: string } {
  const file = path.join(repoRoot, 'docs', 'examples', 'mcp-config.example.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { mcpServers?: unknown };
    if (!parsed?.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) {
      return { ok: false, error: 'The example tools file has no mcpServers object.' };
    }
    return { ok: true, servers: parsed.mcpServers as Record<string, unknown> };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function recipeSets(ctx: Host): { downloadedIds: Set<string>; knownIds: Set<string> } {
  const settings = ctx.loadSettings();
  const custom = readCustomRecipes(customRecipesPath(ctx.repoRoot()));
  const catalog = ctx.catalogRecipes() as CatalogRecipeLike[];
  return {
    knownIds: new Set([...catalog.map((recipe) => String(recipe.id)), ...custom.recipes.map((recipe) => recipe.id)]),
    downloadedIds: new Set(downloadedRecipeIds(catalog, custom.recipes, settings.modelsDir)),
  };
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('copilot-center:providers', async () => {
    const db = copilotDb();
    if (!fs.existsSync(db)) return { ok: true, missing: true, providers: [] as const, error: null };
    const py = await findPython(path.join(ctx.repoRoot(), 'scripts', 'copilot_provider.py'));
    if (!py) return { ok: false, missing: false, providers: [], error: 'Python was not found, so the Copilot provider list could not be read.' };
    const script = path.join(ctx.repoRoot(), 'scripts', 'copilot_provider.py');
    const run = await runPython(py, [script, '--list', '--db', db]);
    if (run.code !== 0) return { ok: false, missing: false, providers: [], error: redactSecrets(run.stderr.trim()) || 'Could not read the Copilot provider list.' };
    const parsed = parseProviderListJson(run.stdout);
    if (!parsed.ok) return { ok: false, missing: false, providers: [], error: parsed.error };
    const port = ctx.loadSettings().routerPort;
    const sets = recipeSets(ctx);
    return { ok: true, missing: false, providers: decorateProviders(parsed.providers, `http://127.0.0.1:${port}/v1`, sets.downloadedIds, sets.knownIds), error: null };
  });

  ipc.handle('copilot-center:remove', async (_event, id: string) => {
    if (typeof id !== 'string' || !/^[\w.-]{1,80}$/.test(id) || id.startsWith('-')) return { ok: false, error: 'Choose a provider to remove.' };
    const py = await findPython(path.join(ctx.repoRoot(), 'scripts', 'copilot_provider.py'));
    if (!py) return { ok: false, error: 'Python was not found, so the provider was not removed.' };
    const script = path.join(ctx.repoRoot(), 'scripts', 'copilot_provider.py');
    let guarded: { result: { code: number; stdout: string; stderr: string }; reopened: boolean };
    try {
      guarded = await withCopilotClosed(ctx, () => runPython(py, [script, '--remove', '--id', id, '--db', copilotDb()]));
    } catch {
      return { ok: false, error: COPILOT_OPEN_REFUSAL };
    }
    const run = guarded.result;
    if (run.code !== 0) return { ok: false, error: redactSecrets(run.stderr.trim()) || 'Could not remove that provider.', reopened: guarded.reopened };
    return { ok: true, detail: redactSecrets(run.stdout.trim()), reopened: guarded.reopened };
  });

  ipc.handle('copilot-center:repair-all', async () => {
    const ids = [...recipeSets(ctx).downloadedIds];
    if (!ids.length) return { ok: false, error: 'No downloaded recipe to add.' };
    if (autoModelOn(ctx)) ids.push(AUTO_MODEL_ID); // its prompt limit follows the downloaded models
    let guarded: { result: { id: string; code: number }[]; reopened: boolean };
    try {
      // The provider script refuses while the app runs (it would overwrite the change): close it first, as the
      // Copilot connect flow does, and open it again afterwards.
      guarded = await withCopilotClosed(ctx, async () => {
        const results: { id: string; code: number }[] = [];
        for (const id of ids) {
          const code = await ctx.scriptRun('Add-Copilot-Provider.ps1', ['-Recipe', id]);
          results.push({ id, code });
          if (code !== 0) break;
        }
        return results;
      });
    } catch {
      return { ok: false, error: COPILOT_OPEN_REFUSAL };
    }
    const failed = guarded.result.find((item) => item.code !== 0);
    if (failed) return { ok: false, error: `Could not add ${failed.id}.`, results: guarded.result, reopened: guarded.reopened };
    return { ok: true, results: guarded.result, reopened: guarded.reopened };
  });

  ipc.handle('copilot-center:tools', () => {
    const recommended = recommendedServers(ctx.repoRoot());
    if (!recommended.ok) return { ok: false, error: recommended.error, servers: [], names: [] as string[] };
    const current = readMcpText(mcpConfigPath());
    return {
      ok: true,
      error: current.error,
      missing: current.text === null && !current.error,
      names: serverNames(current.text),
      servers: recommended.servers,
    };
  });

  ipc.handle('copilot-center:mcp-add', async (_event, serverId: string) => {
    const recommended = recommendedServers(ctx.repoRoot());
    if (!recommended.ok) return { ok: false, error: recommended.error };
    if (!Object.prototype.hasOwnProperty.call(recommended.servers, serverId)) return { ok: false, error: 'That tool is not in the example config.' };
    let guarded: { result: { ok: boolean; error?: string; changed?: boolean; backup?: string | null }; reopened: boolean };
    try {
      guarded = await withCopilotClosed(ctx, async () => applyMcpMerge(mcpConfigPath(), { [serverId]: recommended.servers[serverId] }));
    } catch {
      return { ok: false, error: COPILOT_OPEN_REFUSAL };
    }
    return { ...guarded.result, reopened: guarded.reopened };
  });

  ipc.handle('copilot-center:install', async (_event, tool: string) => {
    if (!Object.prototype.hasOwnProperty.call(INSTALL_TOOLS, tool)) return { ok: false, error: 'That install is not one of the local tools.' };
    if (installChild) return { ok: false, error: 'An install is already running.' };
    const args = INSTALL_TOOLS[tool as InstallTool];
    return await new Promise<{ ok: boolean; code?: number; error?: string }>((resolve) => {
      const child = spawn('uv', [...args], { windowsHide: true, cwd: safeCwd(), env: childEnv() as NodeJS.ProcessEnv });
      installChild = child;
      rememberPid('copilot:install', child.pid);
      const clear = () => { forgetPid('copilot:install', child.pid); installChild = null; };
      const emit = (line: string, done = false, code: number | null = null) => ctx.send('copilot-center:install-log', { tool, line: redactSecrets(line), done, code });
      child.stdout.on('data', (chunk) => String(chunk).split(/\r?\n/).forEach((line) => line && emit(line)));
      child.stderr.on('data', (chunk) => String(chunk).split(/\r?\n/).forEach((line) => line && emit(line)));
      child.on('error', (err) => { clear(); emit(String(err), true, 1); resolve({ ok: false, error: String(err) }); });
      child.on('close', (code) => { clear(); emit('', true, code ?? 1); resolve({ ok: code === 0, code: code ?? 1 }); });
    });
  });

  ipc.handle('copilot-center:install-stop', () => {
    const pid = installChild?.pid;
    if (!pid) return { ok: false, error: 'No install is running.' };
    stopPid(pid);
    return { ok: true };
  });
}
