import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildHttpMcpConfig, redactSecret } from '../src/copilot/command.js';
import { parseArgs } from '../src/cli.js';
import { runBuild, type RunOptions } from '../src/loop/run.js';
import type { AgentRequest, LoopDeps } from '../src/loop/deps.js';
import { UNSUPPORTED_AGENT_SUMMARY, decideAgentLaunch } from '../src/mxc/decision.js';
import { quoteWindowsArg } from '../src/mxc/command-line.js';
import { runContainedCopilot } from '../src/mxc/runtime.js';
import { COPILOT_EGRESS_HOSTS } from '../src/mxc/hosts.js';
import { buildIsolationPolicy, describeDryRunIsolation } from '../src/mxc/policy.js';
import { createBrokerToken, startHttpBroker } from '../src/server.js';
import { loadSettings } from '../src/settings.js';
import type { BuildEvent, GateReport } from '../src/types.js';

const TOKEN = 'unit-test-token-not-a-secret';

describe('decideAgentLaunch', () => {
  it('uses MXC when the host supports it, even if the escape hatch is set', () => {
    expect(decideAgentLaunch(true, false)).toBe('mxc');
    expect(decideAgentLaunch(true, true)).toBe('mxc');
  });

  it('refuses the agent when MXC is unavailable unless the flag is set', () => {
    expect(decideAgentLaunch(false, false)).toBe('refuse');
    expect(decideAgentLaunch(false, true)).toBe('unsandboxed');
  });
});

describe('HTTP MCP config', () => {
  it('uses the http shape with a bearer header', () => {
    const config = buildHttpMcpConfig('http://127.0.0.1:9/mcp', TOKEN);
    expect(config.mcpServers['super-ultra-builder']).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:9/mcp',
      headers: { Authorization: `Bearer ${TOKEN}` },
      tools: ['*'],
      deferTools: 'never',
    });
    const shown = redactSecret(JSON.stringify(config), TOKEN);
    expect(shown).toContain('Bearer <redacted>');
    expect(shown).not.toContain(TOKEN);
  });
});

