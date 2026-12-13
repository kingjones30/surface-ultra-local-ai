import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { runAgentEval, runBuilderEval } from '../src/local-agent/eval.js';
import { reportFileName, type LoopDeps, type ToolResult } from '../src/loop/deps.js';
import { runBuild, resolveBuilderMode, type RunOptions } from '../src/loop/run.js';
import { loadSettings } from '../src/settings.js';
import type { BuildEvent, GateReport, PcInfo } from '../src/types.js';

const pc: PcInfo = {
  arm64: true,
  gpu: null,
  driver: null,
  gpuMemoryMiB: null,
  memoryGB: null,
  freeDiskGB: null,
  modelBudgetGB: null,
  enginePath: 'C:\\engine\\llama-server.exe',
  engineFound: true,
  engineVersion: '1.1.0-dev (build 12974, commit 72a780e)',
  engineProblem: null,
};

function gate(pass: boolean, id: string, detail: string, recipe = 'gemma-4-26b-a4b-fast'): GateReport {
  const at = '2026-01-01T00:00:00.000Z';
  return {
    recipe,
    startedAt: at,
    finishedAt: at,
    pass,
    gates: [{ id: id as GateReport['gates'][number]['id'], status: pass ? 'pass' : 'fail', measured: {}, threshold: {}, detail, durationMs: 0 }],
  };
}

const OK = async (detail: string): Promise<ToolResult> => ({ ok: true, detail });

interface LocalHarness {
  deps: LoopDeps;
  events: BuildEvent[];
  logs: string[];
  calls: string[];
  presets: { recipe: string; key: string; value: unknown }[];
  clock: { now: number };
}

function localHarness(queue: GateReport[], opts: { filesPresent?: boolean; presetCalls?: boolean } = {}): LocalHarness {
  const events: BuildEvent[] = [];
  const logs: string[] = [];
  const calls: string[] = [];
  const presets: { recipe: string; key: string; value: unknown }[] = [];
  const clock = { now: 1_000 };
  const deps: LoopDeps = {
    settings: loadSettings(),
    now: () => clock.now,
    checkPc: async () => pc,
    filesPresent: async () => opts.filesPresent !== false,
    downloadRecipe: async (recipe) => {
      calls.push(`download:${recipe}`);
      return OK('downloaded');
    },
    startRouter: async () => {
      calls.push('start_router');
      return OK('router up');
    },
    loadModel: async (recipe) => {
      calls.push(`load:${recipe}`);
      return { ok: true, detail: `${recipe} loaded` };
    },
    getPreset: () => ({ catalog: { 'ctx-size': 262144, 'spec-draft-n-max': 2, 'ubatch-size': 1024 }, overrides: {} }),
    setPresetValue: async (recipe, key, value) => {
      calls.push(`preset:${String(key)}=${String(value)}`);
      presets.push({ recipe, key: String(key), value });
      return OK('saved');
    },
    checkRecipeFiles: async (recipe) => {
      calls.push(`check:${recipe}`);
      return { files: [], summary: 'checked' };
    },
    useRecipeFile: async (recipe, saveAs) => {
      calls.push(`pin:${saveAs}`);
      return OK('pinned');
    },
    registerCopilot: async () => OK('registered'),
    runGates: async (recipe, runOpts) => {
      calls.push(`gates:${recipe}:${runOpts?.gates?.join(',') ?? 'all'}`);
      const next = queue.shift();
      if (!next) throw new Error('test ran out of gate reports');
      return next;
    },
    rollback: () => 0,
    runAgent: async () => {
      calls.push('copilot-agent');
      throw new Error('the local path must not call Copilot');
    },
    writeReport: (_report, atIso) => `reports/${reportFileName('gemma-4-26b-a4b-fast', atIso)}`,
  };
  return { deps, events, logs, calls, presets, clock };
}

