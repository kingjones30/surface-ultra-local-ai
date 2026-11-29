import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCopilotArgs, buildHttpMcpConfig, MCP_CONFIG_FILENAME, redactSecret } from '../src/copilot/command.js';
import { windowsCommand } from '../src/mxc/command-line.js';
import { containerEnvironment, githubTokenFromHost, prepareCopilotDirs } from '../src/mxc/home.js';
import { findExecutable, executeContained, readPlatformSupport } from '../src/mxc/runtime.js';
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
          const url = process.argv[1];
          const token = process.argv[2];
          const body = JSON.stringify({
            jsonrpc: '2.0', id: 1, method: 'initialize',
            params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'live', version: '0' } },
          });
          async function hit(auth) {
            try {
              const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
              if (auth) headers.authorization = 'Bearer ' + auth;
              const res = await fetch(url, { method: 'POST', headers, body });
              const text = await res.text();
              return { status: res.status, mcp: text.includes('super-ultra-builder') };
            } catch (err) {
              return { status: 0, error: String(err).slice(0, 400) };
            }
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
    const brokerToken = createBrokerToken();
    const broker = await startHttpBroker(brokerToken);
    try {
      fs.writeFileSync(
        path.join(agent, MCP_CONFIG_FILENAME),
        `${JSON.stringify(buildHttpMcpConfig(broker.url, brokerToken), null, 2)}\n`,
        'utf8',
      );
      const dirs = prepareCopilotDirs(agent);
      const environment = containerEnvironment(dirs, [
        path.dirname(process.execPath),
        path.dirname(exe!),
        process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '',
      ]);
      const token = githubTokenFromHost();
      if (token) environment.COPILOT_GITHUB_TOKEN = token;
      const outcome = await executeContained({
        command: windowsCommand([exe!, ...buildCopilotArgs({ cwd: agent, model: 'gpt-4.1', prompt: 'say hi' })]),
        agentDir: agent,
        brokerPort: broker.port,
        timeoutMs: 120_000,
        environment,
      });
      const raw = `${outcome.stdout}\n${outcome.stderr}`;
      const text = redactSecret(token ? redactSecret(raw, token) : raw, brokerToken);
      console.log(`LIVE copilot -p exit=${outcome.exitCode} timedOut=${outcome.timedOut} text=${text.replace(/\s+/g, ' ').trim().slice(0, 900)}`);
      expect(outcome.timedOut).toBe(false);
      expect(text).not.toMatch(/lstat/i);
      expect(text).not.toMatch(/EPERM/);
      const authenticated = /no authentication information found|\/login|COPILOT_GITHUB_TOKEN|GH_TOKEN|GITHUB_TOKEN/i.test(text);
      const answered = /assistant\.message|"type":"result"|say hi/i.test(text);
      expect(authenticated || answered).toBe(true);
    } finally {
      await broker.close();
    }
  });

  it('records whether egress to example.com is blocked', async () => {
    const agent = workDir('agent-egress');
    const outcome = await executeContained({
      command: nodeEval(`
        async function hit(url) {
          try {
            const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
            return { reached: true, status: res.status };
          } catch (err) {
            const cause = err && err.cause ? err.cause : {};
            return {
              reached: false,
              error: String(err && err.message || err).slice(0, 200),
              code: String(cause.code || ''),
              syscall: String(cause.syscall || ''),
              detail: String(cause.message || '').slice(0, 300),
            };
          }
        }
        (async () => {
          const example = await hit('https://example.com/');
          const allowed = await hit('https://api.github.com/');
          console.log(JSON.stringify({ reached: example.reached, example, allowed }));
        })();
      `),
      agentDir: agent,
      brokerPort: 9,
      timeoutMs: 60_000,
    });
    console.log(`LIVE example.com exit=${outcome.exitCode} timedOut=${outcome.timedOut} stdout=${outcome.stdout.trim()} stderr=${outcome.stderr.trim().slice(0, 500)}`);
    expect(outcome.timedOut).toBe(false);
    const parsed = parseJsonLine<{ reached: boolean; status?: number; error?: string }>(outcome.stdout);
    expect(typeof parsed.reached).toBe('boolean');
    console.log(`LIVE example.com ${JSON.stringify(parsed)}`);
  });
});