describe('isolation policy', () => {
  it('denies by default and grants only the agent folder, temp policy, the Copilot install, and named peers', () => {
    const policy = buildIsolationPolicy({
      agentDir: 'C:/agent/run-1',
      copilotInstallDir: 'C:/copilot',
      toolPaths: { readonlyPaths: ['C:/tools/bin'], readwritePaths: ['C:/tools/history'] },
      tempPaths: { readonlyPaths: [], readwritePaths: ['C:/temp'] },
      extraReadonly: ['C:/node'],
      brokerPort: 43123,
      proxyUrl: 'http://127.0.0.1:9',
      egressCidrs: ['140.82.112.1/32'],
      routerPort: 9930,
      timeoutMs: 15000,
    });
    expect(policy.containment).toEqual({ type: 'processcontainer' });
    expect(policy.timeoutMs).toBe(15000);
    expect(policy.ui).toEqual({ disable: false, clipboard: 'none', allowInputInjection: false });
    expect(policy.network.egress?.default).toBe('deny');
    expect(policy.network.egress?.allow).toBeUndefined();
    expect(policy.network.ingress).toEqual({ default: 'allow', hostLoopback: 'allow' });
    expect(policy.network.runtimeConfig?.networkProxy).toBe('http://127.0.0.1:9');
    const writable = policy.filesystem.readwritePaths ?? [];
    const readable = policy.filesystem.readonlyPaths ?? [];
    expect(writable.some((item) => item.replaceAll('\\', '/').endsWith('/agent/run-1'))).toBe(true);
    expect(writable.some((item) => item.replaceAll('\\', '/').endsWith('/temp'))).toBe(false);
    expect((policy.filesystem.deniedPaths ?? []).some((item) => item.toLowerCase().endsWith(`${path.sep}cmd.exe`.toLowerCase()) || item.toLowerCase().endsWith('\\cmd.exe'))).toBe(true);
    const appRoot = process.env.APPDATA ? path.dirname(path.resolve(process.env.APPDATA)) : '';
    if (appRoot) expect(policy.filesystem.deniedPaths ?? []).toContain(appRoot);
    // PATH tool folders are not granted: the agent has no shell, so it needs none of them.
    expect(writable.some((item) => item.replaceAll('\\', '/').endsWith('/tools/history'))).toBe(false);
    expect(readable.some((item) => item.replaceAll('\\', '/').endsWith('/copilot'))).toBe(true);
    expect(readable.some((item) => item.replaceAll('\\', '/').endsWith('/tools/bin'))).toBe(false);
    expect(readable.some((item) => item.replaceAll('\\', '/').endsWith('/node'))).toBe(true);
    expect(readable.some((item) => item.replaceAll('\\', '/').endsWith('/agent/run-1'))).toBe(false);
    const root = policy.enumeratePaths.find((item) => item === 'C:\\' || item.endsWith(':\\'));
    expect(root).toBeTruthy();
    expect(writable).not.toContain(root);
    expect(readable).not.toContain(root);
    const rendered = JSON.stringify(policy.network);
    expect(rendered).not.toContain('0.0.0.0/0');
    expect(rendered).not.toContain('140.82.112.1/32');
    expect(policy.routerPort).toBe(9930);
    expect(policy.brokerPort).toBe(43123);
    expect(COPILOT_EGRESS_HOSTS).toContain('api.github.com');
    expect(COPILOT_EGRESS_HOSTS).toContain('api.githubcopilot.com');
  });

  it('describes a dry run with the broker URL and a redacted token', () => {
    const text = describeDryRunIsolation({
      agentDir: 'C:/agent/dry-run',
      copilotInstallDir: 'C:/copilot',
      toolPaths: { readonlyPaths: [], readwritePaths: [] },
      tempPaths: { readonlyPaths: [], readwritePaths: [] },
      timeBudgetMin: 90,
    });
    expect(text).toContain('Isolation: MXC');
    expect(text).toContain('processcontainer');
    expect(text).toContain('egress default: deny');
    expect(text).toContain('egress allow: none');
    expect(text).toContain('http://127.0.0.1:<filter-port>');
    expect(text).toContain('broker port <broker port>');
    expect(text).toContain('clipboard: none');
    expect(text).toContain('0xC0000142');
    expect(text).toContain('Broker URL: http://127.0.0.1:<port>/mcp');
    expect(text).toContain('Authorization: Bearer <redacted>');
    expect(text).not.toContain(TOKEN);
  });
});

describe('windows command line', () => {
  it('quotes spaces and embedded quotes', () => {
    expect(quoteWindowsArg('plain')).toBe('plain');
    expect(quoteWindowsArg('a b')).toBe('"a b"');
    expect(quoteWindowsArg('say "hi"')).toBe('"say \\"hi\\""');
  });
});