function options(): RunOptions {
  return {
    recipe: 'gemma-4-26b-a4b-fast',
    model: 'lfm3-1.7b-fast',
    builderModel: 'lfm3-1.7b-fast',
    maxAttempts: 3,
    timeBudgetMin: 90,
    registerCopilot: false,
    dryRun: false,
    localAgent: false,
  };
}

describe('runBuild with a builder model', () => {
  it('applies the known single fix without asking any model', async () => {
    const h = localHarness(
      [gate(false, 'files', 'download_recipe failed: Get-Model.ps1 failed. m.gguf: no data arrived in 10 tries in a row.'), gate(true, 'chat', 'passed')],
      { filesPresent: false },
    );
    const done = await runBuild(options(), h.deps, {
      emit: (event) => h.events.push(event),
      log: (line) => h.logs.push(line),
    });
    expect(done.pass).toBe(true);
    // The initial download plus the auto-fix resume; Copilot and the builder model stay out of it.
    expect(h.calls.filter((c) => c.startsWith('download:'))).toHaveLength(2);
    expect(h.calls).not.toContain('copilot-agent');
    expect(h.calls.some((c) => c.startsWith('load:'))).toBe(false);
    // Real byte counts flow as progress events, even when nothing is on disk yet.
    const progress = h.events.filter((event) => event.type === 'progress' && event.scope === 'download');
    expect(progress.length).toBeGreaterThan(0);
    // The counts are read from the models folder on this PC, so a recipe already downloaded
    // here reports its real size; the test must not depend on the folder being empty.
    const first = progress[0] as { done: number; total: number };
    expect(first).toMatchObject({ scope: 'download' });
    expect(typeof first.total).toBe('number');
    expect(first.done).toBeGreaterThanOrEqual(0);
    expect(first.done).toBeLessThanOrEqual(first.total);
  });

  it('stops with the program summary when no fix is safe', async () => {
    const h = localHarness([gate(false, 'quality', 'Quality failed: get_weather was not called for Lisbon.')]);
    const done = await runBuild(options(), h.deps, {
      emit: (event) => h.events.push(event),
      log: (line) => h.logs.push(line),
    });
    expect(done.pass).toBe(false);
    expect(done.summary).toContain('What failed');
    expect(done.summary).toContain('What was tried');
    expect(h.calls.some((c) => c.startsWith('load:'))).toBe(false);
    expect(h.calls).not.toContain('copilot-agent');
  });
});

