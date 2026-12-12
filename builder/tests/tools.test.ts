import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJournal } from '../src/journal.js';
import { getRecipe, loadSettings } from '../src/settings.js';
import { checkPc, describeEngine, modelBudgetGB, parseNvidiaSmiCsv } from '../src/tools/check-pc.js';
import { overridesDifferFromIni, effectivePresetEntries, getPreset, setPresetValue } from '../src/tools/preset.js';
import { readLog } from '../src/tools/read-log.js';
import { downloadRecipe, listRecipes } from '../src/tools/recipes.js';
import { backupFileFromOutput, newestBackupSince } from '../src/tools/register-copilot.js';
import { routerRestartPlan, stopWillChangePid, loadModel } from '../src/tools/router.js';
import { runGatesTool } from '../src/tools/run-gates.js';
import { decodePowershell, runPowershellFile, runRepoScript } from '../src/tools/run-script.js';
import { PresetValidationError, validatePresetValue } from '../src/validate.js';
import { makeTempRepo, pushEnv, removeTemp, worktreeRoot } from './helpers.js';

function listen(host: string, handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address() as AddressInfo;
      resolve({ server, port: address.port });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

async function freePort(host: string): Promise<number> {
  const { server, port } = await listen(host, (_req, res) => { res.end(); });
  await closeServer(server);
  return port;
}

function routerHost(): string {
  return new URL(loadSettings().routerBase).hostname;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

describe('preset validation', () => {
  let root = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    restore = pushEnv({
      SURFACE_ULTRA_REPO: root,
      SURFACE_ULTRA_MODELSDIR: path.join(root, 'models'),
      SURFACE_ULTRA_SERVICESDIR: path.join(root, 'services'),
      SURFACE_ULTRA_ROUTERPORT: undefined,
    });
  });

  afterEach(() => {
    restore();
    removeTemp(root);
    root = '';
  });

  it('accepts in-range values and rejects bad keys, types, the ctx-size cap, and a draft spec-type without a draft file', () => {
    const qwen = getRecipe('qwen3.8-27b-fast');
    const inkling = getRecipe('inkling-2-mini-fast');
    const gemma = getRecipe('gemma-4-26b-a4b-fast');

    expect(validatePresetValue(qwen, 'ctx-size', 8192)).toBe(8192);
    expect(validatePresetValue(qwen, 'ctx-size', 131072)).toBe(131072);
    expect(validatePresetValue(gemma, 'ctx-size', 262144)).toBe(262144);
    expect(validatePresetValue(qwen, 'ubatch-size', 256)).toBe(256);
    expect(validatePresetValue(qwen, 'flash-attn', 'on')).toBe('on');
    expect(validatePresetValue(inkling, 'spec-type', 'none')).toBe('none');
    expect(validatePresetValue(inkling, 'spec-type', 'ngram-simple')).toBe('ngram-simple');
    expect(validatePresetValue(gemma, 'spec-type', 'ngram-simple,draft-mtp')).toBe('ngram-simple,draft-mtp');
    expect(validatePresetValue(qwen, 'spec-type', 'draft-mtp')).toBe('draft-mtp');

    expect(() => validatePresetValue(qwen, 'temp', 0.6)).toThrow(PresetValidationError);
    expect(() => validatePresetValue(qwen, 'temp', 0.6)).toThrow(/Unknown preset key 'temp'/);
    expect(() => validatePresetValue(qwen, 'ctx-size', 8191)).toThrow(/integer from 8192 to 262144/);
    expect(() => validatePresetValue(qwen, 'ctx-size', 262145)).toThrow(/integer from 8192 to 262144/);
    expect(() => validatePresetValue(qwen, 'ctx-size', 8192.5)).toThrow(/integer from 8192 to 262144/);
    expect(() => validatePresetValue(qwen, 'ctx-size', '8192')).toThrow(/integer from 8192 to 262144/);
    expect(() => validatePresetValue(qwen, 'ctx-size', 131073)).toThrow(/exceeds the catalog ctx-size 131072/);
    expect(() => validatePresetValue(qwen, 'ctx-size', 262144)).toThrow(/exceeds the catalog ctx-size 131072/);
    expect(() => validatePresetValue(qwen, 'ubatch-size', 300)).toThrow(/ubatch-size must be one of/);
    expect(() => validatePresetValue(qwen, 'ubatch-size', '256')).toThrow(/ubatch-size must be one of/);
    expect(() => validatePresetValue(qwen, 'flash-attn', true)).toThrow(/flash-attn must be one of/);
    expect(() => validatePresetValue(qwen, 'flash-attn', 'ON')).toThrow(/flash-attn must be one of/);
    expect(() => validatePresetValue(inkling, 'spec-type', 'draft-mtp')).toThrow(/has no draft file/);
    expect(() => validatePresetValue(inkling, 'spec-type', 'ngram-simple,draft-mtp')).toThrow(/has no draft file/);
  });

  it('journals a preset change before writing and leaves the file alone when validation fails', () => {
    const file = path.join(root, 'config', 'overrides.json');
    const first = setPresetValue('qwen3.8-27b-fast', 'ctx-size', 8192);
    expect(first.detail).toMatch(/Saved ctx-size = 8192/);
    expect(readJournal()).toHaveLength(1);
    expect(readJournal()[0].result).toBe('ok');
    expect(readJournal()[0].undo[0].previous).toBeNull();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ 'qwen3.8-27b-fast': { 'ctx-size': 8192 } });

    setPresetValue('qwen3.8-27b-fast', 'flash-attn', 'off');
    const body = JSON.parse(fs.readFileSync(file, 'utf8')) as { 'qwen3.8-27b-fast': Record<string, unknown> };
    expect(body['qwen3.8-27b-fast']).toEqual({ 'ctx-size': 8192, 'flash-attn': 'off' });
    expect(readJournal()[1].undo[0].previous).toContain('"ctx-size": 8192');

    const before = fs.readFileSync(file, 'utf8');
    const count = readJournal().length;
    expect(() => setPresetValue('qwen3.8-27b-fast', 'temp', 0.6)).toThrow(/Unknown preset key/);
    expect(() => setPresetValue('qwen3.8-27b-fast', 'ctx-size', 131073)).toThrow(/exceeds the catalog ctx-size/);
    expect(() => setPresetValue('inkling-2-mini-fast', 'spec-type', 'draft-mtp')).toThrow(/has no draft file/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(readJournal()).toHaveLength(count);

    const same = setPresetValue('qwen3.8-27b-fast', 'flash-attn', 'off');
    expect(same.detail).toMatch(/already off/);
    expect(readJournal()).toHaveLength(count);

    const preset = getPreset('qwen3.8-27b-fast');
    expect(preset.catalog['ctx-size']).toBe(131072);
    expect(preset.overrides).toEqual({ 'ctx-size': 8192, 'flash-attn': 'off' });
  });

  it('does not journal a corrupt overrides file', () => {
    const file = path.join(root, 'config', 'overrides.json');
    fs.writeFileSync(file, '{', 'utf8');
    expect(() => setPresetValue('qwen3.8-27b-fast', 'ctx-size', 8192)).toThrow(/not valid JSON/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{');
    expect(readJournal()).toHaveLength(0);
  });
});

describe('overrides compared with the ini', () => {
  let root = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    restore = pushEnv({ SURFACE_ULTRA_REPO: root });
  });

  afterEach(() => {
    restore();
    removeTemp(root);
    root = '';
  });

  it('treats matching numbers and booleans as unchanged', () => {
    const settings = loadSettings();
    const ini = path.join(settings.configDir, 'local-models.ini');
    expect(overridesDifferFromIni()).toBe(false);
    fs.writeFileSync(settings.overridesPath, '{}\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(false);

    fs.writeFileSync(settings.overridesPath, JSON.stringify({
      'qwen3.8-27b-fast': { 'ctx-size': 8192, jinja: true },
    }) + '\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(true);

    fs.writeFileSync(ini, '[qwen3.8-27b-fast]\nctx-size = 8192.0\njinja = TRUE\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(false);

    fs.writeFileSync(ini, '[qwen3.8-27b-fast]\nctx-size = 8192.5\njinja = true\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(true);

    fs.writeFileSync(settings.overridesPath, '{', 'utf8');
    expect(overridesDifferFromIni()).toBe(true);
  });

  it('leaves reasoning-effort out of the written preset when thinking is off', () => {
    const settings = loadSettings();
    // The real Qwen4 fast preset: thinking on with a low effort.
    const recipe = getRecipe('qwen4-35b-a3b-fast', settings);
    expect(recipe.preset['reasoning']).toBe('on');
    expect(recipe.preset['reasoning-effort']).toBe('low');
    const preset = recipe.preset as Record<string, unknown>;
    const off = new Map(effectivePresetEntries(preset, { reasoning: 'off' }));
    expect(off.get('reasoning')).toBe('off');
    expect(off.has('reasoning-effort')).toBe(false);
    const overrideOnly = new Map(effectivePresetEntries({ reasoning: 'off' }, { 'reasoning-effort': 'low' }));
    expect(overrideOnly.has('reasoning-effort')).toBe(false);
    const on = new Map(effectivePresetEntries(preset, { temp: 0.5 }));
    expect(on.get('reasoning-effort')).toBe('low');
  });

  it('matches a presets file the writer produced for thinking off', () => {
    const settings = loadSettings();
    fs.writeFileSync(settings.overridesPath, JSON.stringify({
      'qwen4-35b-a3b-fast': { reasoning: 'off', 'reasoning-effort': 'low' },
    }) + '\n', 'utf8');
    const ini = path.join(settings.configDir, 'local-models.ini');
    fs.writeFileSync(ini, '[qwen4-35b-a3b-fast]\nreasoning = off\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(false);
    // A stale effort next to thinking off still needs a rewrite.
    fs.writeFileSync(ini, '[qwen4-35b-a3b-fast]\nreasoning = off\nreasoning-effort = low\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(true);
  });

  it('turns thinking off through a zero token limit for budget recipes', () => {
    const preset = { reasoning: 'on', 'reasoning-effort': 'low' } as Record<string, unknown>;
    const off = new Map(effectivePresetEntries(preset, { reasoning: 'off' }, { off: 'budget' }));
    expect(off.get('reasoning')).toBe('on');
    expect(off.get('reasoning-budget')).toBe(0);
    expect(off.has('reasoning-effort')).toBe(false);
    const settings = loadSettings();
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify({
      defaults: {},
      recipes: [{
        id: 'budget-off-model',
        files: [{ role: 'model', saveAs: 'b.bin' }],
        preset: { reasoning: 'on', 'reasoning-effort': 'low' },
        thinking: { toggle: true, efforts: ['low'], off: 'budget' },
        copilot: { name: 'B', vision: false, maxPromptTokens: 1 },
      }],
    }), 'utf8');
    fs.writeFileSync(settings.overridesPath, JSON.stringify({ 'budget-off-model': { reasoning: 'off' } }) + '\n', 'utf8');
    const ini = path.join(settings.configDir, 'local-models.ini');
    fs.writeFileSync(ini, '[budget-off-model]\nreasoning = on\nreasoning-budget = 0\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(false);
    fs.writeFileSync(ini, '[budget-off-model]\nreasoning = off\nreasoning-effort = low\n', 'utf8');
    expect(overridesDifferFromIni()).toBe(true);
  });

  it('never writes a zero thinking limit for recipes that ignore it', () => {
    const preset = { reasoning: 'on', 'reasoning-effort': 'low' } as Record<string, unknown>;
    // An override of 0 becomes no limit.
    const dropped = new Map(effectivePresetEntries(preset, { 'reasoning-budget': 0 }, { off: 'switch', zeroLimit: false }));
    expect(dropped.has('reasoning-budget')).toBe(false);
    expect(dropped.get('reasoning')).toBe('on');
    // A catalog 0 goes the same way, while other budgets pass through.
    const catalogZero = new Map(effectivePresetEntries({ ...preset, 'reasoning-budget': 0 }, {}, { zeroLimit: false }));
    expect(catalogZero.has('reasoning-budget')).toBe(false);
    const small = new Map(effectivePresetEntries(preset, { 'reasoning-budget': 31 }, { zeroLimit: false }));
    expect(small.get('reasoning-budget')).toBe(31);
    const kept = new Map(effectivePresetEntries(preset, { 'reasoning-budget': 0 }, { off: 'switch' }));
    expect(kept.get('reasoning-budget')).toBe(0);
  });
});

describe('recipes, logs, and load', () => {
  let root = '';
  let restore = () => {};
  const servers: http.Server[] = [];

  beforeEach(() => {
    root = makeTempRepo();
    fs.mkdirSync(path.join(root, 'models'), { recursive: true });
    fs.mkdirSync(path.join(root, 'services', 'logs'), { recursive: true });
    restore = pushEnv({
      SURFACE_ULTRA_REPO: root,
      SURFACE_ULTRA_MODELSDIR: path.join(root, 'models'),
      SURFACE_ULTRA_SERVICESDIR: path.join(root, 'services'),
      SURFACE_ULTRA_ROUTERPORT: undefined,
    });
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => closeServer(server)));
    restore();
    removeTemp(root);
    root = '';
  });

  it('lists recipes and whether their files are on disk', () => {
    const catalog = {
      defaults: {},
      recipes: [
        {
          id: 'present-recipe',
          title: 'Present',
          family: 'fixture',
          summary: 'fixture',
          memoryGB: 1,
          files: [{ role: 'model', repo: 'fixture/present', path: 'present.bin', saveAs: 'present.bin', size: 1, sha256: 'abc' }],
          preset: { 'ctx-size': 8192 },
          copilot: { name: 'Present', vision: false, maxPromptTokens: 8192 },
        },
        {
          id: 'missing-recipe',
          title: 'Missing',
          family: 'fixture',
          summary: 'fixture',
          memoryGB: 1,
          files: [{ role: 'model', repo: 'fixture/missing', path: 'missing.bin', saveAs: 'missing.bin', size: 1, sha256: 'def' }],
          preset: { 'ctx-size': 8192 },
          copilot: { name: 'Missing', vision: false, maxPromptTokens: 8192 },
        },
      ],
    };
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify(catalog), 'utf8');
    expect(listRecipes().map((recipe) => [recipe.id, recipe.filesPresent])).toEqual([
      ['present-recipe', false],
      ['missing-recipe', false],
    ]);
    fs.writeFileSync(path.join(root, 'models', 'present.bin'), 'x', 'utf8');
    const listed = listRecipes();
    expect(listed.find((recipe) => recipe.id === 'present-recipe')?.filesPresent).toBe(true);
    expect(listed.find((recipe) => recipe.id === 'missing-recipe')?.filesPresent).toBe(false);
    fs.writeFileSync(path.join(root, 'models', 'present.bin'), 'xy', 'utf8');
    expect(listRecipes().find((recipe) => recipe.id === 'present-recipe')?.filesPresent).toBe(false);
  });

  it('ignores a live catalog that lost its shape', () => {
    const bundled = path.join(root, 'recipes', 'catalog.json');
    const live = path.join(root, 'config', 'live-catalog.json');
    fs.writeFileSync(live, JSON.stringify({ recipes: [{ id: 'broken', files: [] }] }), 'utf8');
    expect(loadSettings().catalogPath).toBe(bundled);
    fs.writeFileSync(live, 'not json', 'utf8');
    expect(loadSettings().catalogPath).toBe(bundled);
    fs.copyFileSync(bundled, live);
    expect(loadSettings().catalogPath).toBe(live);
    expect(() => getRecipe('no-such-recipe' as never, loadSettings())).toThrow(/in config\/live-catalog\.json/);
  });

  it('does not journal a download, and an unknown recipe never starts the script', async () => {
    await expect(downloadRecipe('no-such-recipe')).rejects.toThrow(/No recipe named 'no-such-recipe'/);
    expect(readJournal()).toHaveLength(0);
    const result = await downloadRecipe('inkling-2-mini-fast');
    expect(result.ok).toBe(false);
    expect(readJournal()).toHaveLength(0);
  }, 30_000);

  it('returns at most 200 log lines and a clear miss', () => {
    const lines = Array.from({ length: 250 }, (_, index) => `L${index}`);
    fs.writeFileSync(path.join(root, 'logs', 'local-models.log'), `${lines.join('\n')}\n`, 'utf8');
    const tail = readLog('router').text.split('\n');
    expect(tail).toHaveLength(200);
    expect(tail[0]).toBe('L50');
    expect(tail[199]).toBe('L249');
    expect(readLog('services')).toEqual({ text: 'Log file not found (services).' });
    expect(() => readLog('builder', 0)).toThrow(/1 to 200/);
    expect(() => readLog('router', 201)).toThrow(/1 to 200/);
  });

  it('loads a model from router status, and reports failure, timeout, and a dead router', async () => {
    const host = routerHost();
    const loaded = await listen(host, (_req, res) => {
      res.setHeader('content-type', 'application/json');
      const status = _req.url === '/models' ? { value: 'loaded' } : {};
      res.end(JSON.stringify(_req.url === '/models' ? { data: [{ id: 'qwen3.8-27b-fast', status }] } : {}));
    });
    servers.push(loaded.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(loaded.port);
    const ok = await loadModel('qwen3.8-27b-fast', { timeoutSec: 2, pollMs: 20 });
    expect(ok.ok).toBe(true);
    expect(ok.state).toBe('loaded');

    const failed = await listen(host, (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(_req.url === '/models'
        ? { data: [{ id: 'qwen3.8-27b-fast', status: 'failed' }] }
        : {}));
    });
    servers.push(failed.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(failed.port);
    const bad = await loadModel('qwen3.8-27b-fast', { timeoutSec: 2, pollMs: 20 });
    expect(bad.ok).toBe(false);
    expect(bad.state).toBe('failed');

    const waiting = await listen(host, (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(_req.url === '/models'
        ? { data: [{ id: 'qwen3.8-27b-fast', status: { value: 'loading' } }] }
        : {}));
    });
    servers.push(waiting.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(waiting.port);
    const timed = await loadModel('qwen3.8-27b-fast', { timeoutSec: 0, pollMs: 20 });
    expect(timed.ok).toBe(false);
    expect(timed.state).toBe('timeout');

    process.env.SURFACE_ULTRA_ROUTERPORT = String(await freePort(host));
    const offline = await loadModel('qwen3.8-27b-fast', { timeoutSec: 2, pollMs: 20 });
    expect(offline.ok).toBe(false);
    expect(offline.state).toBeNull();
    expect(offline.detail).toMatch(/Could not reach the router/);
  });

  it('keeps waiting while a model is loading or still reports unloaded', async () => {
    const host = routerHost();
    let reads = 0;
    const warming = await listen(host, (_req, res) => {
      res.setHeader('content-type', 'application/json');
      if (_req.url !== '/models') {
        res.end('{}');
        return;
      }
      reads += 1;
      const value = reads < 2 ? 'loading' : 'loaded';
      res.end(JSON.stringify({ data: [{ id: 'qwen3.8-27b-fast', status: { value } }] }));
    });
    servers.push(warming.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(warming.port);
    const warmed = await loadModel('qwen3.8-27b-fast', { timeoutSec: 5, pollMs: 20 });
    expect(warmed.ok).toBe(true);
    expect(warmed.state).toBe('loaded');
    expect(reads).toBeGreaterThanOrEqual(2);

    let staleReads = 0;
    const stale = await listen(host, (_req, res) => {
      res.setHeader('content-type', 'application/json');
      if (_req.url !== '/models') {
        res.end('{}');
        return;
      }
      staleReads += 1;
      const value = staleReads < 2 ? 'unloaded' : 'loaded';
      res.end(JSON.stringify({ data: [{ id: 'qwen3.8-27b-fast', status: { value } }] }));
    });
    servers.push(stale.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(stale.port);
    const settled = await loadModel('qwen3.8-27b-fast', { timeoutSec: 5, pollMs: 20 });
    expect(settled.ok).toBe(true);
    expect(settled.state).toBe('loaded');
    expect(staleReads).toBeGreaterThanOrEqual(2);
  });

  it('calls the gate harness for a known recipe', async () => {    // The temp repo used by these tests has no standards/ folder, so reaching the real harness shows up as its
    // "Standard not found" error: proof the tool delegates to runGates() instead of judging anything itself.
    await expect(runGatesTool('inkling-2-mini-fast')).rejects.toThrow(/Standard not found/);
  });
});

describe('router restart plan', () => {
  it('restarts only a router this repo started when overrides changed', () => {
    expect(routerRestartPlan({ running: false, overridesChanged: true, owned: true })).toEqual({ restart: false });
    expect(routerRestartPlan({ running: true, overridesChanged: false, owned: true })).toEqual({ restart: false });
    expect(routerRestartPlan({ running: true, overridesChanged: true, owned: false })).toEqual({ restart: false });
    expect(routerRestartPlan({ running: true, overridesChanged: true, owned: true })).toEqual({ restart: true });
    expect(stopWillChangePid('owned')).toBe(true);
    expect(stopWillChangePid('dead')).toBe(true);
    expect(stopWillChangePid('missing')).toBe(false);
    expect(stopWillChangePid('other')).toBe(false);
  });
});

describe('copilot backup paths', () => {
  let root = '';

  beforeEach(() => {
    root = makeTempRepo();
  });

  afterEach(() => {
    removeTemp(root);
    root = '';
  });

  it('reads the backup name the provider script prints', () => {
    const db = path.join(root, 'data.db');
    const backup = path.join(root, 'data.db.backup-20261129-120000');
    expect(backupFileFromOutput(db, 'backup data.db.backup-20261129-120000')).toBe(backup);
    expect(backupFileFromOutput(db, 'registered, no backup line')).toBeNull();

    const older = path.join(root, 'data.db.backup-20261128-010000');
    fs.writeFileSync(older, 'old', 'utf8');
    fs.writeFileSync(backup, 'new', 'utf8');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(older, past, past);
    expect(newestBackupSince(root, Date.now() - 10_000)).toBe(backup);
  });
});

describe('powershell scripts', () => {
  let root = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    fs.mkdirSync(path.join(root, 'models'), { recursive: true });
    restore = pushEnv({ SURFACE_ULTRA_REPO: root });
  });

  afterEach(() => {
    restore();
    removeTemp(root);
    root = '';
  });

  it('parses the preset scripts', async () => {
    const repo = worktreeRoot();
    const start = fs.readFileSync(path.join(repo, 'scripts', 'Start-Local-Models.ps1'), 'utf8');
    expect(start).toContain('Write-LocalModelsIni');
    for (const name of ['common.ps1', 'Start-Local-Models.ps1']) {
      const file = path.join(repo, 'scripts', name);
      const errors = path.join(root, `${name}.parse-errors.txt`);
      const command = [
        '$tokens = $null',
        '$parseErrors = $null',
        `[void][System.Management.Automation.Language.Parser]::ParseFile(${psQuote(file)}, [ref]$tokens, [ref]$parseErrors)`,
        `if ($parseErrors -and $parseErrors.Count -gt 0) {`,
        `  $parseErrors | ForEach-Object { $_.ToString() } | Set-Content -LiteralPath ${psQuote(errors)} -Encoding utf8`,
        '  exit 1',
        '}',
        "Write-Output 'ok'",
      ].join('; ');
      const result = await runPowershellFile(
        await writeCommand(root, command),
        [],
        30_000,
      );
      const detail = fs.existsSync(errors) ? fs.readFileSync(errors, 'utf8') : result.stderr;
      expect(result.code, detail).toBe(0);
      expect(result.stdout).toMatch(/ok/);
    }
  }, 40_000);

  it('merges overrides over the catalog preset when writing local-models.ini', async () => {
    const catalog = {
      defaults: { 'flash-attn': 'on', jinja: true, parallel: 1 },
      recipes: [
        {
          id: 'present',
          files: [{ role: 'model', saveAs: 'present.bin' }],
          preset: { 'ctx-size': 131072, temp: 1 },
        },
        {
          id: 'missing',
          files: [{ role: 'model', saveAs: 'missing.bin' }],
          preset: { 'ctx-size': 8192 },
        },
      ],
    };
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify(catalog), 'utf8');
    fs.writeFileSync(path.join(root, 'models', 'present.bin'), '', 'utf8');
    fs.writeFileSync(path.join(root, 'config', 'overrides.json'), JSON.stringify({
      present: { 'ctx-size': 8192, 'flash-attn': 'off', temp: 0.5 },
    }), 'utf8');

    const first = await runIni(root);
    expect(first.stdout).toMatch(/present/);
    expect(first.stdout).not.toMatch(/missing/);
    const iniPath = path.join(root, 'config', 'local-models.ini');
    const ini = fs.readFileSync(iniPath, 'ascii');
    const star = ini.slice(ini.indexOf('[*]'), ini.indexOf('[present]'));
    const present = ini.slice(ini.indexOf('[present]'));
    expect(star).toMatch(/flash-attn = on/);
    expect(star).toMatch(/parallel = 1(\.0)?/);
    expect(star).toMatch(/jinja = true/);
    expect(present).toMatch(/ctx-size = 8192(\.0)?/);
    expect(present).toMatch(/flash-attn = off/);
    expect(present).toMatch(/temp = 0\.5/);
    expect(present).toContain('present.bin');
    expect(ini).not.toMatch(/\[missing\]/);

    fs.rmSync(path.join(root, 'config', 'overrides.json'));
    const second = await runIni(root);
    expect(second.code).toBe(0);
    const again = fs.readFileSync(iniPath, 'ascii');
    const presentAgain = again.slice(again.indexOf('[present]'));
    expect(presentAgain).toMatch(/ctx-size = 131072(\.0)?/);
    expect(presentAgain).toMatch(/temp = 1(\.0)?/);
    expect(presentAgain).not.toMatch(/flash-attn/);
  }, 40_000);

  it('writes thinking off without the effort to local-models.ini', async () => {
    // The real Qwen4 fast preset: thinking on with a low effort.
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify({
      defaults: {},
      recipes: [{
        id: 'qwen4-35b-a3b-fast',
        files: [{ role: 'model', saveAs: 'qwen4.bin' }],
        preset: { 'ctx-size': 262144, reasoning: 'on', 'reasoning-effort': 'low', temp: 1 },
      }],
    }), 'utf8');
    fs.writeFileSync(path.join(root, 'models', 'qwen4.bin'), '', 'utf8');
    fs.writeFileSync(path.join(root, 'config', 'overrides.json'), JSON.stringify({
      'qwen4-35b-a3b-fast': { reasoning: 'off' },
    }), 'utf8');

    const first = await runIni(root);
    expect(first.code).toBe(0);
    const iniPath = path.join(root, 'config', 'local-models.ini');
    const ini = fs.readFileSync(iniPath, 'ascii');
    expect(ini).toMatch(/reasoning = off/);
    expect(ini).not.toMatch(/reasoning-effort/);
  }, 40_000);

  it('writes thinking off through a zero token limit for budget recipes', async () => {
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify({
      defaults: {},
      recipes: [{
        id: 'qwen4-35b-a3b-fast',
        files: [{ role: 'model', saveAs: 'qwen4.bin' }],
        preset: { 'ctx-size': 262144, reasoning: 'on', 'reasoning-effort': 'low' },
        thinking: { toggle: true, efforts: ['low', 'high', 'xhigh'], off: 'budget' },
      }],
    }), 'utf8');
    fs.writeFileSync(path.join(root, 'models', 'qwen4.bin'), '', 'utf8');
    fs.writeFileSync(path.join(root, 'config', 'overrides.json'), JSON.stringify({
      'qwen4-35b-a3b-fast': { reasoning: 'off' },
    }), 'utf8');

    const first = await runIni(root);
    expect(first.code).toBe(0);
    const iniPath = path.join(root, 'config', 'local-models.ini');
    const ini = fs.readFileSync(iniPath, 'ascii');
    expect(ini).toMatch(/reasoning = on/);
    expect(ini).toMatch(/reasoning-budget = 0/);
    expect(ini).not.toMatch(/reasoning-effort/);
  }, 40_000);

  it('writes no zero thinking limit for recipes that ignore it', async () => {
    // The real Inkling fast preset with an override of 0: the writer drops it and says so.
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify({
      defaults: {},
      recipes: [{
        id: 'inkling-2-mini-fast',
        files: [{ role: 'model', saveAs: 'inkling.bin' }],
        preset: { 'ctx-size': 131072, reasoning: 'on', temp: 1 },
        thinking: { toggle: false, zeroLimit: false },
      }],
    }), 'utf8');
    fs.writeFileSync(path.join(root, 'models', 'inkling.bin'), '', 'utf8');
    fs.writeFileSync(path.join(root, 'config', 'overrides.json'), JSON.stringify({
      'inkling-2-mini-fast': { 'reasoning-budget': 0 },
    }), 'utf8');

    const first = await runIni(root);
    expect(first.code).toBe(0);
    const iniPath = path.join(root, 'config', 'local-models.ini');
    const ini = fs.readFileSync(iniPath, 'ascii');
    expect(ini).toMatch(/reasoning = on/);
    expect(ini).not.toMatch(/reasoning-budget/);
    // Write-Warning wraps at the console width, so compare with whitespace collapsed.
    expect(`${first.stdout}\n${first.stderr}`.replace(/\s+/g, ' ')).toMatch(/no limit was written/);
  }, 40_000);

  it('decodes powershell output and stops a script that exceeds its timeout', async () => {
    const hello = path.join(root, 'hello.ps1');
    fs.writeFileSync(hello, "Write-Output 'hello-from-script'\n", 'utf8');
    const said = await runPowershellFile(hello, [], 20_000);
    expect(said.code).toBe(0);
    expect(said.stdout).toContain('hello-from-script');

    const slow = path.join(root, 'slow.ps1');
    fs.writeFileSync(slow, "Start-Sleep -Seconds 30\nWrite-Output 'late'\n", 'utf8');
    const started = Date.now();
    const hung = await runPowershellFile(slow, [], 1500);
    expect(hung.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);

    const refused = await runRepoScript('Format-Disk.ps1', []);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/Unknown script/);
  }, 30_000);

  it('quotes every PowerShell argument, including spaces, quotes, and a trailing backslash', async () => {
    const dir = path.join(root, 'dir with spaces');
    fs.mkdirSync(dir);
    const script = path.join(dir, 'echo arg.ps1');
    const out = path.join(dir, 'out.txt');
    const arg = 'say "hi" C:\\dir with spaces\\';
    fs.writeFileSync(script, [
      'param([Parameter(Mandatory)][string]$Arg)',
      `Set-Content -LiteralPath ${psQuote(out)} -Value $Arg -Encoding utf8`,
    ].join('\n'), 'utf8');
    const result = await runPowershellFile(script, ['-Arg', arg], 20_000);
    expect(result.code, result.stderr).toBe(0);
    expect(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '').trim()).toBe(arg);
  }, 30_000);
});

