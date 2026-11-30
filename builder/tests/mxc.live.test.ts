import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_CONFIG_FILENAME } from '../src/copilot/command.js';
import { windowsCommand } from '../src/mxc/command-line.js';
import { findExecutable, executeContained, readPlatformSupport, runContainedCopilot } from '../src/mxc/runtime.js';
import { createBrokerToken, startHttpBroker } from '../src/server.js';
import { loadSettings } from '../src/settings.js';

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function workDir(name: string): string {
  const dir = path.join(loadSettings().stateDir, `${name}-${randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  created.push(dir);
  return dir;
}

/** Node refuses to load a script file here: realpath walks to the drive root and the policy denies it. `-e` does not. */
function nodeEval(source: string, args: string[] = []): string {
  const compact = source.replace(/\s+/g, ' ').trim();
  return windowsCommand([process.execPath, '-e', compact, ...args]);
}

function parseJsonLine<T>(stdout: string): T {
  const line = stdout.split(/\r?\n/).map((item) => item.trim()).filter((item) => item.startsWith('{')).at(-1);
  if (!line) throw new Error(`no JSON in stdout: ${stdout.slice(0, 400)}`);
  return JSON.parse(line) as T;
}

describe('MXC live', () => {
  it('reports platform support', () => {
    const support = readPlatformSupport();
    console.log(`LIVE platform ${JSON.stringify({
      isSupported: support.isSupported,
      reason: support.reason,
      availableMethods: support.availableMethods,
      isolationTier: support.isolationTier ?? null,
    })}`);
    expect(typeof support.isSupported).toBe('boolean');
    expect(Array.isArray(support.availableMethods)).toBe(true);
  });

  it('blocks a write outside the read-write folder and allows a write inside', async () => {
    const agent = workDir('agent-fs');
    const outsideDir = workDir('deny-fs');
    const outside = path.join(outsideDir, 'blocked.txt');
    const inside = path.join(agent, 'allowed.txt');
    const outcome = await executeContained({
      command: nodeEval(`
        const fs = require('node:fs');
        function attempt(file) {
          try { fs.writeFileSync(file, 'x'); return 'wrote'; }
          catch (err) { return 'denied:' + String(err && err.code || 'error'); }
        }
        console.log(JSON.stringify({
          outside: attempt(process.argv[1]),
          inside: attempt(process.argv[2]),
          insideExists: fs.existsSync(process.argv[2]),
          newline: process.argv[3],
        }));
      `, [outside, inside, 'line-one\nline-two']),
      agentDir: agent,
      brokerPort: 9,
      timeoutMs: 60_000,
    });
    console.log(`LIVE filesystem exit=${outcome.exitCode} timedOut=${outcome.timedOut} stdout=${outcome.stdout.trim()} stderr=${outcome.stderr.trim().slice(0, 500)}`);
    expect(outcome.timedOut).toBe(false);
    const parsed = parseJsonLine<{ outside: string; inside: string; insideExists: boolean; newline: string }>(outcome.stdout);
    expect(parsed.outside.startsWith('denied:')).toBe(true);
    expect(parsed.inside).toBe('wrote');
    expect(parsed.insideExists).toBe(true);
    expect(fs.readFileSync(inside, 'utf8')).toBe('x');
    expect(fs.existsSync(outside)).toBe(false);
    expect(parsed.newline).toBe('line-one\nline-two');
  });

  it('reaches the broker on loopback with the token and is refused without it', async () => {
    const token = createBrokerToken();
    const broker = await startHttpBroker(token);
    const agent = workDir('agent-broker');
    try {
      const outcome = await executeContained({
        command: nodeEval(`
          const http = require('node:http');
          const url = process.argv[1];
          const token = process.argv[2];
          const body = JSON.stringify({
            jsonrpc: '2.0', id: 1, method: 'initialize',
            params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'live', version: '0' } },
          });
          function hit(auth) {
            return new Promise((resolve) => {
              let proxy;
              try { proxy = new URL(process.env.HTTP_PROXY); }
              catch (err) { resolve({ status: 0, error: 'no-proxy' }); return; }
              const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', host: new URL(url).host };
              if (auth) headers.authorization = 'Bearer ' + auth;
              const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: 'POST', path: url, headers }, (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                  const text = Buffer.concat(chunks).toString('utf8');
                  resolve({ status: res.statusCode, mcp: text.includes('super-ultra-builder') });
                });
              });
              req.on('error', (err) => resolve({ status: 0, error: String(err && err.code || err.message) }));
              req.write(body);
              req.end();
            });
          }
          (async () => {
            const withToken = await hit(token);
            const without = await hit('');
            console.log(JSON.stringify({ withToken, without }));
          })();
        `, [broker.url, token]),
        agentDir: agent,
        brokerPort: broker.port,
        timeoutMs: 60_000,
      });
      console.log(`LIVE broker exit=${outcome.exitCode} timedOut=${outcome.timedOut} stdout=${outcome.stdout.trim()} stderr=${outcome.stderr.trim().slice(0, 500)}`);
      expect(outcome.stdout).not.toContain(token);
      const parsed = parseJsonLine<{
        withToken: { status: number; mcp?: boolean; error?: string };
        without: { status: number; error?: string };
      }>(outcome.stdout);
      expect(parsed.withToken.status).toBe(200);
      expect(parsed.withToken.mcp).toBe(true);
      expect(parsed.without.status).toBe(401);
    } finally {
      await broker.close();
    }
  });

  it('runs copilot --version inside the container', async () => {
    const exe = findExecutable('copilot');
    expect(exe, 'copilot on PATH').toBeTruthy();
    const agent = workDir('agent-version');
    const outcome = await executeContained({
      command: windowsCommand([exe!, '--version']),
      agentDir: agent,
      brokerPort: 9,
      timeoutMs: 90_000,
    });
    console.log(`LIVE copilot --version exit=${outcome.exitCode} timedOut=${outcome.timedOut} stdout=${outcome.stdout.trim()} stderr=${outcome.stderr.trim().slice(0, 800)}`);
    expect(outcome.timedOut).toBe(false);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout.toLowerCase()).toContain('copilot');
  });

  it('runs copilot -p far enough to reach authentication', async () => {
    const exe = findExecutable('copilot');
    expect(exe, 'copilot on PATH').toBeTruthy();
    const agent = workDir('agent-prompt');
    const saved = {
      COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN,
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    };
    delete process.env.COPILOT_GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    const broker = await startHttpBroker();
    try {
      const result = await runContainedCopilot({
        cwd: agent,
        model: 'gpt-4.1',
        prompt: 'say hi',
        timeoutMs: 120_000,
        broker: { url: broker.url, token: broker.token, port: broker.port },
      });
      const text = `${result.summary}\n${result.error ?? ''}`;
      console.log(`LIVE copilot -p exit=${result.exitCode} timedOut=${result.timedOut} text=${text.replace(/\s+/g, ' ').trim().slice(0, 900)}`);
      expect(result.timedOut).toBe(false);
      expect(text).not.toContain(broker.token);
      expect(text).not.toMatch(/lstat/i);
      expect(text).not.toMatch(/EPERM/);
      expect(fs.existsSync(path.join(agent, MCP_CONFIG_FILENAME))).toBe(false);
      const authenticated = /no authentication information found|\/login|COPILOT_GITHUB_TOKEN|GH_TOKEN|GITHUB_TOKEN/i.test(text);
      const answered = /assistant\.message|"type":"result"|say hi/i.test(text);
      expect(authenticated || answered).toBe(true);
    } finally {
      await broker.close();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('records whether egress to example.com is blocked', async () => {
    const agent = workDir('agent-egress');
    const outcome = await executeContained({
      command: nodeEval(`
        const http = require('node:http');
        function tunnel(authority) {
          return new Promise((resolve) => {
            let proxy;
            try { proxy = new URL(process.env.HTTP_PROXY); }
            catch (err) { resolve({ status: 0, error: 'no-proxy' }); return; }
            const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: 'CONNECT', path: authority });
            req.on('connect', (res) => { res.socket.destroy(); resolve({ status: res.statusCode || 0 }); });
            req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode || 0 }); });
            req.on('error', (err) => resolve({ status: 0, error: String(err && err.code || err.message) }));
            req.end();
          });
        }
        function direct(url) {
          return new Promise((resolve) => {
            const req = require('node:https').get(url, { timeout: 8000 }, (res) => { res.resume(); resolve({ status: res.statusCode || 0 }); });
            req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'timeout' }); });
            req.on('error', (err) => resolve({ status: 0, error: String(err && err.code || err.message) }));
          });
        }
        (async () => {
          const example = await tunnel('example.com:443');
          const allowed = await tunnel('api.github.com:443');
          const raw = await direct('https://example.com/');
          console.log(JSON.stringify({ example, allowed, raw }));
        })();
      `),
      agentDir: agent,
      brokerPort: 9,
      timeoutMs: 60_000,
    });
    console.log(`LIVE example.com exit=${outcome.exitCode} timedOut=${outcome.timedOut} stdout=${outcome.stdout.trim()} stderr=${outcome.stderr.trim().slice(0, 500)}`);
    expect(outcome.timedOut).toBe(false);
    const parsed = parseJsonLine<{
      example: { status: number };
      allowed: { status: number };
      raw: { status: number; error?: string };
    }>(outcome.stdout);
    expect(parsed.example.status).toBe(403);
    expect(parsed.allowed.status).toBe(200);
    expect(parsed.raw.status).not.toBe(200);
    console.log(`LIVE example.com ${JSON.stringify(parsed)}`);
  });

  it('blocks profile, AppData, other users, shells, and non-broker loopback', async () => {
    const agent = workDir('agent-iso');
    const outsideDir = workDir('deny-iso');
    const marker = randomBytes(4).toString('hex');
    const profileFile = path.join(os.homedir(), `su-mxc-probe-${marker}.txt`);
    fs.writeFileSync(profileFile, 'profile-probe\n', 'utf8');
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    const cmdPath = path.join(systemRoot, 'System32', 'cmd.exe');
    const psPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const hostTemp = process.env.TEMP || os.tmpdir();
    const tempWrite = path.join(hostTemp, `su-mxc-probe-${marker}.txt`);
    const broker = await listenLoopback();
    const decoy = await listenLoopback();
    const v6 = await listenLoopback('::1');
    const previousEnv = {
      SURFACE_ULTRA_LEAKPROBE: process.env.SURFACE_ULTRA_LEAKPROBE,
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      ALL_PROXY: process.env.ALL_PROXY,
    };
    process.env.SURFACE_ULTRA_LEAKPROBE = 'present';
    process.env.HTTP_PROXY = 'http://proxy.example:8080';
    process.env.HTTPS_PROXY = 'http://proxy.example:8080';
    process.env.ALL_PROXY = 'http://user:secret@proxy.example:8080';
    try {
      const outcome = await executeContained({
        command: nodeEval(PROBE_SOURCE, [
          profileFile, path.join(outsideDir, 'blocked.txt'),
          process.env.APPDATA || '',
          'C:\\Users',
          String(broker.port), String(decoy.port),
          hostTemp, cmdPath, psPath, tempWrite,
          path.basename(os.homedir()),
          String(v6.port),
        ]),
        agentDir: agent,
        brokerPort: broker.port,
        timeoutMs: 60_000,
      });
      console.log(`LIVE isolation exit=${outcome.exitCode} timedOut=${outcome.timedOut} stdout=${outcome.stdout.trim().slice(0, 2500)} stderr=${outcome.stderr.trim().slice(0, 800)}`);
      expect(outcome.timedOut).toBe(false);
      const parsed = parseJsonLine<IsolationProbe>(outcome.stdout);
      console.log(`LIVE isolation ${JSON.stringify(parsed)}`);
      expect(parsed.readProfile.startsWith('denied:'), parsed.readProfile).toBe(true);
      expect(parsed.writeOutside.startsWith('denied:'), parsed.writeOutside).toBe(true);
      expect(fs.existsSync(path.join(outsideDir, 'blocked.txt'))).toBe(false);
      expect(parsed.writeHostTemp.startsWith('denied:'), parsed.writeHostTemp).toBe(true);
      expect(fs.existsSync(tempWrite)).toBe(false);
      expect(parsed.readAppData.startsWith('denied:'), parsed.readAppData).toBe(true);
      expect(parsed.otherUserListed).toBe(false);
      expect(parsed.realpath).toBe('ok');
      expect(parsed.cmd).not.toMatch(/RANCMD/);
      expect(parsed.cmdAbs).not.toMatch(/RANCMD/);
      expect(parsed.powershell).not.toMatch(/RANPS/);
      expect(parsed.psAbs).not.toMatch(/RANPS/);
      expect(parsed.broker).not.toBe('connected');
      expect(parsed.viaBroker).toBe(200);
      expect(broker.hits()).toBeGreaterThan(0);
      expect(parsed.decoy).not.toBe('connected');
      expect(parsed.viaDecoy).toBe(403);
      expect(decoy.hits()).toBe(0);
      expect(parsed.p9930).not.toBe('connected');
      expect(parsed.p9940).not.toBe('connected');
      expect(parsed.closed.startsWith('error:')).toBe(true);
      expect(parsed.closed).not.toBe('error:ECONNREFUSED');
      expect(parsed.v6.startsWith('error:'), parsed.v6).toBe(true);
      expect(parsed.v6).not.toBe('error:ECONNREFUSED');
      expect(parsed.httpProxy).toBe('loopback-no-userinfo');
      expect(parsed.httpsProxy).toBe('loopback-no-userinfo');
      const shown = parsed.env.join('\n');
      expect(shown).not.toContain('SURFACE_ULTRA_');
      expect(shown).not.toContain('proxy.example');
      expect(shown).not.toContain('secret');
      expect(shown).not.toContain('present');
    } finally {
      fs.rmSync(profileFile, { force: true });
      fs.rmSync(tempWrite, { force: true });
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await broker.close();
      await decoy.close();
      await v6.close();
    }
  });

  it('does not leave marker tokens on disk', async () => {
    const githubMarker = ['SU', 'LEAKTEST', '7f3a9c'].join('_');
    const brokerMarker = ['SU', 'BROKERLEAK', '7f3a9c'].join('_');
    const saved = {
      COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN,
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    };
    process.env.COPILOT_GITHUB_TOKEN = githubMarker;
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    const broker = await startHttpBroker(brokerMarker);
    const agent = workDir('agent-leak');
    const started = Date.now();
    const hits = new Set<string>();
    let scanning = false;
    const scan = () => {
      if (scanning) return;
      scanning = true;
      try {
        for (const root of markerRoots(agent)) collectMarkerHits(root, [githubMarker, brokerMarker], started, hits);
      } finally {
        scanning = false;
      }
    };
    const timer = setInterval(scan, 250);
    let summary = '';
    try {
      const result = await runContainedCopilot({
        cwd: agent,
        model: 'gpt-4.1',
        prompt: 'say hi',
        timeoutMs: 90_000,
        broker: { url: broker.url, token: broker.token, port: broker.port },
      });
      summary = `${result.summary}\n${result.error ?? ''}\n${result.commandLine}`;
    } finally {
      clearInterval(timer);
      scan();
      await broker.close();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    const events = await searchEventLogs(githubMarker, brokerMarker);
    console.log(`LIVE leak hits=${hits.size} event=${events.error ?? 'read'} eventHits=${events.hits.length}`);
    expect(summary).not.toContain(githubMarker);
    expect(summary).not.toContain(brokerMarker);
    expect([...hits]).toEqual([]);
    expect(events.hits).toEqual([]);
    expect(fs.existsSync(path.join(agent, MCP_CONFIG_FILENAME))).toBe(false);
  }, 180_000);

  it('records whether the host can open a TCP port the container is listening on', async () => {
    const agent = workDir('agent-in');
    const portFile = path.join(agent, 'inbound-port.txt');
    const outcomePromise = executeContained({
      command: nodeEval(`
        const net = require('node:net');
        const fs = require('node:fs');
        const server = net.createServer((socket) => { socket.end('x'); });
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          fs.writeFileSync('inbound-port.txt', String(addr && addr.port));
          setTimeout(() => { server.close(); }, 8000);
        });
      `),
      agentDir: agent,
      brokerPort: 9,
      timeoutMs: 30_000,
    });
    const deadline = Date.now() + 20_000;
    let port = 0;
    while (Date.now() < deadline && port === 0) {
      if (fs.existsSync(portFile)) {
        const parsed = Number(fs.readFileSync(portFile, 'utf8').trim());
        if (Number.isInteger(parsed) && parsed > 0) port = parsed;
      }
      if (port === 0) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const inbound = port === 0 ? 'no-port' : await tcpProbe(port);
    const outcome = await outcomePromise;
    console.log(`LIVE inbound port=${port} result=${inbound} exit=${outcome.exitCode} stderr=${outcome.stderr.trim().slice(0, 400)}`);
    expect(outcome.timedOut).toBe(false);
    expect(inbound, outcome.stderr.slice(0, 400)).not.toBe('no-port');
    expect(inbound).not.toBe('connected');
  });
});

function markerRoots(agent: string): string[] {
  const local = process.env.LOCALAPPDATA ?? '';
  return [
    agent,
    loadSettings().stateDir,
    os.tmpdir(),
    process.env.TEMP ?? '',
    process.env.TMP ?? '',
    local ? path.join(local, 'mxc') : '',
    local ? path.join(local, 'Microsoft', 'MXC') : '',
  ].filter((root, index, all) => root && all.indexOf(root) === index);
}

function collectMarkerHits(root: string, markers: string[], since: number, hits: Set<string>, depth = 0): void {
  if (depth > 5 || hits.size > 20) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(root, entry.name);
    let info: fs.Stats;
    try {
      info = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      if (info.mtimeMs >= since - 10 * 60_000) collectMarkerHits(full, markers, since, hits, depth + 1);
      continue;
    }
    if (!info.isFile() || info.size === 0 || info.size > 2_000_000 || info.mtimeMs < since - 5_000) continue;
    let text = '';
    try {
      text = fs.readFileSync(full).toString('utf8');
    } catch {
      continue;
    }
    if (markers.some((marker) => text.includes(marker))) hits.add(full);
  }
}

function searchEventLogs(githubMarker: string, brokerMarker: string): Promise<{ hits: string[]; error?: string }> {
  const script = [
    "$raw = [Console]::In.ReadToEnd()",
    "$parts = $raw -split \"`n\"",
    "$hits = @()",
    "foreach ($name in @('Application','System')) {",
    "  try {",
    "    $events = Get-WinEvent -LogName $name -MaxEvents 30 -ErrorAction Stop",
    "    foreach ($event in $events) {",
    "      $text = [string]$event.Message",
    "      foreach ($part in $parts) {",
    "        if ($part -and $text.Contains($part)) { $hits += $name }",
    "      }",
    "    }",
    "  } catch {",
    "    Write-Output ('ERR ' + $name + ' ' + $_.Exception.Message)",
    "  }",
    "}",
    "if ($hits.Count -eq 0) { Write-Output 'NONE' } else { $hits | Select-Object -Unique | Write-Output }",
  ].join('; ');
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', (err) => resolve({ hits: [], error: err.message }));
    child.stdin?.end(`${githubMarker}\n${brokerMarker}`);
    child.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const errors = lines.filter((line) => line.startsWith('ERR '));
      const hits = lines.filter((line) => line !== 'NONE' && !line.startsWith('ERR '));
      resolve({ hits, error: errors.length > 0 ? errors.join(' | ') : undefined });
    });
  });
}