describe('runBuild local menu round trip (unsandboxed, fake router)', () => {
  let server: http.Server | null = null;
  const bodies: unknown[] = [];

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = null;
    }
    delete process.env.SURFACE_ULTRA_ROUTERPORT;
  });

  async function fakeRouter(answer: string): Promise<number> {
    server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => { data += chunk; });
      req.on('end', () => {
        try { bodies.push(JSON.parse(data)); } catch { /* not JSON */ }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: answer }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 77 } },
          timings: { cache_n: 77 },
        }));
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
    return (server.address() as AddressInfo).port;
  }

  it('asks one menu question and runs the picked fix', async () => {
    const port = await fakeRouter('{"choice": 1, "why": "halve the context"}');
    process.env.SURFACE_ULTRA_ROUTERPORT = String(port);
    const h = localHarness([
      gate(false, 'load', 'Load failed: gemma-4-26b-a4b-fast state is failed (out of memory, cudaMalloc failed).'),
      gate(true, 'chat', 'Chat passed: the completion returned non-empty text.', 'lfm3-1.7b-fast'),
      gate(true, 'chat', 'passed'),
    ]);
    h.deps.settings = loadSettings();
    const done = await runBuild({ ...options(), allowUnsandboxed: true }, h.deps, {
      emit: (event) => h.events.push(event),
      log: (line) => h.logs.push(line),
    });
    expect(done.pass).toBe(true);
    // The builder model loaded, answered, and the loop ran its fix.
    expect(h.calls).toContain('load:lfm3-1.7b-fast');
    expect(h.presets).toEqual([{ recipe: 'gemma-4-26b-a4b-fast', key: 'ctx-size', value: 131072 }]);
    expect(h.calls).toContain('start_router');
    // The menu request was constrained: grammar, temperature 0, short answer.
    expect(bodies.length).toBeGreaterThan(0);
    const last = bodies[bodies.length - 1] as Record<string, unknown>;
    expect(last.temperature).toBe(0);
    expect(last.max_tokens).toBe(200);
    expect(last.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'build_choice',
        strict: true,
        schema: {
          type: 'object',
          properties: { choice: { type: 'integer', minimum: 1, maximum: 4 }, why: { type: 'string', minLength: 1, maxLength: 200 } },
          required: ['choice', 'why'],
          additionalProperties: false,
        },
      },
    });
    // Prompt-cache reuse was logged from the answer.
    expect(h.logs.some((line) => line.includes('builder model cache: reused 77'))).toBe(true);
    // Attempt progress carries k of max and time used/budget.
    const agent = h.events.filter((event) => event.type === 'progress' && event.scope === 'agent');
    expect(agent[0]).toMatchObject({ scope: 'agent', done: 1, total: 3 });
    expect(typeof agent[0]?.budgetMs).toBe('number');
  }, 30_000);

  it('downloads a missing builder model with progress before it asks it', async () => {
    const port = await fakeRouter('{"choice": 1, "why": "halve the context"}');
    process.env.SURFACE_ULTRA_ROUTERPORT = String(port);
    const h = localHarness([
      gate(false, 'load', 'Load failed: gemma-4-26b-a4b-fast state is failed (out of memory, cudaMalloc failed).'),
      gate(true, 'chat', 'Chat passed: the completion returned non-empty text.', 'lfm3-1.7b-fast'),
      gate(true, 'chat', 'passed'),
    ]);
    h.deps.settings = loadSettings();
    const present = new Set<string>(['gemma-4-26b-a4b-fast']);
    h.deps.filesPresent = async (recipe) => present.has(recipe);
    const baseDownload = h.deps.downloadRecipe;
    h.deps.downloadRecipe = async (recipe) => {
      const result = await baseDownload(recipe);
      present.add(recipe);
      return result;
    };
    const done = await runBuild({ ...options(), allowUnsandboxed: true }, h.deps, {
      emit: (event) => h.events.push(event),
      log: (line) => h.logs.push(line),
    });
    expect(done.pass).toBe(true);
    expect(h.calls).toContain('download:lfm3-1.7b-fast');
    expect(h.calls).toContain('load:lfm3-1.7b-fast');
    expect(h.events.some((event) => event.type === 'progress' && event.scope === 'download')).toBe(true);
  }, 30_000);

  it('asks an always-thinking builder model with room for its short think', async () => {
    const port = await fakeRouter('{"choice": 1, "why": "halve the context"}');
    process.env.SURFACE_ULTRA_ROUTERPORT = String(port);
    const h = localHarness([
      gate(false, 'load', 'Load failed: gemma-4-26b-a4b-fast state is failed (out of memory, cudaMalloc failed).'),
      gate(true, 'chat', 'Chat passed: the completion returned non-empty text.', 'lfm3-1.7b-fast'),
      gate(true, 'chat', 'passed'),
    ]);
    h.deps.settings = loadSettings();
    const seenFrom = bodies.length;
    const done = await runBuild({ ...options(), builderModel: 'inkling-2-mini-fast', allowUnsandboxed: true }, h.deps, {
      emit: (event) => h.events.push(event),
      log: (line) => h.logs.push(line),
    });
    expect(done.pass).toBe(true);
    const seen = bodies.slice(seenFrom);
    expect(seen.length).toBeGreaterThan(0);
    for (const body of seen) {
      expect(body).toMatchObject({ temperature: 0, max_tokens: 1024, reasoning_effort: 'minimal' });
      expect((body as { chat_template_kwargs: { enable_thinking: boolean } }).chat_template_kwargs).toEqual({ enable_thinking: true });
      expect('thinking_budget_tokens' in (body as object)).toBe(false);
    }
  }, 30_000);

  it('ends the build when the model picks stop', async () => {
    const port = await fakeRouter('{"choice": 2, "why": "nothing fits"}');
    process.env.SURFACE_ULTRA_ROUTERPORT = String(port);
    const h = localHarness([
      gate(false, 'files', 'download_recipe failed: Get-Model.ps1 failed. m.gguf: Hugging Face answered HTTP 401. The publisher moved or removed this file.'),
      gate(true, 'chat', 'Chat passed.', 'lfm3-1.7b-fast'),
    ]);
    h.deps.settings = loadSettings();
    const done = await runBuild({ ...options(), maxAttempts: 1, allowUnsandboxed: true }, h.deps, {
      emit: (event) => h.events.push(event),
      log: (line) => h.logs.push(line),
    });
    expect(done.pass).toBe(false);
    expect(done.summary).toContain('chose to stop');
    expect(h.presets).toHaveLength(0);
  }, 30_000);
});

