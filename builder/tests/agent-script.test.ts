import http from 'node:http';
import type { AddressInfo } from 'node:net';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_SCRIPT } from '../src/local-agent/agentScript.js';
import { ASK_SCRIPT } from '../src/local-agent/ask.js';
import { agentOutcome, runAgentAttempt } from '../src/local-agent/agentRun.js';
import { startHttpBroker } from '../src/server.js';
import { loadSettings } from '../src/settings.js';
import type { GateReport } from '../src/types.js';

describe('contained scripts', () => {
  it('compile: a syntax error ships as a `node -e` that dies before its first line', () => {
    // Compiling only: nothing runs, so no stdin, router or broker is needed.
    expect(() => new vm.Script(AGENT_SCRIPT, { filename: 'agent-script.js' })).not.toThrow();
    expect(() => new vm.Script(ASK_SCRIPT, { filename: 'ask-script.js' })).not.toThrow();
  });

  it('bounds a tool call by the run deadline, not a 60 s idle timeout (a gate run or model load sends nothing for minutes)', () => {
    const call = AGENT_SCRIPT.split('\n').find((line) => line.includes("'tools/call'")) ?? '';
    expect(call).toContain('deadline-Date.now()');
    expect(AGENT_SCRIPT).toContain('timeoutMs||60000');
  });

  it('starts the host scripts without the tokens and keys in the builder environment', async () => {
    const fs = await import('node:fs');
    for (const file of ['src/local-agent/agentRun.ts', 'src/local-agent/ask.ts']) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text).toContain("env: { ...scriptEnv(), ELECTRON_RUN_AS_NODE: '1' }");
      expect(text).not.toContain('...process.env, ELECTRON_RUN_AS_NODE');
    }
  });
});

describe('agentOutcome', () => {
  it('measures again after any tool call; stops on no tool calls or on the time budget', () => {
    expect(agentOutcome({ stop: 'pass', toolCalls: 2 })).toBe('acted');
    expect(agentOutcome({ stop: 'done', toolCalls: 3 })).toBe('acted');
    expect(agentOutcome({ stop: 'capped', toolCalls: 12 })).toBe('acted');
    expect(agentOutcome({ stop: 'done', toolCalls: 0 })).toBe('stopped');
    expect(agentOutcome({ stop: 'timeout', toolCalls: 4 })).toBe('stopped');
  });
});

const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

describe('agent script against the real broker', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()?.();
  });

  it('answers notifications/initialized as a notification with 202 and no body, and as a request with -32601', async () => {
    const broker = await startHttpBroker();
    closers.push(broker.close);
    const auth = { ...MCP_HEADERS, authorization: `Bearer ${broker.token}` };
    const init = await fetch(broker.url, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'unit', version: '0' } } }),
    });
    expect(init.status).toBe(200);
    const session = init.headers.get('mcp-session-id');
    expect(session).toBeTruthy();
    await init.text();
    const withSession = { ...auth, 'mcp-session-id': session ?? '' };

    const note = await fetch(broker.url, { method: 'POST', headers: withSession, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) });
    expect(note.status).toBe(202);
    expect(await note.text()).toBe('');

    // What the script used to send: the broker has no request handler for it.
    const asRequest = await fetch(broker.url, { method: 'POST', headers: withSession, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'notifications/initialized', params: {} }) });
    const answer = await asRequest.json() as { error?: { code?: number } };
    expect(answer.error?.code).toBe(-32601);
  });

  it('runs the script on the host: initialize, the notification, one real tool call, then a re-measure', async () => {
    // The test router stands in for llama-server only; the broker, its tools and the script are the real ones.
    const bodies: { messages: { role: string; content: string }[] }[] = [];
    const router = http.createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => { data += chunk; });
      req.on('end', () => {
        if (!req.url?.endsWith('/chat/completions')) {
          res.writeHead(404).end();
          return;
        }
        bodies.push(JSON.parse(data));
        const message = bodies.length === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'list_recipes', arguments: '{}' } }] }
          : { role: 'assistant', content: 'I looked at the recipes.' };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens_details: { cached_tokens: 40 } } }));
      });
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', () => resolve()));
    closers.push(() => new Promise<void>((resolve) => router.close(() => resolve())));
    const port = (router.address() as AddressInfo).port;
    const settings = { ...loadSettings(), routerPort: port, routerBase: `http://127.0.0.1:${port}` };
    const report: GateReport = {
      recipe: 'gemma-4-26b-a4b-fast', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', pass: false,
      gates: [{ id: 'chat', status: 'fail', measured: {}, threshold: {}, detail: 'Chat failed: empty answer.', durationMs: 0 }],
    };
    const logs: string[] = [];
    const result = await runAgentAttempt(settings, { log: (line) => logs.push(line) }, {
      recipe: 'gemma-4-26b-a4b-fast', builderModel: 'lfm3-1.7b-fast', report, timeoutMs: 20_000, budgetGB: null, unsandboxed: true,
    });
    expect(result.summary).toBe('I looked at the recipes.');
    expect(result.toolCalls).toBe(1);
    expect(result.outcome).toBe('acted');
    expect(bodies).toHaveLength(2);
    const tool = bodies[1]!.messages.at(-1)!;
    expect(tool.role).toBe('tool');
    expect(tool.content).not.toContain('tool error');
    expect(tool.content).toContain('gemma-4-26b-a4b-fast');
    expect(logs).toContain('builder model cache: reused 40 prompt tokens on turn 2.');
  });
});