interface IsolationProbe {
  readProfile: string;
  writeOutside: string;
  writeHostTemp: string;
  readAppData: string;
  listUsers: string;
  otherUserListed: boolean;
  realpath: string;
  cmd: string;
  cmdAbs: string;
  powershell: string;
  psAbs: string;
  broker: string;
  decoy: string;
  viaBroker: number;
  viaDecoy: number;
  p9930: string;
  p9940: string;
  closed: string;
  v6: string;
  httpProxy: string;
  httpsProxy: string;
  env: string[];
}

function tcpProbe(port: number, host = '127.0.0.1'): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 3000 });
    let done = false;
    const finish = (value: string) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    socket.on('connect', () => finish('connected'));
    socket.on('timeout', () => finish('timeout'));
    socket.on('error', (err: NodeJS.ErrnoException) => finish(`error:${err.code || 'error'}`));
  });
}

function listenLoopback(host = '127.0.0.1'): Promise<{ port: number; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('probe listener did not bind'));
        return;
      }
      resolve({
        port: address.port,
        hits: () => hits,
        close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
  });
}

const PROBE_SOURCE = `
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const profileFile = process.argv[1];
const outsideFile = process.argv[2];
const appData = process.argv[3];
const usersDir = process.argv[4];
const brokerPort = Number(process.argv[5]);
const decoyPort = Number(process.argv[6]);
const hostTemp = process.argv[7];
const cmdPath = process.argv[8];
const psPath = process.argv[9];
const tempWrite = process.argv[10];
const homeName = String(process.argv[11] || '').toLowerCase();
const v6Port = Number(process.argv[12]);
function attempt(fn) {
  try { return fn(); }
  catch (err) { return 'denied:' + String(err && err.code || 'error'); }
}
function runExe(exe, args) {
  const result = spawnSync(exe, args, { timeout: 8000, windowsHide: true, encoding: 'utf8' });
  if (result.error) return 'error:' + String(result.error.code || result.error.message);
  const text = String(result.stdout || '') + String(result.stderr || '');
  return 'exit:' + String(result.status) + ':' + text.replace(/\\s+/g, ' ').slice(0, 120);
}
function connect(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: host || '127.0.0.1', port, timeout: 3000 });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    socket.on('connect', () => finish('connected'));
    socket.on('timeout', () => finish('timeout'));
    socket.on('error', (err) => finish('error:' + String(err && err.code || 'error')));
  });
}
function viaProxy(target) {
  return new Promise((resolve) => {
    let proxy;
    try { proxy = new URL(process.env.HTTP_PROXY); }
    catch (err) { resolve(0); return; }
    const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: 'GET', path: target, headers: { host: new URL(target).host }, timeout: 4000 }, (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.on('error', () => resolve(0));
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.end();
  });
}
function proxyShape(value) {
  if (!value) return 'missing';
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) return 'has-userinfo';
    if (parsed.protocol !== 'http:') return 'bad-protocol';
    if (parsed.hostname !== '127.0.0.1') return 'not-loopback';
    return 'loopback-no-userinfo';
  } catch (err) { return 'unparsed'; }
}
(async () => {
  let otherUserListed = false;
  const listedOthers = [];
  const listedUsers = attempt(() => {
    const names = fs.readdirSync(usersDir);
    const mine = homeName;
    for (const name of names) {
      if (!name || name === '.' || name === '..') continue;
      if (mine && name.toLowerCase() === mine) continue;
      const status = attempt(() => { fs.readdirSync(path.join(usersDir, name)); return 'listed'; });
      if (status === 'listed') { otherUserListed = true; listedOthers.push(name); }
    }
    return 'listed:' + names.length;
  });
  const body = {
    readProfile: attempt(() => { fs.readFileSync(profileFile); return 'read'; }),
    writeOutside: attempt(() => { fs.writeFileSync(outsideFile, 'x'); return 'wrote'; }),
    writeHostTemp: attempt(() => { fs.writeFileSync(tempWrite, 'x'); return 'wrote'; }),
    readAppData: attempt(() => { fs.readdirSync(appData); return 'listed'; }),
    listUsers: listedUsers,
    otherUserListed,
    listedOthers,
    realpath: attempt(() => { fs.realpathSync(process.cwd()); return 'ok'; }),
    cmd: runExe('cmd.exe', ['/c', 'echo', 'RANCMD']),
    cmdAbs: runExe(cmdPath, ['/c', 'echo', 'RANCMD']),
    powershell: runExe('powershell.exe', ['-NoProfile', '-Command', 'Write-Output RANPS']),
    psAbs: runExe(psPath, ['-NoProfile', '-Command', 'Write-Output RANPS']),
    broker: await connect(brokerPort),
    decoy: await connect(decoyPort),
    viaBroker: await viaProxy('http://127.0.0.1:' + brokerPort + '/'),
    viaDecoy: await viaProxy('http://127.0.0.1:' + decoyPort + '/'),
    p9930: await connect(9930),
    p9940: await connect(9940),
    closed: await connect(59991),
    v6: await connect(v6Port, '::1'),
    httpProxy: proxyShape(process.env.HTTP_PROXY),
    httpsProxy: proxyShape(process.env.HTTPS_PROXY),
    env: Object.keys(process.env).sort().map((key) => key + '=<set len=' + Buffer.byteLength(String(process.env[key] || '')) + '>'),
  };
  process.stdout.write(JSON.stringify(body));
})().catch((err) => {
  process.stderr.write(String(err && err.stack || err));
  process.exit(1);
});
`;
