import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recipeFilesPresent, reportFileName, type AgentRequest, type LoopDeps, type ToolResult } from '../src/loop/deps.js';
import { builderDiskProblem, builderFitProblem, bytesToDownload, gatesBeforeCopilot, runBuild, type RunOptions } from '../src/loop/run.js';
import { UNSUPPORTED_AGENT_SUMMARY } from '../src/mxc/decision.js';
import { loadSettings, type Settings } from '../src/settings.js';
import type { BuildEvent, GateId, GateReport, PcInfo } from '../src/types.js';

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

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function gate(pass: boolean, id: GateId = 'speed'): GateReport {
  return {
    recipe: 'gemma-4-26b-a4b-fast',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    pass,
    gates: [
      {
        id,
        status: pass ? 'pass' : 'fail',
        measured: {},
        threshold: {},
        detail: pass ? 'passed' : 'failed',
        durationMs: 0,
      },
    ],
  };
}

const mainGateList = gatesBeforeCopilot('gemma-4-26b-a4b-fast', loadSettings().repoRoot).join(',');

function options(extra: Partial<RunOptions> = {}): RunOptions {
  return {
    recipe: 'gemma-4-26b-a4b-fast',
    model: 'any-model',
    maxAttempts: 5,
    timeBudgetMin: 90,
    registerCopilot: true,
    dryRun: false,
    localAgent: false,
    ...extra,
  };
}

interface Harness {
  deps: LoopDeps;
  events: BuildEvent[];
  logs: string[];
  order: string[];
  agentRequests: AgentRequest[];
  reports: GateReport[];
  clock: { now: number };
}

function harness(reports: GateReport[], filesPresent = true): Harness {
  const events: BuildEvent[] = [];
  const logs: string[] = [];
  const order: string[] = [];
  const agentRequests: AgentRequest[] = [];
  const queue = [...reports];
  const clock = { now: 1_000 };
  const ok = async (detail: string): Promise<ToolResult> => ({ ok: true, detail });
  const deps: LoopDeps = {
    settings: loadSettings(),
    now: () => clock.now,
    checkPc: async () => {
      order.push('check_pc');
      return pc;
    },
    filesPresent: async () => {
      order.push('files');
      return filesPresent;
    },
    downloadRecipe: async (recipe) => {
      order.push(`download:${recipe}`);
      return ok('downloaded');
    },
    startRouter: async () => {
      order.push('start_router');
      return ok('router up');
    },
    registerCopilot: async (recipe) => {
      order.push(`register:${recipe}`);
      return ok('registered');
    },
    runGates: async (recipe, opts) => {
      order.push(`gates:${recipe}:${opts?.gates?.join(',') ?? 'all'}`);
      const next = queue.shift();
      if (!next) throw new Error('test ran out of gate reports');
      if (opts?.onGate) {
        next.gates.forEach((g, index) => {
          opts.onGate?.({ id: g.id, status: 'start', index, total: next.gates.length });
          opts.onGate?.({ id: g.id, status: g.status, index, total: next.gates.length, durationMs: g.durationMs, detail: g.detail });
        });
      }
      return next;
    },
    rollback: () => {
      order.push('rollback');
      return 3;
    },
    runAgent: async (request) => {
      order.push(`agent:${request.model}`);
      agentRequests.push(request);
      return {
        commandLine: 'copilot',
        args: [],
        exitCode: 0,
        timedOut: false,
        toolCalls: 1,
        summary: 'changed one preset',
      };
    },
    writeReport: (_report, atIso) => `reports/${reportFileName('gemma-4-26b-a4b-fast', atIso)}`,
  };
  return { deps, events, logs, order, agentRequests, reports: queue, clock };
}

async function run(h: Harness, opts: RunOptions = options()) {
  const done = await runBuild(opts, h.deps, {
    emit: (event) => h.events.push(event),
    log: (line) => h.logs.push(line),
  });
  return done;
}