describe('check_pc', () => {
  it('parses an nvidia-smi csv row', () => {
    const parsed = parseNvidiaSmiCsv('"Sample GPU, laptop", 560.94, 8192 MiB\n');
    expect(parsed.gpu).toBe('Sample GPU, laptop');
    expect(parsed.driver).toBe('560.94');
    expect(parsed.gpuMemoryMiB).toBe(8192);
    expect(parseNvidiaSmiCsv('').gpu).toBeNull();
  });

  it('returns a PcInfo shape from this machine', async () => {
    const root = makeTempRepo();
    const models = path.join(root, 'models');
    fs.mkdirSync(models, { recursive: true });
    const restore = pushEnv({
      SURFACE_ULTRA_REPO: root,
      SURFACE_ULTRA_MODELSDIR: models,
    });
    try {
      const info = await checkPc();
      expect(typeof info.arm64).toBe('boolean');
      expect(info.gpu === null || typeof info.gpu === 'string').toBe(true);
      expect(info.driver === null || typeof info.driver === 'string').toBe(true);
      expect(info.gpuMemoryMiB === null || typeof info.gpuMemoryMiB === 'number').toBe(true);
      expect(info.memoryGB === null || typeof info.memoryGB === 'number').toBe(true);
      expect(typeof info.freeDiskGB).toBe('number');
      // The temp repo has no engine, so check_pc says so in words the agent can act on.
      expect(info.enginePath).toBe(path.join(root, 'bin', 'llama.cpp', 'llama-server.exe'));
      expect(info.engineFound).toBe(false);
      expect(info.engineVersion).toBeNull();
      expect(info.engineProblem).toMatch(/not in the engine folder.*Engine > Download/);
      expect(info.modelBudgetGB === null || typeof info.modelBudgetGB === 'number').toBe(true);
    } finally {
      restore();
      removeTemp(root);
    }
  }, 40_000);

  it('gives a model the same GPU memory budget as the app and the scripts', () => {
    // The same PCs as app/tests/fit.test.ts gpuBudget: budget = dedicated + shared - 3 GB.
    expect(modelBudgetGB(40960, 24.4e9)).toBe(52.1); // 64 GB test PC: 42.9 + 12.2 - 3
    expect(modelBudgetGB(14336, 17.2e9)).toBe(20.6); // 32 GB laptop: 15.0 + 8.6 - 3
    expect(modelBudgetGB(63488, 70e9)).toBe(117.6); // 128 GB PC: 66.6 + 54 - 3
    expect(modelBudgetGB(null, 24.4e9)).toBeNull();
    expect(modelBudgetGB(40960, null)).toBeNull();
  });

  it('reads the engine version, or says why the engine did not start', () => {
    const ran = (code: number | null, stderr: string, timedOut = false) => ({ code, stdout: '', stderr, timedOut });
    expect(describeEngine(true, ran(0, 'version: 1.1.0-dev (build 12974, commit 72a780e)\nbuilt with MSVC 19.44 for Windows ARM64\n')))
      .toEqual({ version: '1.1.0-dev (build 12974, commit 72a780e)', problem: null });
    expect(describeEngine(true, ran(3221225781, ''))).toEqual({ version: null, problem: 'llama-server.exe did not start (exit code 0xC0000135): a DLL it needs is missing.' });
    expect(describeEngine(true, ran(-1073741515, '')).problem).toMatch(/0xC0000135\): a DLL it needs is missing/);
    expect(describeEngine(true, ran(1, 'error: something else')).problem).toBe('llama-server.exe did not start (exit code 0x1).');
    expect(describeEngine(true, ran(null, '', true)).problem).toMatch(/did not finish within 15 seconds/);
    expect(describeEngine(false, null).problem).toMatch(/Engine > Download/);
  });
});