describe('builder mode', () => {
  it('resolves auto to the better measured mode, guided when only guided is measured', () => {
    // An agent score flips auto to agent only when it is at least the guided score (bestBuilderMode).
    expect(resolveBuilderMode('gemma-4-26b-a4b-fast', loadSettings())).toBe('guided');
    expect(resolveBuilderMode('no-such-recipe', loadSettings())).toBe('guided');
  });
});

describe('builder-eval', () => {  it('scores the table and a model that always picks the first action', async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: unknown, init: unknown) => {
      bodies.push(JSON.parse(String((init as { body: string }).body)));
      return {
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '{"choice": 1, "why": "matches the failure"}' } }],
          usage: { prompt_tokens_details: { cached_tokens: 10 } },
        }),
      };
    }) as unknown as typeof fetch;
    const summary = await runBuilderEval('lfm3-1.7b-fast', 'gemma-4-26b-a4b-fast', { fetchImpl, routerBase: 'http://127.0.0.1:1' });
    // Menus are deranged, so always answering 1 scores only the single-item menus.
    expect(summary.tableScore).toBe(`${summary.turns.length} of ${summary.turns.length} scenarios`);
    expect(summary.modelScore).toBe(summary.alwaysPick1);
    expect(summary.modelScore).not.toBe(summary.tableScore);
    for (const body of bodies) {
      expect((body as { temperature: number }).temperature).toBe(0);
      expect((body as { response_format: unknown }).response_format).toBeDefined();
      expect((body as { reasoning_effort: string }).reasoning_effort).toBe('none');
    }
  });

  it('marks an answer outside the menu as a miss', async () => {
    const fetchImpl = (async () => ({
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'not json at all' } }] }),
    })) as unknown as typeof fetch;
    const summary = await runBuilderEval('lfm3-1.7b-fast', 'gemma-4-26b-a4b-fast', { fetchImpl, routerBase: 'http://127.0.0.1:1' });
    expect(summary.modelScore).toBe(`0 of ${summary.turns.length} scenarios`);
  });

  it('shapes the guided request from the recipe thinking block', async () => {
    const seen: Record<string, unknown[]> = {};
    const fetchImpl = (async (_url: unknown, init: unknown) => {
      const body = JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;
      (seen[body.model as string] ??= []).push(body);
      return {
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{"choice": 1, "why": "ok"}' } }] }),
      };
    }) as unknown as typeof fetch;
    // A switchable recipe: thinking off, short answer.
    await runBuilderEval('gemma-4-26b-a4b-fast', 'gemma-4-26b-a4b-fast', { fetchImpl, routerBase: 'http://127.0.0.1:1' });
    // An always-thinking recipe: lowest real effort, room for the short think, never a zero budget.
    await runBuilderEval('inkling-2-mini-fast', 'inkling-2-mini-fast', { fetchImpl, routerBase: 'http://127.0.0.1:1' });
    // A budget-method recipe: reasoning stays on, thinking ends at once, no effort level.
    await runBuilderEval('lfm2.5-24b-a2b-thinking', 'lfm2.5-24b-a2b-thinking', { fetchImpl, routerBase: 'http://127.0.0.1:1' });
    for (const body of seen['gemma-4-26b-a4b-fast'] ?? []) {
      expect(body).toMatchObject({ max_tokens: 200, reasoning_effort: 'none' });
      expect((body as { chat_template_kwargs: { enable_thinking: boolean } }).chat_template_kwargs).toEqual({ enable_thinking: false });
      expect('thinking_budget_tokens' in (body as object)).toBe(false);
    }
    expect(seen['gemma-4-26b-a4b-fast']?.length).toBeGreaterThan(0);
    for (const body of seen['inkling-2-mini-fast'] ?? []) {
      expect(body).toMatchObject({ max_tokens: 1024, reasoning_effort: 'minimal' });
      expect((body as { chat_template_kwargs: { enable_thinking: boolean } }).chat_template_kwargs).toEqual({ enable_thinking: true });
      expect('thinking_budget_tokens' in (body as object)).toBe(false);
    }
    expect(seen['inkling-2-mini-fast']?.length).toBeGreaterThan(0);
    for (const body of seen['lfm2.5-24b-a2b-thinking'] ?? []) {
      expect(body).toMatchObject({ max_tokens: 200, thinking_budget_tokens: 0 });
      expect((body as { chat_template_kwargs: { enable_thinking: boolean } }).chat_template_kwargs).toEqual({ enable_thinking: true });
      expect('reasoning_effort' in (body as object)).toBe(false);
    }
    expect(seen['lfm2.5-24b-a2b-thinking']?.length).toBeGreaterThan(0);
  });

  it('posts the real build wire shape on agent turns, with stop and summary per scenario', async () => {
    const posted: Record<string, unknown>[] = [];
    let calls = 0;
    const fetchImpl = (async (url: unknown, init: unknown) => {
      if (String(url).includes('/props')) return { ok: false, status: 404, json: async () => null };
      const body = JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;
      posted.push(body);
      calls += 1;
      const toolCall = calls === 1
        ? { id: 'c1', type: 'function', function: { name: 'check_pc', arguments: '{}' } }
        : { id: `c${calls}`, type: 'function', function: { name: 'run_gates', arguments: '{"recipe":"gemma-4-26b-a4b-fast"}' } };
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '', tool_calls: [toolCall] } }] }),
      };
    }) as unknown as typeof fetch;
    const summary = await runAgentEval('gemma-4-26b-a4b-fast', 'gemma-4-26b-a4b-fast', { fetchImpl, routerBase: 'http://127.0.0.1:1', maxTurns: 3 });
    // Turn 2 carries the assistant tool call and the tool result in the exact
    // shape agentScript.ts posts: no internal {id, name, argsJson}, no name on tool messages.
    const second = posted[1] as { messages: Record<string, unknown>[] };
    expect(second.messages.length).toBeGreaterThanOrEqual(4);
    expect(second.messages[2]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'check_pc', arguments: '{}' } }],
    });
    const toolMsg = second.messages[3] as Record<string, unknown>;
    expect(toolMsg.role).toBe('tool');
    expect(toolMsg.tool_call_id).toBe('c1');
    expect('name' in toolMsg).toBe(false);
    expect(typeof toolMsg.content).toBe('string');
    for (const body of posted) {
      for (const m of (body as { messages: Record<string, unknown>[] }).messages) {
        expect(JSON.stringify(m)).not.toContain('argsJson');
      }
    }
    // Every scenario records why it stopped.
    expect(summary.turns.length).toBeGreaterThan(0);
    for (const turn of summary.turns) {
      expect(typeof turn.stop).toBe('string');
      expect(turn.stop.length).toBeGreaterThan(0);
      expect(typeof turn.summary).toBe('string');
      expect(turn.summary.length).toBeGreaterThan(0);
    }
  });
});