describe('runBuild', () => {
  it('passes on the first measurement, then registers and runs the copilot gate', async () => {
    const h = harness([gate(true, 'chat'), gate(true, 'copilot')]);
    const done = await run(h);
    expect(done.pass).toBe(true);
    expect(done.report?.pass).toBe(true);
    expect(mainGateList).not.toContain('copilot');
    expect(h.order).toEqual([
      'check_pc',
      'files',
      'start_router',
      `gates:gemma-4-26b-a4b-fast:${mainGateList}`,
      'register:gemma-4-26b-a4b-fast',
      'gates:gemma-4-26b-a4b-fast:copilot',
    ]);
    expect(h.agentRequests).toHaveLength(0);
    expect(h.events.some((event) => event.type === 'rollback')).toBe(false);
    expect(h.events.some((event) => event.type === 'agent')).toBe(false);
    expect(h.logs.some((line) => line.startsWith('report: reports/'))).toBe(true);
  });

  it('skips the copilot gate when registration is off and runs it only after register_copilot', async () => {
    const skipped = harness([]);
    skipped.deps.runGates = async (recipe, opts) => {
      const ids = opts?.gates ?? [];
      skipped.order.push(`gates:${recipe}:${ids.join(',') || 'all'}`);
      if (ids.includes('copilot') || ids.length === 0) return gate(false, 'copilot');
      return gate(true, 'chat');
    };
    const without = await run(skipped, options({ registerCopilot: false }));
    expect(without.pass).toBe(true);
    expect(without.summary).toMatch(/Gates passed/);
    expect(skipped.order.filter((step) => step.startsWith('gates:'))).toEqual([
      `gates:gemma-4-26b-a4b-fast:${mainGateList}`,
    ]);
    expect(skipped.order).not.toContain('register:gemma-4-26b-a4b-fast');
    expect(skipped.agentRequests).toHaveLength(0);
    expect(skipped.events.some((event) => event.type === 'rollback')).toBe(false);

    const registered = harness([]);
    registered.deps.runGates = async (recipe, opts) => {
      const ids = opts?.gates ?? [];
      registered.order.push(`gates:${recipe}:${ids.join(',') || 'all'}`);
      if (ids.length === 1 && ids[0] === 'copilot') return gate(true, 'copilot');
      if (ids.includes('copilot') || ids.length === 0) return gate(false, 'copilot');
      return gate(true, 'chat');
    };
    const withRegister = await run(registered);
    expect(withRegister.pass).toBe(true);
    expect(registered.order).toEqual([
      'check_pc',
      'files',
      'start_router',
      `gates:gemma-4-26b-a4b-fast:${mainGateList}`,
      'register:gemma-4-26b-a4b-fast',
      'gates:gemma-4-26b-a4b-fast:copilot',
    ]);
    expect(registered.agentRequests).toHaveLength(0);
  });

  it('calls Copilot on a failure and accepts the harness measurement on attempt 2', async () => {
    const h = harness([
      gate(false),
      gate(false),
      gate(true, 'speed'),
      gate(true, 'copilot'),
    ]);
    const done = await run(h, options({ maxAttempts: 5 }));
    expect(done.pass).toBe(true);
    expect(h.agentRequests).toHaveLength(2);
    expect(h.agentRequests[0]?.report.pass).toBe(false);
    expect(h.agentRequests[0]?.localAgent).toBe(false);
    expect(h.agentRequests[0]?.model).toBe('any-model');
    expect(h.order.filter((step) => step.startsWith('agent:'))).toEqual(['agent:any-model', 'agent:any-model']);
    expect(h.order.filter((step) => step.startsWith('gates:'))).toHaveLength(4);
    expect(h.events.some((event) => event.type === 'rollback')).toBe(false);
    const agents = h.events.filter((event) => event.type === 'agent' && event.status === 'done');
    expect(agents).toHaveLength(2);
  });

  it('rolls back and reports pass false when Copilot never fixes the gates', async () => {
    const h = harness([gate(false), gate(false), gate(false)]);
    const done = await run(h, options({ maxAttempts: 2 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toBe('Gates still fail after 2 Copilot attempts');
    expect(done.report?.pass).toBe(false);
    expect(h.agentRequests).toHaveLength(2);
    expect(h.order.filter((step) => step.startsWith('gates:'))).toHaveLength(3);
    expect(h.order).not.toContain('register:gemma-4-26b-a4b-fast');
    const rollback = h.events.find((event) => event.type === 'rollback');
    expect(rollback).toMatchObject({ type: 'rollback', reverted: 3 });
    expect(h.events.at(-1)).toMatchObject({ type: 'done', pass: false });
  });

  it('does not start Copilot when the time budget is already gone after the first failure', async () => {
    const h = harness([gate(false)]);
    h.deps.runGates = async () => {
      h.order.push('gates');
      h.clock.now = 1_000 + 60_000;
      return gate(false);
    };
    const done = await run(h, options({ timeBudgetMin: 1, maxAttempts: 5 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toBe('Time budget ran out before the next Copilot attempt');
    expect(h.agentRequests).toHaveLength(0);
    expect(h.events.some((event) => event.type === 'rollback')).toBe(true);
    expect(h.order).not.toContain('register:gemma-4-26b-a4b-fast');
  });

  it('gives the agent only the time still left in the budget', async () => {
    const h = harness([gate(false), gate(true), gate(true, 'copilot')]);
    h.deps.runGates = async (recipe, opts) => {
      h.order.push(`gates:${recipe}:${opts?.gates?.join(',') ?? 'all'}`);
      const next = h.reports.shift();
      if (!next) throw new Error('test ran out of gate reports');
      if (!next.pass) h.clock.now = 1_000 + 45_000;
      return next;
    };
    const done = await run(h, options({ timeBudgetMin: 1, maxAttempts: 5 }));
    expect(done.pass).toBe(true);
    expect(h.agentRequests).toHaveLength(1);
    expect(h.agentRequests[0]?.timeoutMs).toBe(15_000);
  });

  it('does not start another attempt when the clock jumps past the budget', async () => {
    const h = harness([gate(false), gate(false)]);
    h.deps.runAgent = async (request) => {
      h.order.push(`agent:${request.model}`);
      h.agentRequests.push(request);
      h.clock.now = 1_000 + 60_000;
      return {
        commandLine: 'copilot',
        args: [],
        exitCode: 0,
        timedOut: false,
        toolCalls: 1,
        summary: 'changed one preset',
      };
    };
    const done = await run(h, options({ timeBudgetMin: 1, maxAttempts: 5, registerCopilot: false }));
    expect(h.agentRequests).toHaveLength(1);
    expect(h.agentRequests[0]?.timeoutMs).toBe(60_000);
    expect(done.pass).toBe(false);
    expect(done.summary).toBe('Time budget ran out before the next Copilot attempt');
  });

  it('writes a report when the run crashes before any measurement', async () => {
    const h = harness([]);
    const written: GateReport[] = [];
    h.deps.checkPc = async () => {
      throw new Error('not arm64');
    };
    h.deps.writeReport = (report) => {
      written.push(report);
      return 'reports/crash.json';
    };
    const fail = await run(h);
    expect(fail.pass).toBe(false);
    expect(fail.report).toBeNull();
    expect(written).toHaveLength(1);
    expect(written[0]?.pass).toBe(false);
    expect(written[0]?.gates).toEqual([]);
    expect(written[0]?.recipe).toBe('gemma-4-26b-a4b-fast');
    expect(h.logs.some((line) => line.startsWith('report:'))).toBe(true);
  });

  it('does not roll back a passing run when the report file cannot be written', async () => {
    const h = harness([gate(true, 'chat'), gate(true, 'copilot')]);
    h.deps.writeReport = () => {
      throw new Error('disk full');
    };
    const done = await run(h);
    expect(done.pass).toBe(true);
    expect(h.order).not.toContain('rollback');
    expect(h.logs.some((line) => line.includes('disk full'))).toBe(true);
  });

  it('downloads when a catalog file is missing, and does not call Copilot when check_pc fails', async () => {
    const downloaded = harness([gate(true, 'files'), gate(true, 'copilot')], false);
    const downDone = await run(downloaded, options({ registerCopilot: false }));
    expect(downDone.pass).toBe(true);
    expect(downloaded.order).toContain('download:gemma-4-26b-a4b-fast');
    expect(downloaded.order).not.toContain('register:gemma-4-26b-a4b-fast');

    const broken = harness([]);
    broken.deps.checkPc = async () => {
      throw new Error('not arm64');
    };
    const fail = await run(broken);
    expect(fail.pass).toBe(false);
    expect(fail.summary).toBe('not arm64');
    expect(fail.report).toBeNull();
    expect(broken.agentRequests).toHaveLength(0);
    expect(broken.order).not.toContain('gates');
    expect(broken.events.some((event) => event.type === 'rollback')).toBe(true);
  });

  it('hands a failed download to Copilot instead of ending the build, and passes when the agent fixes it', async () => {
    const h = harness([gate(true), gate(true, 'copilot')], false);
    h.deps.downloadRecipe = async () => {
      h.order.push('download');
      return { ok: false, detail: 'Hugging Face answered HTTP 401 for ggml-org/X-old/x.gguf. The publisher moved or removed this file' };
    };
    const done = await run(h, options({ maxAttempts: 2 }));
    expect(done.pass).toBe(true);
    expect(h.order.slice(0, 4)).toEqual(['check_pc', 'files', 'download', 'agent:any-model']);
    expect(h.order).not.toContain('start_router');
    const sent = h.agentRequests[0].report;
    expect(sent.gates[0].id).toBe('files');
    expect(sent.gates[0].detail).toMatch(/^download_recipe failed: Hugging Face answered HTTP 401/);
    expect(h.events.some((event) => event.type === 'gates' && event.report === sent)).toBe(true);
  });

  it('hands a failed router start to Copilot', async () => {
    const h = harness([gate(true), gate(true, 'copilot')]);
    h.deps.startRouter = async () => {
      h.order.push('start_router');
      return { ok: false, detail: 'The router did not start.' };
    };
    const done = await run(h, options({ maxAttempts: 1 }));
    expect(done.pass).toBe(true);
    expect(h.agentRequests[0].report.gates[0]).toMatchObject({ id: 'router', status: 'fail', detail: 'start_router failed: The router did not start.' });
  });

  it('keeps the download error in the summary when no agent attempt can run', async () => {
    const h = harness([], false);
    h.deps.downloadRecipe = async () => ({ ok: false, detail: 'no data arrived in 10 tries in a row' });
    const done = await run(h, options({ maxAttempts: 0 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toBe('download_recipe failed: no data arrived in 10 tries in a row No Copilot attempts were allowed');
    expect(h.order).toContain('rollback');
  });

  it('deploys by script: every step, registration, and no model asked', async () => {
    const h = harness([gate(true), gate(true, 'copilot')], false);
    const done = await run(h, options({ script: true, model: '', maxAttempts: 0 }));
    expect(done.pass).toBe(true);
    expect(h.order).toEqual([
      'check_pc', 'files', 'download:gemma-4-26b-a4b-fast', 'start_router',
      `gates:gemma-4-26b-a4b-fast:${mainGateList}`, 'register:gemma-4-26b-a4b-fast', 'gates:gemma-4-26b-a4b-fast:copilot',
    ]);
    expect(h.agentRequests).toEqual([]);
  });

  it('stops a script deploy at the first failed gate and asks no model', async () => {
    const h = harness([gate(false)]);
    const done = await run(h, options({ script: true, model: '', maxAttempts: 5 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toBe('A script deploy stops at the first failed check. Deploy again with a model on this PC or with Copilot to have it repaired.');
    expect(h.agentRequests).toEqual([]);
    expect(h.order).toContain('rollback');
    expect(h.order.some((step) => step.startsWith('register:'))).toBe(false);
  });

  it('plans a script deploy with no Copilot command', async () => {
    const h = harness([]);
    const done = await run(h, options({ script: true, model: '', maxAttempts: 0, dryRun: true }));
    expect(done.summary).toBe('Dry run: nothing was changed');
    const plan = h.logs.join('\n');
    expect(plan).toContain('script deploy, no AI');
    expect(plan).toContain('No model is asked to repair it');
    expect(plan).toContain('super-ultra-build run --recipe gemma-4-26b-a4b-fast --script --time-budget 90');
    expect(plan).not.toContain('Copilot command');
    expect(h.order).toEqual([]);
  });

  it('emits one gate event per gate start and end, in order, before the gates report', async () => {
    const first = gate(true, 'chat');
    first.gates = [
      { id: 'files', status: 'pass', measured: {}, threshold: {}, detail: 'Files passed.', durationMs: 3 },
      { id: 'load', status: 'pass', measured: {}, threshold: {}, detail: 'Load passed.', durationMs: 9 },
    ];
    const h = harness([first, gate(true, 'copilot')]);
    const done = await run(h, options({ registerCopilot: false }));
    expect(done.pass).toBe(true);
    const gateEvents = h.events.filter((event) => event.type === 'gate');
    expect(gateEvents.map((event) => event.type === 'gate' ? `${event.id}:${event.status}:${event.index}/${event.total}` : '')).toEqual([
      'files:start:0/2', 'files:pass:0/2', 'load:start:1/2', 'load:pass:1/2',
    ]);
    const gateAt = h.events.findIndex((event) => event.type === 'gate');
    const reportAt = h.events.findIndex((event) => event.type === 'gates');
    expect(gateAt).toBeGreaterThanOrEqual(0);
    expect(reportAt).toBeGreaterThan(gateAt);
    for (const event of gateEvents) if (event.type === 'gate') expect(typeof event.at).toBe('string');
  });

  it('downloads a missing builder model when a repair will ask it, and refuses when that download fails', async () => {
    // The download itself is the verify step's job; the loop harness below covers the asking path.
    const { verifyBuilderModel } = await import('../src/local-agent/run.js');
    const settings = loadSettings();
    const passReport: GateReport = {
      recipe: 'lfm3-1.7b-fast', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', pass: true,
      gates: [{ id: 'files', status: 'pass', measured: {}, threshold: {}, detail: 'passed', durationMs: 0 }],
    };
    const baseDeps = {
      settings, now: () => 1000,
      startRouter: async () => ({ ok: true, detail: 'up' }),
      loadModel: async () => ({ ok: true, detail: 'loaded' }),
      getPreset: () => ({ catalog: {}, overrides: {} }),
      setPresetValue: async () => ({ ok: true, detail: 'saved' }),
      checkRecipeFiles: async () => ({ files: [], summary: 'checked' }),
      useRecipeFile: async () => ({ ok: true, detail: 'pinned' }),
      registerCopilot: async () => ({ ok: true, detail: 'registered' }),
      agentDir: () => 'agent',
      mxcSupported: () => true,
    };
    const present = new Set<string>();
    const downloads: string[] = [];
    const okResult = await verifyBuilderModel({
      ...baseDeps,
      filesPresent: async (recipe: string) => present.has(recipe),
      downloadRecipe: async (recipe: string) => { downloads.push(recipe); present.add(recipe); return { ok: true, detail: 'downloaded' }; },
    }, { log: () => undefined }, 'gemma-4-26b-a4b-fast', 'lfm3-1.7b-fast', async () => passReport);
    expect(okResult.ok).toBe(true);
    expect(downloads).toEqual(['lfm3-1.7b-fast']);

    const failResult = await verifyBuilderModel({
      ...baseDeps,
      filesPresent: async () => false,
      downloadRecipe: async () => ({ ok: false, detail: 'no data arrived' }),
    }, { log: () => undefined }, 'gemma-4-26b-a4b-fast', 'lfm3-1.7b-fast', async () => passReport);
    expect(failResult.ok).toBe(false);
    expect(failResult.summary).toContain('lfm3-1.7b-fast could not be downloaded');
    expect(failResult.summary).toContain('no data arrived');
  });

  it('refuses in the loop when the builder download fails before asking it', async () => {
    const failing = gate(false, 'load');
    failing.gates[0].detail = 'Load failed: gemma-4-26b-a4b-fast state is failed (out of memory, cudaMalloc failed).';
    const h = harness([failing], true);
    const present = new Set<string>(['gemma-4-26b-a4b-fast']);
    h.deps.filesPresent = async (recipe) => present.has(recipe);
    h.deps.downloadRecipe = async (recipe) => {
      h.order.push(`download:${recipe}`);
      return { ok: false, detail: 'no data arrived' };
    };
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', maxAttempts: 1 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toContain('lfm3-1.7b-fast could not be downloaded');
    expect(done.summary).toContain('no data arrived');
    expect(h.events.some((event) => event.type === 'progress' && event.scope === 'download')).toBe(true);
  });

  it('refuses a builder model that does not fit this PC without downloading it', async () => {
    const failing = gate(false, 'load');
    failing.gates[0].detail = 'Load failed: gemma-4-26b-a4b-fast state is failed (out of memory, cudaMalloc failed).';
    const h = harness([failing], true);
    h.deps.checkPc = async () => {
      h.order.push('check_pc');
      return { ...pc, modelBudgetGB: 5 };
    };
    h.deps.filesPresent = async () => true;
    h.deps.downloadRecipe = async (recipe) => {
      h.order.push(`download:${recipe}`);
      return { ok: true, detail: 'downloaded' };
    };
    const refused = await run(h, options({ registerCopilot: false, recipe: 'lfm3-1.7b-fast', builderModel: 'gemma-4-26b-a4b-fast', model: 'gemma-4-26b-a4b-fast', maxAttempts: 1 }));
    expect(refused.pass).toBe(false);
    expect(refused.summary).toContain('does not fit this PC');
    expect(h.order).not.toContain('download:gemma-4-26b-a4b-fast');
  });

  it('accepts a builder that fits this PC only at a smaller context, as the recommendation does', () => {
    const settings = loadSettings();
    // A 32 GB Surface: about 21 GB per model (20.6 by the formula). The 32 GB edition needs 24.4 GB at its catalog
    // context and fits at 64K or 128K, which the router's presets pick on that PC.
    expect(builderFitProblem('ornith-1.5-35b-32gb', 21, settings)).toBeNull();
    expect(builderFitProblem('ornith-1.5-35b-32gb', 20.6, settings)).toBeNull();
    expect(builderFitProblem('kat-coder-v2.5-dev-32gb', 21, settings)).toBeNull();
    expect(builderFitProblem('ornith-1.5-35b-32gb', 5, settings)).toContain('does not fit this PC');
  });

  /** A failed load, a builder model that is not on this PC, and the models folder in a fresh temp dir. */
  function builderMissing(reports: GateReport[]): { h: Harness; present: Set<string> } {
    const failing = gate(false, 'load');
    failing.gates[0].detail = 'Load failed: gemma-4-26b-a4b-fast state is failed (out of memory, cudaMalloc failed).';
    const h = harness([failing, ...reports], true);
    const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-'));
    dirs.push(modelsDir);
    h.deps.settings = { ...loadSettings(), modelsDir };
    const present = new Set<string>(['gemma-4-26b-a4b-fast']);
    h.deps.filesPresent = async (recipe) => present.has(recipe);
    h.deps.downloadRecipe = async (recipe) => {
      h.order.push(`download:${recipe}`);
      present.add(recipe);
      return { ok: true, detail: 'downloaded' };
    };
    return { h, present };
  }

  it('refuses on a host that cannot sandbox the builder before downloading anything', async () => {
    const { h } = builderMissing([]);
    h.deps.mxcSupported = () => false;
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', maxAttempts: 1 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toContain(UNSUPPORTED_AGENT_SUMMARY);
    expect(h.order).not.toContain('download:lfm3-1.7b-fast');
  });

  it('refuses when the models drive cannot hold the builder download, before downloading it', async () => {
    const { h } = builderMissing([]);
    h.deps.freeDiskGB = () => 1;
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', maxAttempts: 1 }));
    expect(done.pass).toBe(false);
    expect(done.summary).toContain('only 1 GB is free');
    expect(h.order).not.toContain('download:lfm3-1.7b-fast');
    expect(builderDiskProblem('x', 100, 10 * 1024 ** 3)).toBeNull();
    expect(builderDiskProblem('x', 12, 10 * 1024 ** 3)).toContain('needs 10 GB more');
    expect(builderDiskProblem('x', null, 10 * 1024 ** 3)).toBeNull();
  });

  it('shows the builder download as its own step, not as the recipe download', async () => {
    const { h } = builderMissing([gate(true, 'chat')]);
    h.deps.downloadRecipe = async (recipe) => {
      h.order.push(`download:${recipe}`);
      return { ok: false, detail: 'no data arrived' };
    };
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', maxAttempts: 1 }));
    expect(done.pass).toBe(false);
    const steps = h.events.flatMap((event) => (event.type === 'step' ? [`${event.step}:${event.status}`] : []));
    expect(steps).toContain('download_builder:start');
    expect(steps).toContain('download_builder:fail');
    expect(steps.some((s) => s.startsWith('download_recipe'))).toBe(false);
  });

  it('gives the repair only the time the builder download left', async () => {
    const { h } = builderMissing([gate(true, 'chat')]);
    h.deps.downloadRecipe = async (recipe) => {
      h.order.push(`download:${recipe}`);
      h.clock.now += 2 * 60_000; // the download took longer than the whole 1-minute budget
      return { ok: true, detail: 'downloaded' };
    };
    h.deps.filesPresent = async (recipe) => recipe === 'gemma-4-26b-a4b-fast' || h.order.includes(`download:${recipe}`);
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', maxAttempts: 1, timeBudgetMin: 1 }));
    expect(done.pass).toBe(false);
    expect(h.order).toContain('download:lfm3-1.7b-fast');
    expect(done.summary).toContain('Time budget ran out while the builder model was downloaded');
    expect(h.events.some((event) => event.type === 'agent' && event.status === 'error' && /while the builder model was downloaded/.test(event.summary ?? ''))).toBe(true);
  });

  it('downloads no builder model when the checks pass', async () => {
    const h = harness([gate(true)], true);
    h.deps.filesPresent = async (recipe) => recipe === 'gemma-4-26b-a4b-fast';
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', maxAttempts: 3 }));
    expect(done.pass).toBe(true);
    expect(h.order.some((step) => step.startsWith('download:'))).toBe(false);
  });

  it('downloads no builder model when a known automatic fix repairs the failure', async () => {
    const stale = gate(false, 'router');
    stale.gates[0].detail = 'Router failed: the running router has an older copy of the presets file.';
    const h = harness([stale, gate(true)], true);
    h.deps.filesPresent = async (recipe) => recipe === 'gemma-4-26b-a4b-fast';
    h.deps.getPreset = () => ({ catalog: {}, overrides: {} });
    h.deps.loadModel = async () => ({ ok: true, detail: 'loaded' });
    const done = await run(h, options({ registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', builderMode: 'guided', maxAttempts: 2 }));
    expect(done.pass).toBe(true);
    expect(h.order.filter((step) => step === 'start_router').length).toBeGreaterThanOrEqual(2);
    expect(h.order.some((step) => step.startsWith('download:'))).toBe(false);
  });

  it('passes localAgent through to the Copilot request', async () => {
    const h = harness([gate(false), gate(true), gate(true, 'copilot')]);
    await run(h, options({ model: 'gemma-4-26b-a4b-fast', localAgent: true, maxAttempts: 1 }));
    expect(h.agentRequests[0]?.localAgent).toBe(true);
    expect(h.agentRequests[0]?.model).toBe('gemma-4-26b-a4b-fast');
  });

  it('prints the plan and the Copilot command on a dry run without calling tools', async () => {
    const h = harness([]);
    h.deps.checkPc = async () => {
      throw new Error('dry run called a tool');
    };
    const done = await run(h, options({ dryRun: true }));
    expect(done.pass).toBe(false);
    expect(done.summary).toBe('Dry run: nothing was changed');
    expect(done.report).toBeNull();
    const text = h.logs.join('\n');
    expect(text).toContain('Plan for gemma-4-26b-a4b-fast');
    expect(text).toContain('Copilot command:');
    expect(text).toContain('--additional-mcp-config @mcp-config.json');
    expect(text).toContain('--disable-builtin-mcps');
    expect(text).toContain('mcp:super-ultra-builder-run_gates');
    expect(text).toContain('--allow-tool super-ultra-builder');
    expect(text).toContain('--deny-tool shell,write,read,url,memory');
    expect(text).toContain('--output-format json');
    expect(text).toContain('Dry run: nothing was changed.');
    const step = h.events.find((event) => event.type === 'step');
    expect(step).toMatchObject({ step: 'dry-run', status: 'ok' });
    if (step?.type === 'step') expect(step.detail).toContain('copilot -C');
    expect(h.order).toEqual([]);
  }, 30_000);

  it('measures again after an agent-mode attempt that called tools and then stopped talking', async () => {
    // The test router stands in for llama-server; the agent script, the broker and its list_recipes tool are real.
    let chats = 0;
    const router = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (!req.url?.endsWith('/chat/completions')) {
          res.writeHead(404).end();
          return;
        }
        chats += 1;
        const message = chats === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'list_recipes', arguments: '{}' } }] }
          : { role: 'assistant', content: 'Looked at the recipes; measure again.' };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }));
      });
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', () => resolve()));
    try {
      const port = (router.address() as AddressInfo).port;
      // A failure with no menu fix, so the loop asks no guided question before the agent attempt.
      const failing = gate(false, 'quality');
      failing.gates[0].detail = 'Quality failed: get_weather was not called for Lisbon.';
      const h = harness([failing, gate(true, 'chat')], true);
      h.deps.settings = { ...loadSettings(), routerPort: port, routerBase: `http://127.0.0.1:${port}` };
      h.deps.mxcSupported = () => false;
      const done = await run(h, options({
        registerCopilot: false, builderModel: 'lfm3-1.7b-fast', model: 'lfm3-1.7b-fast', builderMode: 'agent', allowUnsandboxed: true, maxAttempts: 2,
      }));
      expect(chats).toBe(2);
      expect(h.events.find((event) => event.type === 'agent' && event.status !== 'start')).toMatchObject({ status: 'done', toolCalls: 1 });
      expect(h.order.filter((step) => step.startsWith('gates:'))).toHaveLength(2);
      expect(done.pass).toBe(true);
    } finally {
      await new Promise<void>((resolve) => router.close(() => resolve()));
    }
  });
});

describe('recipe files and report names', () => {
  it('requires every catalog file to exist at the catalog size', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'super-ultra-files-'));
    dirs.push(root);
    const models = path.join(root, 'models');
    fs.mkdirSync(models);
    const catalog = {
      defaults: {},
      recipes: [
        {
          id: 'fixture-recipe',
          title: 'Fixture',
          family: 'fixture',
          summary: 'temp catalog for the size check',
          memoryGB: 1,
          files: [
            { role: 'model', repo: 'local', path: 'a.bin', saveAs: 'a.bin', size: 4, sha256: 'ab' },
          ],
          preset: {},
          copilot: { name: 'Fixture', vision: false, maxPromptTokens: 8 },
        },
      ],
    };
    const catalogPath = path.join(root, 'catalog.json');
    fs.writeFileSync(catalogPath, JSON.stringify(catalog));
    const settings = {
      ...loadSettings(),
      modelsDir: models,
      catalogPath,
    } satisfies Settings;
    expect(recipeFilesPresent('fixture-recipe', settings)).toBe(false);
    fs.writeFileSync(path.join(models, 'a.bin'), 'abcd');
    expect(recipeFilesPresent('fixture-recipe', settings)).toBe(true);
    fs.writeFileSync(path.join(models, 'a.bin'), 'abcde');
    expect(recipeFilesPresent('fixture-recipe', settings)).toBe(false);
  });

  /** A one-file temp catalog and models folder, so byte counts come from real files of a known size. */
  function fixture(size: number): { settings: Settings; models: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'super-ultra-bytes-'));
    dirs.push(root);
    const models = path.join(root, 'models');
    fs.mkdirSync(models);
    const catalogPath = path.join(root, 'catalog.json');
    fs.writeFileSync(catalogPath, JSON.stringify({
      defaults: {},
      recipes: [{
        id: 'fixture-recipe', title: 'Fixture', family: 'fixture', summary: 'temp catalog for byte counts', memoryGB: 1,
        files: [{ role: 'model', repo: 'local', path: 'a.bin', saveAs: 'a.bin', size, sha256: 'ab' }],
        preset: {}, copilot: { name: 'Fixture', vision: false, maxPromptTokens: 8 },
      }],
    }));
    return { settings: { ...loadSettings(), modelsDir: models, catalogPath }, models };
  }

  it('counts a full file only at the catalog size, as the downloader and recipeFilesPresent do', () => {
    const { settings, models } = fixture(4);
    const full = path.join(models, 'a.bin');
    expect(bytesToDownload('fixture-recipe', settings)).toBe(4);
    fs.writeFileSync(full, 'abcd');
    expect(bytesToDownload('fixture-recipe', settings)).toBe(0);
    // Oversized: Get-Model.ps1 downloads it again, so none of it counts.
    fs.writeFileSync(full, 'abcde');
    expect(recipeFilesPresent('fixture-recipe', settings)).toBe(false);
    expect(bytesToDownload('fixture-recipe', settings)).toBe(4);
    // ...and the .part it resumes is what counts.
    fs.writeFileSync(`${full}.part`, 'ab');
    expect(bytesToDownload('fixture-recipe', settings)).toBe(2);
    // An oversized .part is discarded by the downloader.
    fs.rmSync(full);
    fs.writeFileSync(`${full}.part`, 'abcdef');
    expect(bytesToDownload('fixture-recipe', settings)).toBe(4);
  });

  it('reports the download speed from what arrives, not from what a resumed download already had', async () => {
    const { settings, models } = fixture(1000);
    const part = path.join(models, 'a.bin.part');
    fs.writeFileSync(part, Buffer.alloc(600));
    const h = harness([gate(true)], false);
    h.deps.settings = settings;
    h.deps.downloadRecipe = async () => {
      fs.appendFileSync(part, Buffer.alloc(100));
      h.clock.now += 1000;
      return { ok: true, detail: 'downloaded' };
    };
    await run(h, options({ recipe: 'fixture-recipe', registerCopilot: false }));
    const progress = h.events.filter((event) => event.type === 'progress' && event.scope === 'download');
    expect(progress[0]).toMatchObject({ done: 600, total: 1000, rate: 0, state: 'downloading' });
    expect(progress.at(-1)).toMatchObject({ done: 700, total: 1000, rate: 100, state: 'done' });
  });

  it('names the report from the recipe and the measurement time', () => {
    expect(reportFileName('gemma-4-26b-a4b-fast', '2026-01-01T00:00:00.000Z')).toBe(
      'gemma-4-26b-a4b-fast-2026-01-01T00-00-00-000Z.json',
    );
  });
});
