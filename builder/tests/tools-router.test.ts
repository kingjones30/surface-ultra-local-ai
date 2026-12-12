import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/tools/run-script.js', async () => {
  const actual = await vi.importActual<typeof import('../src/tools/run-script.js')>('../src/tools/run-script.js');
  return {
    ...actual,
    runRepoScript: vi.fn(async () => ({ code: 0, stdout: '', stderr: '', timedOut: false })),
    queryWinProcess: vi.fn(async () => ({
      name: 'llama-server.exe',
      commandLine: 'llama-server.exe --models-preset config\\local-models.ini',
    })),
  };
});

import { readJournal } from '../src/journal.js';
import { loadSettings } from '../src/settings.js';
import { queryWinProcess, runRepoScript } from '../src/tools/run-script.js';
import { setPresetValue } from '../src/tools/preset.js';
import { commandLineArgs, commandOwnsPreset, loadModel, startRouter, stopRouter } from '../src/tools/router.js';
import { makeTempRepo, pushEnv, removeTemp } from './helpers.js';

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

describe('start_router and stop_router', () => {
  let root = '';
  let restore = () => {};
  const servers: http.Server[] = [];
  let calls: string[] = [];

  beforeEach(() => {
    root = makeTempRepo();
    calls = [];
    vi.mocked(runRepoScript).mockClear();
    vi.mocked(queryWinProcess).mockClear();
    restore = pushEnv({
      SURFACE_ULTRA_REPO: root,
      SURFACE_ULTRA_ROUTERPORT: undefined,
    });
    vi.mocked(runRepoScript).mockImplementation(async (name: string) => {
      calls.push(name);
      return { code: 0, stdout: `${name} finished`, stderr: '', timedOut: false };
    });
    vi.mocked(queryWinProcess).mockResolvedValue({
      name: 'llama-server.exe',
      commandLine: `llama-server.exe --models-preset ${path.join(root, 'config', 'local-models.ini')}`,
    });
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => closeServer(server)));
    restore();
    removeTemp(root);
    root = '';
  });

  function host(): string {
    return new URL(loadSettings().routerBase).hostname;
  }

  function writeChangedOverrides(): void {
    const settings = loadSettings();
    fs.writeFileSync(path.join(settings.configDir, 'local-models.ini'), [
      'version = 1',
      '',
      '[qwen3.8-27b-fast]',
      'ctx-size = 131072.0',
      '',
    ].join('\n'), 'utf8');
    fs.writeFileSync(settings.overridesPath, JSON.stringify({
      'qwen3.8-27b-fast': { 'ctx-size': 8192 },
    }) + '\n', 'utf8');
    fs.writeFileSync(path.join(settings.configDir, 'router.pid'), '4242\n', 'utf8');
  }

  it('starts without stopping when nothing is listening', async () => {
    process.env.SURFACE_ULTRA_ROUTERPORT = String(await freePort(host()));
    const result = await startRouter();
    expect(result.ok).toBe(true);
    expect(calls).toEqual(['Start-Local-Models.ps1']);
    expect(vi.mocked(queryWinProcess)).not.toHaveBeenCalled();
    const entry = readJournal()[0];
    expect(entry.tool).toBe('start_router');
    expect(entry.undo.map((item) => path.basename(item.file)).sort()).toEqual(['local-models.ini', 'router.pid']);
    expect(entry.result).toBe('ok');
  });

  it('stops and starts only an owned router after overrides change, and journals the old ini first', async () => {
    writeChangedOverrides();
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);

    let previousAtCall = '';
    vi.mocked(runRepoScript).mockImplementation(async (name: string) => {
      calls.push(name);
      const entry = readJournal()[0];
      previousAtCall = entry?.undo.find((item) => item.file.endsWith('local-models.ini'))?.previous ?? '';
      return { code: 0, stdout: `${name} finished`, stderr: '', timedOut: false };
    });

    const result = await startRouter();
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/Restarted the router this repo started/);
    expect(calls).toEqual(['Stop-Local-Models.ps1', 'Start-Local-Models.ps1']);
    expect(vi.mocked(queryWinProcess)).toHaveBeenCalledWith(4242);
    expect(previousAtCall).toContain('131072.0');
    expect(readJournal()[0].result).toBe('ok');
  });

  it('restarts an owned router after set_preset_value changes the ini', async () => {
    const settings = loadSettings();
    fs.writeFileSync(path.join(settings.configDir, 'local-models.ini'), [
      'version = 1',
      '',
      '[qwen3.8-27b-fast]',
      'ctx-size = 131072.0',
      '',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(settings.configDir, 'router.pid'), '4242\n', 'utf8');
    setPresetValue('qwen3.8-27b-fast', 'ctx-size', 8192);
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);
    const result = await startRouter();
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/Restarted the router this repo started/);
    expect(calls).toEqual(['Stop-Local-Models.ps1', 'Start-Local-Models.ps1']);
  });

  it('does not restart when the ini already has the same number', async () => {
    const settings = loadSettings();
    fs.writeFileSync(path.join(settings.configDir, 'local-models.ini'), [
      'version = 1',
      '',
      '[qwen3.8-27b-fast]',
      'ctx-size = 8192.0',
      '',
    ].join('\n'), 'utf8');
    fs.writeFileSync(settings.overridesPath, JSON.stringify({
      'qwen3.8-27b-fast': { 'ctx-size': 8192 },
    }) + '\n', 'utf8');
    fs.writeFileSync(path.join(settings.configDir, 'router.pid'), '4242\n', 'utf8');
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);
    const result = await startRouter();
    expect(result.ok).toBe(true);
    expect(result.detail).not.toMatch(/Restarted/);
    expect(result.detail).not.toMatch(/not started by this repo/);
    expect(calls).toEqual(['Start-Local-Models.ps1']);
  });

  it('restarts an owned router when asked, even with no override change', async () => {
    const settings = loadSettings();
    fs.writeFileSync(path.join(settings.configDir, 'router.pid'), '4242\n', 'utf8');
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);
    const result = await startRouter({ restart: true });
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/^Restarted the router this repo started\./);
    expect(calls).toEqual(['Stop-Local-Models.ps1', 'Start-Local-Models.ps1']);
    const entry = readJournal().at(-1)!;
    expect(entry.args).toEqual({ restart: true });
    expect(entry.undo.map((item) => path.basename(item.file)).sort()).toEqual(['local-models.ini', 'router.pid']);
  });

  it('never restarts a router it did not start, even when asked', async () => {
    const settings = loadSettings();
    fs.writeFileSync(path.join(settings.configDir, 'router.pid'), '4242\n', 'utf8');
    vi.mocked(queryWinProcess).mockResolvedValue({ name: 'llama-server.exe', commandLine: 'llama-server.exe --models-preset D:\\other\\local-models.ini' });
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);
    const result = await startRouter({ restart: true });
    expect(result.detail).toMatch(/not started by this repo, so it was not restarted/);
    expect(calls).toEqual(['Start-Local-Models.ps1']);
  });

  it('fails fast when the router has no such model instead of waiting out the timeout', async () => {
    const routing = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      if (_req.url === '/models/load') {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'unknown model' }));
        return;
      }
      res.end(JSON.stringify({ data: [] }));
    });
    servers.push(routing.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(routing.port);
    const started = Date.now();
    const result = await loadModel('qwen3.8-27b-fast', { timeoutSec: 30, pollMs: 20 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/has no model named 'qwen3.8-27b-fast'/);
  }, 60_000);

  it('does not stop a llama-server that uses another preset file', async () => {
    writeChangedOverrides();
    vi.mocked(queryWinProcess).mockResolvedValue({
      name: 'llama-server.exe',
      commandLine: 'llama-server.exe --models-preset D:\\other\\local-models.ini',
    });
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);
    const result = await startRouter();
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/not started by this repo/);
    expect(calls).toEqual(['Start-Local-Models.ps1']);
    const files = readJournal().filter((entry) => entry.tool === 'start_router').at(-1)?.undo.map((item) => path.basename(item.file)) ?? [];
    expect(files).not.toContain('router.pid');
  });

  it('leaves a router alone when this repo did not start it', async () => {
    writeChangedOverrides();
    vi.mocked(queryWinProcess).mockResolvedValue({ name: 'notepad.exe', commandLine: 'notepad.exe' });
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);

    const result = await startRouter();
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/not started by this repo/);
    expect(calls).toEqual(['Start-Local-Models.ps1']);
    const files = readJournal()[0].undo.map((item) => path.basename(item.file));
    expect(files).toContain('local-models.ini');
    expect(files).not.toContain('router.pid');
  });

  it('does not start again when the owned stop fails', async () => {
    writeChangedOverrides();
    const health = await listen(host(), (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
    });
    servers.push(health.server);
    process.env.SURFACE_ULTRA_ROUTERPORT = String(health.port);
    vi.mocked(runRepoScript).mockImplementation(async (name: string) => {
      calls.push(name);
      return { code: 1, stdout: '', stderr: 'refused', timedOut: false };
    });
    const result = await startRouter();
    expect(result.ok).toBe(false);
    expect(calls).toEqual(['Stop-Local-Models.ps1']);
    expect(readJournal()[0].result).toBe('error');
  });

  it('journals stop_router only when the saved pid will be removed', async () => {
    process.env.SURFACE_ULTRA_ROUTERPORT = String(await freePort(host()));
    const idle = await stopRouter();
    expect(idle.ok).toBe(true);
    expect(calls).toEqual(['Stop-Local-Models.ps1']);
    expect(readJournal()).toHaveLength(0);

    fs.writeFileSync(path.join(root, 'config', 'router.pid'), '4242\n', 'utf8');
    vi.mocked(queryWinProcess).mockResolvedValue({ name: 'notepad.exe', commandLine: 'notepad.exe' });
    calls.length = 0;
    await stopRouter();
    expect(readJournal()).toHaveLength(0);

    vi.mocked(queryWinProcess).mockResolvedValue(null);
    calls.length = 0;
    const dead = await stopRouter();
    expect(dead.ok).toBe(true);
    expect(readJournal()).toHaveLength(1);
    expect(readJournal()[0].tool).toBe('stop_router');
    expect(readJournal()[0].undo[0].previous).toContain('4242');
  });
});