describe('HTTP broker', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()?.();
  });

  it('accepts initialize with the bearer token and refuses a missing or wrong token', async () => {
    const token = createBrokerToken();
    const broker = await startHttpBroker(token);
    closers.push(broker.close);
    expect(broker.url).toBe(`http://127.0.0.1:${broker.port}/mcp`);
    expect(broker.token).toBe(token);

    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'mxc-unit', version: '0' },
      },
    });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    const missing = await fetch(broker.url, { method: 'POST', headers, body });
    expect(missing.status).toBe(401);
    const missingText = await missing.text();
    expect(missingText).not.toContain(token);

    const wrong = await fetch(broker.url, {
      method: 'POST',
      headers: { ...headers, authorization: 'Bearer wrong-token' },
      body,
    });
    expect(wrong.status).toBe(401);

    const ok = await fetch(broker.url, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${token}` },
      body,
    });
    expect(ok.status).toBe(200);
    const okText = await ok.text();
    expect(okText).toContain('super-ultra-builder');
    expect(okText).not.toContain(token);
  });

  it('rejects missing and wrong tokens on GET and OPTIONS, and rejects a foreign origin', async () => {
    const token = createBrokerToken();
    const other = createBrokerToken();
    expect(Buffer.from(token, 'base64url').length).toBeGreaterThanOrEqual(32);
    expect(token).not.toBe(other);
    const broker = await startHttpBroker(token);
    const second = await startHttpBroker(other);
    closers.push(broker.close, second.close);
    const missingGet = await fetch(broker.url, { method: 'GET', headers: { accept: 'text/event-stream' } });
    expect(missingGet.status).toBe(401);
    const missingOptions = await fetch(broker.url, { method: 'OPTIONS' });
    expect(missingOptions.status).toBe(401);
    const wrongOptions = await fetch(broker.url, { method: 'OPTIONS', headers: { authorization: 'Bearer nope' } });
    expect(wrongOptions.status).toBe(401);
    const shortBearer = await fetch(broker.url, { method: 'GET', headers: { authorization: 'Bearer x' } });
    expect(shortBearer.status).toBe(401);
    const foreign = await fetch(broker.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, origin: 'http://evil.example' },
    });
    expect(foreign.status).toBe(403);
    const reused = await fetch(second.url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    });
    expect(reused.status).toBe(401);
    const listed = await listeningLines(broker.port);
    expect(listed).toContain(`127.0.0.1:${broker.port}`);
    expect(listed).not.toContain(`0.0.0.0:${broker.port}`);
    const foreignHost = await httpRequest(broker.port, {
      method: 'GET',
      path: '/mcp',
      headers: { host: 'evil.example', authorization: `Bearer ${token}` },
    });
    expect(foreignHost.status).toBe(403);
  });

  it('stops accepting connections after close', async () => {
    const broker = await startHttpBroker();
    const url = broker.url;
    await broker.close();
    await expect(fetch(url)).rejects.toThrow();
  });
});

function listeningLines(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(text.split(/\r?\n/).filter((line) => line.includes(`:${port}`)).join('\n'));
    });
  });
}

function httpRequest(port: number, options: { method: string; path: string; headers: Record<string, string> }): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: options.method, path: options.path, headers: options.headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on('error', reject);
    req.end();
  });
}

function gate(pass: boolean): GateReport {
  return {
    recipe: 'gemma-4-26b-a4b-fast',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    pass,
    gates: [{ id: 'speed', status: pass ? 'pass' : 'fail', measured: {}, threshold: {}, detail: pass ? 'passed' : 'failed', durationMs: 0 }],
  };
}

function deps(reports: GateReport[], supported: boolean): { deps: LoopDeps; requests: AgentRequest[]; logs: string[] } {
  const requests: AgentRequest[] = [];
  const logs: string[] = [];
  const queue = [...reports];
  const settings = loadSettings();
  const loopDeps: LoopDeps = {
    settings,
    now: () => 1_000,
    checkPc: async () => ({
      arm64: true, gpu: null, driver: null, gpuMemoryMiB: null, memoryGB: null, freeDiskGB: null,
      modelBudgetGB: null, enginePath: 'C:\\engine\\llama-server.exe', engineFound: true, engineVersion: null, engineProblem: null,
    }),
    filesPresent: async () => true,
    downloadRecipe: async () => ({ ok: true, detail: 'downloaded' }),
    startRouter: async () => ({ ok: true, detail: 'up' }),
    registerCopilot: async () => ({ ok: true, detail: 'registered' }),
    runGates: async () => {
      const next = queue.shift();
      if (!next) throw new Error('test ran out of gate reports');
      return next;
    },
    rollback: () => 0,
    writeReport: () => 'report.json',
    mxcSupported: () => supported,
    runAgent: async (request) => {
      requests.push(request);
      return { commandLine: 'copilot', args: [], exitCode: 0, timedOut: false, toolCalls: 0, summary: 'agent ran' };
    },
  };
  void logs;
  return { deps: loopDeps, requests, logs };
}

function options(extra: Partial<RunOptions> = {}): RunOptions {
  return {
    recipe: 'gemma-4-26b-a4b-fast',
    model: 'any-model',
    maxAttempts: 1,
    timeBudgetMin: 90,
    registerCopilot: false,
    dryRun: false,
    ...extra,
  };
}

describe('loop sandbox gate', () => {
  it('refuses the agent when MXC is unsupported and still runs the gates', async () => {
    const harness = deps([gate(false), gate(false)], false);
    const events: BuildEvent[] = [];
    const done = await runBuild(options(), harness.deps, {
      emit: (event) => events.push(event),
      log: () => undefined,
    });
    expect(harness.requests).toHaveLength(0);
    expect(events.some((event) => event.type === 'agent' && event.status === 'error' && event.summary === UNSUPPORTED_AGENT_SUMMARY)).toBe(true);
    expect(events.some((event) => event.type === 'gates')).toBe(true);
    expect(done.pass).toBe(false);
  });

  it('runs the agent on the host when the flag is set and MXC is unsupported', async () => {
    const harness = deps([gate(false), gate(true)], false);
    const done = await runBuild(options({ allowUnsandboxed: true }), harness.deps, {
      emit: () => undefined,
      log: () => undefined,
    });
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]?.unsandboxed).toBe(true);
    expect(done.pass).toBe(true);
  });

  it('prints the container policy and the redacted broker URL on a dry run', async () => {
    const harness = deps([], true);
    const logs: string[] = [];
    await runBuild(options({ dryRun: true }), harness.deps, {
      emit: () => undefined,
      log: (line) => logs.push(line),
    });
    const text = logs.join('\n');
    expect(text).toContain('Isolation: MXC');
    expect(text).toContain('Broker URL: http://127.0.0.1:<port>/mcp');
    expect(text).toContain('Authorization: Bearer <redacted>');
    expect(text).toContain('not a direct host launch');
    expect(text).toContain('copilot -C');
    expect(text).toContain('"type": "http"');
  }, 30_000);
});

describe('contained copilot launch', () => {
  it('does not start a container when copilot.exe is missing', async () => {
    const missing = path.join(os.tmpdir(), 'su-builder-no-copilot.exe');
    const cwd = path.join(os.tmpdir(), 'su-builder-mxc-missing');
    const result = await runContainedCopilot({
      cwd,
      model: 'any-model',
      prompt: 'hi',
      timeoutMs: 5_000,
      command: missing,
      broker: { url: 'http://127.0.0.1:9/mcp', token: 'unit-test-token-not-a-secret', port: 9 },
    });
    expect(result.error).toBe('copilot was not found on PATH');
    expect(result.exitCode).toBeNull();
    expect(fs.existsSync(cwd)).toBe(false);

    const blank = await runContainedCopilot({
      cwd,
      model: 'any-model',
      prompt: 'hi',
      timeoutMs: 5_000,
      command: '',
      broker: { url: 'http://127.0.0.1:9/mcp', token: 'unit-test-token-not-a-secret', port: 9 },
    });
    expect(blank.error).toBe('copilot was not found on PATH');
    expect(fs.existsSync(cwd)).toBe(false);
  });
});

describe('parseArgs allow-unsandboxed', () => {
  it('sets the flag on run and rejects it on gates', () => {
    const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'any-model', '--allow-unsandboxed']);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.request.kind !== 'run') throw new Error('expected a run');
    expect(parsed.request.options.allowUnsandboxed).toBe(true);
    const gates = parseArgs(['gates', '--recipe', 'gemma-4-26b-a4b-fast', '--allow-unsandboxed']);
    expect(gates.ok).toBe(false);
  });
});