async function writeCommand(root: string, command: string): Promise<string> {
  const file = path.join(root, 'parse-once.ps1');
  fs.writeFileSync(file, `${command}\n`, 'utf8');
  return file;
}

async function runIni(root: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const runner = path.join(root, 'write-ini.ps1');
  const common = path.join(worktreeRoot(), 'scripts', 'common.ps1');
  const body = [
    'param([Parameter(Mandatory)][string]$Common, [Parameter(Mandatory)][string]$Root)',
    "$ErrorActionPreference = 'Stop'",
    '. $Common',
    '$settings = [pscustomobject]@{',
    "  ConfigDir = (Join-Path $Root 'config')",
    "  LogDir = (Join-Path $Root 'logs')",
    "  PresetPath = (Join-Path $Root 'config\\local-models.ini')",
    "  ModelsDir = (Join-Path $Root 'models')",
    "  CatalogPath = (Join-Path $Root 'recipes\\catalog.json')",
    '}',
    '$catalog = Get-Content -LiteralPath $settings.CatalogPath -Raw | ConvertFrom-Json',
    '$ids = @(Write-LocalModelsIni $settings $catalog)',
    'Write-Output ($ids -join \',\')',
  ].join('\n');
  fs.writeFileSync(runner, `${body}\n`, 'utf8');
  return runPowershellFile(runner, ['-Common', common, '-Root', root], 30_000);
}

describe('powershell decoder', () => {
  it('reads utf-16le output', () => {
    expect(decodePowershell(Buffer.from('hello', 'utf16le'))).toBe('hello');
    const bom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi', 'utf16le')]);
    expect(decodePowershell(bom)).toBe('hi');
  });
});