describe('router ownership by its preset argument', () => {
  let dir = '';
  let long = '';
  let preset = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-preset-owner-'));
    long = path.join(dir, 'long-directory-name-for-short-names');
    fs.mkdirSync(path.join(long, 'config'), { recursive: true });
    preset = path.join(long, 'config', 'local-models.ini');
    fs.writeFileSync(preset, '; test\n', 'utf8');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The 8.3 spelling of a folder (C:\Users\RUNNER~1 on GitHub's runners), or the same path when the volume has none. */
  function shortSpelling(folder: string): string {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = spawnSync(powershell, [
      '-NoProfile', '-NonInteractive', '-Command',
      '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:SU_FOLDER).ShortPath',
    ], { encoding: 'utf8', env: { ...process.env, SU_FOLDER: folder }, windowsHide: true });
    return result.stdout.trim() || folder;
  }

  it('splits a command line into the arguments the router sees', () => {
    expect(commandLineArgs('"C:\\Program Files\\x\\llama-server.exe" --models-preset "C:\\a b\\local-models.ini" --models-max 1'))
      .toEqual(['C:\\Program Files\\x\\llama-server.exe', '--models-preset', 'C:\\a b\\local-models.ini', '--models-max', '1']);
  });

  it('owns a router only when the --models-preset argument is this file', () => {
    expect(commandOwnsPreset(`llama-server.exe --port 9930 --models-preset ${preset} --models-max 1`, preset)).toBe(true);
    expect(commandOwnsPreset(`llama-server.exe --models-preset D:\\other\\local-models.ini --log-file ${preset}`, preset)).toBe(false);
    expect(commandOwnsPreset(`llama-server.exe --models-preset ${preset}.bak`, preset)).toBe(false);
    expect(commandOwnsPreset('llama-server.exe --models-preset config\\local-models.ini', preset)).toBe(false);
    expect(commandOwnsPreset(`llama-server.exe ${preset}`, preset)).toBe(false);
    expect(commandOwnsPreset('', preset)).toBe(false);
  });

  it('matches the short and the long spelling of the same preset file', (ctx) => {
    const short = shortSpelling(long);
    if (short.toLowerCase() === long.toLowerCase()) ctx.skip();
    const shortPreset = path.join(short, 'config', 'local-models.ini');
    expect(commandOwnsPreset(`llama-server.exe --models-preset ${shortPreset}`, preset)).toBe(true);
    expect(commandOwnsPreset(`llama-server.exe --models-preset ${preset}`, shortPreset)).toBe(true);
  });
});
