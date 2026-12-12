import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { quotePowerShellLiteral } from '../src/mxc/command-line.js';
import { startFilterProxy } from '../src/mxc/filter-proxy.js';
import { unsafeFilePath } from '../src/journal.js';
import { githubTokenFromHost } from '../src/mxc/home.js';
import { startHttpBroker, toolInputSchemas } from '../src/server.js';
import { readLog } from '../src/tools/read-log.js';
import { redactToolOutput } from '../src/tools/redact.js';
import { runPowershellFile, runRepoScript } from '../src/tools/run-script.js';
import { makeTempRepo, pushEnv, removeTemp } from './helpers.js';

const HOSTILE = [
  '../x',
  '..\\x',
  'C:\\Windows',
  'a;b',
  'a&b',
  'a|b',
  '`whoami`',
  '$(whoami)',
  'a\nb',
  'a\u0000b',
  'x'.repeat(400),
  '\u2215windows',
  '\u2024\u2024/windows',
  'gemma/../../x',
];

describe('tool input boundary', () => {
  it('rejects hostile recipe ids, log sources, and oversized gate lists', () => {
    for (const recipe of HOSTILE) {
      expect(toolInputSchemas.download_recipe.safeParse({ recipe }).success, recipe).toBe(false);
      expect(toolInputSchemas.load_model.safeParse({ recipe }).success).toBe(false);
      expect(toolInputSchemas.register_copilot.safeParse({ recipe }).success).toBe(false);
    }
    expect(toolInputSchemas.download_recipe.safeParse({ recipe: 'gemma-4-26b-a4b-fast' }).success).toBe(true);
    expect(toolInputSchemas.read_log.safeParse({ source: '../router' }).success).toBe(false);
    expect(toolInputSchemas.read_log.safeParse({ source: 'router', lines: 10_000 }).success).toBe(false);
    expect(toolInputSchemas.read_log.safeParse({ source: 'builder', lines: 1 }).success).toBe(true);
    expect(toolInputSchemas.set_preset_value.safeParse({ recipe: 'gemma-4-26b-a4b-fast', key: '../fit', value: 1 }).success).toBe(false);
    const gates = Array.from({ length: 40 }, () => 'files');
    expect(toolInputSchemas.run_gates.safeParse({ recipe: 'gemma-4-26b-a4b-fast', gates }).success).toBe(false);
  });

  it('refuses script names outside the allow list', async () => {
    const result = await runRepoScript('..\\Get-Model.ps1', ['-Recipe', 'gemma-4-26b-a4b-fast']);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/Unknown script/);
  });

  it('passes PowerShell -File arguments as literals', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-ps-'));
    try {
      const script = path.join(dir, 'echo.ps1');
      fs.writeFileSync(script, 'Write-Output $args[0]\n', 'utf8');
      const hostile = '$(Write-Output PWNED)&calc|out; `whoami`';
      const result = await runPowershellFile(script, [hostile], 20_000);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(hostile);
      expect(result.stdout).not.toContain('PWNED\n');
      expect(() => quotePowerShellLiteral('a\nb')).toThrow(/not allowed/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('read_log boundary', () => {
  it('does not follow a symlink and caps the bytes it reads', () => {
    const root = makeTempRepo();
    const restore = pushEnv({ SURFACE_ULTRA_REPO: root });
    try {
      const log = path.join(root, 'logs', 'local-models.log');
      const outside = path.join(os.tmpdir(), `su-builder-secret-${process.pid}.txt`);
      fs.writeFileSync(outside, 'SECRET-OUTSIDE\n', 'utf8');
      let linked = false;
      try {
        fs.symlinkSync(outside, log, 'file');
        linked = true;
      } catch {
        linked = false;
      }
      if (linked) {
        expect(readLog('router').text).toBe('Log file not found (router).');
        expect(readLog('router').text).not.toContain('SECRET-OUTSIDE');
        fs.rmSync(log, { force: true });
      }
      const marker = 'END-MARKER';
      fs.writeFileSync(log, `${'A'.repeat(1_100_000)}${marker}\n`);
      const text = readLog('router', 5).text;
      expect(text).toContain(marker);
      expect(text.length).toBeLessThan(1_100_000);
      fs.rmSync(outside, { force: true });
    } finally {
      restore();
      removeTemp(root);
    }
  });

  it('does not read a file that the log name is a second hard link to', () => {
    const root = makeTempRepo();
    const restore = pushEnv({ SURFACE_ULTRA_REPO: root });
    try {
      const log = path.join(root, 'logs', 'local-models.log');
      const outside = path.join(root, 'outside-secret.txt');
      fs.writeFileSync(outside, 'SECRET-HARDLINK\n', 'utf8');
      fs.linkSync(outside, log);
      expect(readLog('router').text).toBe('Log file not found (router).');
      fs.rmSync(log, { force: true });
      fs.writeFileSync(log, 'one name only\n', 'utf8');
      expect(readLog('router').text).toBe('one name only');
    } finally {
      restore();
      removeTemp(root);
    }
  });
});

describe('tool output redaction', () => {
  it('removes the profile path and secret-shaped environment values', () => {
    const key = 'COPILOT_GITHUB_TOKEN';
    const previous = process.env[key];
    process.env[key] = 'unit-test-token-value';
    try {
      const home = os.homedir();
      const text = redactToolOutput(`home ${home} token unit-test-token-value Bearer abcdefghijklmnop`);
      expect(text).not.toContain(home);
      expect(text).toContain('%USERPROFILE%');
      expect(text).not.toContain('unit-test-token-value');
      expect(text).not.toContain('abcdefghijklmnop');
      expect(text).toContain('Bearer <redacted>');
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });
});

describe('journal path checks', () => {
  it('flags device names and alternate data streams before any filesystem call', () => {
    expect(unsafeFilePath('C:\\repo\\config\\CON')).toBe(true);
    expect(unsafeFilePath('C:\\repo\\config\\NUL')).toBe(true);
    expect(unsafeFilePath('C:\\repo\\config\\note.txt:secret')).toBe(true);
    expect(unsafeFilePath('\\\\.\\NUL')).toBe(true);
    expect(unsafeFilePath('C:\\repo\\config\\note.txt')).toBe(false);
  });
});

describe('filter proxy', () => {
  it('forwards only the broker path and refuses other loopback targets', async () => {
    const hits = { broker: 0, decoy: 0 };
    const broker = http.createServer((_req, res) => {
      hits.broker += 1;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('broker');
    });
    const decoy = http.createServer((_req, res) => {
      hits.decoy += 1;
      res.end('decoy');
    });
    await new Promise<void>((resolve) => broker.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => decoy.listen(0, '127.0.0.1', () => resolve()));
    const brokerPort = (broker.address() as { port: number }).port;
    const decoyPort = (decoy.address() as { port: number }).port;
    const proxy = await startFilterProxy({
      brokerPort,
      routerPort: 9930,
      pins: { 'api.github.com': ['10.1.2.3'] },
    });
    try {
      const ok = await fetch(`${proxy.url}/mcp`);
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe('broker');
      const blocked = await fetch(`${proxy.url}/other`);
      expect(blocked.status).toBe(403);
      const absolute = await proxyRequest(proxy.port, `http://127.0.0.1:${decoyPort}/`);
      expect(absolute.status).toBe(403);
      const connect = await proxyConnect(proxy.port, 'example.com:443');
      expect(connect).toBe(403);
      const foreignHost = await proxyConnect(proxy.port, 'example.com:443', 'evil.example');
      expect(foreignHost).toBe(403);
      const pinned = await startFilterProxy({
        brokerPort,
        pins: { 'api.github.com': ['203.0.113.5'] },
      });
      try {
        const started = Date.now();
        const rebound = await proxyConnect(pinned.port, 'api.github.com:443', 'evil.example');
        expect(rebound).toBe(403);
        expect(Date.now() - started).toBeLessThan(1000);
      } finally {
        await pinned.close();
      }
      const loopConnect = await proxyConnect(proxy.port, `127.0.0.1:${decoyPort}`);
      expect(loopConnect).toBe(403);
      const privatePin = await proxyConnect(proxy.port, 'api.github.com:443');
      expect(privatePin).toBe(403);
      expect(hits.broker).toBe(1);
      expect(hits.decoy).toBe(0);
    } finally {
      await proxy.close();
      await new Promise<void>((resolve) => broker.close(() => resolve()));
      await new Promise<void>((resolve) => decoy.close(() => resolve()));
    }
  });
});

describe('filter proxy with a client that sends everything through HTTP_PROXY', () => {
  // Copilot CLI 1.0.125 (Surface, 2026-12-11) asked the proxy for its own MCP URL in absolute form and got 403, so every
  // Copilot attempt started with no builder tools. This is that request, against the real broker.
  it('routes POST http://127.0.0.1:<proxy>/mcp to the broker, and nothing else on its own port', async () => {
    const broker = await startHttpBroker();
    const routerHits: string[] = [];
    const router = http.createServer((req, res) => {
      routerHits.push(req.url ?? '');
      res.end('router');
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', () => resolve()));
    const routerPort = (router.address() as { port: number }).port;
    const proxy = await startFilterProxy({ brokerPort: broker.port, routerPort, pins: {} });
    try {
      const initialize = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'proxy-absolute', version: '0' } },
      });
      const viaProxy = await proxyPost(proxy.port, `${proxy.url}/mcp`, initialize, broker.token);
      expect(viaProxy.status).toBe(200);
      expect(viaProxy.body).toContain('super-ultra-builder');
      expect(broker.mcpRequests()).toBe(1);

      const models = await proxyRequest(proxy.port, `${proxy.url}/router/v1/models`);
      expect(models.status).toBe(200);
      expect(routerHits).toEqual(['/v1/models']);

      expect((await proxyRequest(proxy.port, `${proxy.url}/other`)).status).toBe(403);
      expect((await proxyRequest(proxy.port, `http://localhost:${proxy.port}/`)).status).toBe(403);
      expect((await proxyRequest(proxy.port, `http://192.168.0.1:${proxy.port}/mcp`)).status).toBe(403);
      expect(broker.mcpRequests()).toBe(1);
    } finally {
      await proxy.close();
      await broker.close();
      await new Promise<void>((resolve) => router.close(() => resolve()));
    }
  });
});

function proxyPost(port: number, target: string, body: string, token: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: target,
      headers: {
        host: `127.0.0.1:${port}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'content-length': Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function proxyRequest(port: number, target: string): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: target,
      headers: { host: '127.0.0.1' },
    }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on('error', reject);
    req.end();
  });
}

function proxyConnect(port: number, authority: string, hostHeader?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'CONNECT',
      path: authority,
      headers: hostHeader ? { host: hostHeader } : undefined,
    });
    req.on('connect', (res) => {
      res.socket?.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('agent token', () => {
  it('reads COPILOT_GITHUB_TOKEN only and never a broad GH_TOKEN or GITHUB_TOKEN', () => {
    const restore = pushEnv({ COPILOT_GITHUB_TOKEN: undefined, GH_TOKEN: 'gh-broad', GITHUB_TOKEN: 'github-broad' });
    try {
      expect(githubTokenFromHost()).toBeUndefined();
      process.env.COPILOT_GITHUB_TOKEN = '  cp-fine-grained  ';
      expect(githubTokenFromHost()).toBe('cp-fine-grained');
    } finally {
      restore();
    }
  });
});
