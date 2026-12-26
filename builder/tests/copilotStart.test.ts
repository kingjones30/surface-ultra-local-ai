import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COPILOT_NOT_FOUND_SUMMARY,
  COPILOT_NOT_SIGNED_IN_SUMMARY,
  COPILOT_TOOLS_UNREACHABLE_SUMMARY,
  copilotStartFailureSummary,
  withToolsReachedCheck,
  type CopilotRunResult,
} from '../src/copilot/driver.js';
import type { LoopDeps } from '../src/loop/deps.js';
import { runBuild } from '../src/loop/run.js';
import { containedCopilotError, findCopilotCli, isCopilotShimDir } from '../src/mxc/runtime.js';
import { loadSettings } from '../src/settings.js';
import type { BuildEvent, GateReport } from '../src/types.js';

// Measured on a Surface: VS Code's shim folder came before the real CLI on PATH, and inside the sandbox the shim printed
// this and exited 1, five attempts in a row, each followed by a full measurement.
const SHIM_TEXT = 'GitHub Copilot CLI was not found. Run copilot in a terminal to install it, or see https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli';

describe('findCopilotCli', () => {
  const local = path.join('C:', 'Users', 'u', 'AppData', 'Local');
  const installed = path.join(local, 'GitHubCopilotCLI', 'copilot.exe');
  const shimDir = path.join(local, 'Programs', 'Microsoft VS Code', 'bin', 'copilot-shim');
  const otherDir = path.join('C:', 'tools');

  it('prefers the installed CLI over anything on PATH', () => {
    const env = { LOCALAPPDATA: local, PATH: [shimDir, otherDir].join(path.delimiter), PATHEXT: '.EXE' };
    expect(findCopilotCli(env, (p) => p === installed || p.startsWith(shimDir))).toBe(installed);
  });

  it("skips VS Code's shim folder on PATH", () => {
    const env = { LOCALAPPDATA: local, PATH: [shimDir, otherDir].join(path.delimiter), PATHEXT: '.EXE' };
    const onPath = path.join(otherDir, 'copilot.EXE');
    expect(findCopilotCli(env, (p) => p.startsWith(shimDir) || p === onPath)).toBe(onPath);
    expect(isCopilotShimDir(`${shimDir}\\`)).toBe(true);
    expect(isCopilotShimDir(otherDir)).toBe(false);
  });

  it('returns null when only the shim exists', () => {
    const env = { LOCALAPPDATA: local, PATH: shimDir, PATHEXT: '.EXE' };
    expect(findCopilotCli(env, (p) => p.startsWith(shimDir))).toBeNull();
  });

  it.runIf(process.platform === 'win32')("never returns npm's copilot.cmd, which spawn cannot start without a shell", () => {
    const npmDir = path.join(local, '..', 'Roaming', 'npm');
    const npmCmd = path.join(npmDir, 'copilot.CMD');
    const realExe = path.join(otherDir, 'copilot.EXE');
    const env = { PATH: [npmDir, otherDir].join(path.delimiter), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    // An .exe later on PATH wins over the .cmd earlier on it.
    expect(findCopilotCli(env, (p) => p === npmCmd || p === realExe)).toBe(realExe);
    // Only the .cmd: not found, so the message sends the user to Essentials.
    expect(findCopilotCli(env, (p) => p === npmCmd)).toBeNull();
  });
});

describe('containedCopilotError', () => {
  it('treats a non-zero exit as an error, so the attempt is not shown as done', () => {
    expect(containedCopilotError({ timedOut: false, exitCode: 0, summary: 'ok' })).toBeUndefined();
    expect(containedCopilotError({ timedOut: false, exitCode: 1, summary: SHIM_TEXT })).toBe(SHIM_TEXT);
    expect(containedCopilotError({ timedOut: false, exitCode: 1, warning: 'refused', summary: 'x' })).toBe('refused');
    expect(containedCopilotError({ timedOut: true, exitCode: null, summary: 'Copilot timed out' })).toBeUndefined();
  });
});

describe('copilotStartFailureSummary', () => {
  it('names a missing CLI and a missing sign-in in plain words', () => {
    expect(copilotStartFailureSummary(SHIM_TEXT)).toBe(COPILOT_NOT_FOUND_SUMMARY);
    expect(copilotStartFailureSummary('copilot was not found on PATH')).toBe(COPILOT_NOT_FOUND_SUMMARY);
    expect(copilotStartFailureSummary('Error: No authentication information found.')).toBe(COPILOT_NOT_SIGNED_IN_SUMMARY);
    expect(copilotStartFailureSummary('HTTP 401 Unauthorized: Bad credentials')).toBe(COPILOT_NOT_SIGNED_IN_SUMMARY);
    // Copilot CLI 1.0.124 in the sandbox with no token (Surface, 2026-12-11): the last three stderr lines.
    expect(copilotStartFailureSummary("Start 'copilot' and run the '/login' command  Set the COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable  Run 'gh auth login' to authenticate with the GitHub CLI")).toBe(COPILOT_NOT_SIGNED_IN_SUMMARY);
  });

  it('leaves other text alone, including numbers that happen to be 401', () => {
    expect(copilotStartFailureSummary('Raised the batch to 401 tokens; speed is 41 t/s')).toBeNull();
    expect(copilotStartFailureSummary('Gates still fail')).toBeNull();
    expect(copilotStartFailureSummary(undefined)).toBeNull();
  });
});

describe('withToolsReachedCheck', () => {
  const ran: CopilotRunResult = { commandLine: 'mxc', args: [], exitCode: 0, timedOut: false, toolCalls: 0, summary: 'Done.' };

  it('marks an attempt whose broker saw no MCP request', () => {
    expect(withToolsReachedCheck(ran, 0).error).toBe(COPILOT_TOOLS_UNREACHABLE_SUMMARY);
    expect(copilotStartFailureSummary(withToolsReachedCheck(ran, 0).error)).toBe(COPILOT_TOOLS_UNREACHABLE_SUMMARY);
  });

  it('leaves alone an attempt that reached the tools, ran out of time, or never started', () => {
    expect(withToolsReachedCheck(ran, 3)).toEqual(ran);
    expect(withToolsReachedCheck({ ...ran, toolCalls: 2 }, 0)).toEqual({ ...ran, toolCalls: 2 });
    expect(withToolsReachedCheck({ ...ran, timedOut: true, exitCode: null }, 0).error).toBeUndefined();
    const notFound = { ...ran, exitCode: null, error: 'copilot was not found on PATH', summary: 'copilot was not found on PATH' };
    expect(withToolsReachedCheck(notFound, 0)).toEqual(notFound);
  });

  it('keeps a sign-in failure as the reason when Copilot also never reached the tools', () => {
    const signedOut = { ...ran, exitCode: 1, error: 'Error: No authentication information found.', summary: 'Error: No authentication information found.' };
    const checked = withToolsReachedCheck(signedOut, 0);
    expect(copilotStartFailureSummary(`${checked.error} ${checked.summary}`)).toBe(COPILOT_NOT_SIGNED_IN_SUMMARY);
  });
});

describe('a slow speed reading', () => {
  const warned: GateReport = {
    recipe: 'gemma-4-26b-a4b-fast',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    pass: true,
    gates: [{ id: 'speed', status: 'warn', measured: {}, threshold: {}, detail: 'Speed is below target: Prose 30 tok/s is 57% below 70.', durationMs: 0 }],
  };

  it('finishes without Copilot attempts and puts the numbers in the summary', async () => {
    const order: string[] = [];
    const strict: boolean[] = [];
    const deps: LoopDeps = {
      settings: loadSettings(),
      now: () => 1_000,
      checkPc: async () => ({ arm64: true, gpu: null, driver: null, gpuMemoryMiB: null, memoryGB: null, freeDiskGB: null, modelBudgetGB: null, enginePath: 'C:\\engine\\llama-server.exe', engineFound: true, engineVersion: 'x', engineProblem: null }),
      filesPresent: async () => true,
      downloadRecipe: async () => ({ ok: true, detail: '' }),
      startRouter: async () => ({ ok: true, detail: '' }),
      registerCopilot: async () => ({ ok: true, detail: '' }),
      runGates: async (_recipe, opts) => { order.push('measure'); strict.push(opts?.strictSpeed === true); return warned; },
      rollback: () => 0,
      runAgent: async () => { order.push('agent'); return { commandLine: 'copilot', args: [], timedOut: false, toolCalls: 0, exitCode: 0, summary: '' }; },
      writeReport: () => 'reports/x.json',
    };
    const done = await runBuild({ recipe: 'gemma-4-26b-a4b-fast', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, registerCopilot: false, dryRun: false, localAgent: false }, deps, { emit: () => undefined, log: () => undefined });
    expect(done.pass).toBe(true);
    expect(order).toEqual(['measure']);
    expect(strict).toEqual([false]);
    expect(done.summary).toMatch(/Prose 30 tok\/s is 57% below 70/);

    // Tune speed: every measurement is strict.
    strict.length = 0;
    await runBuild({ recipe: 'gemma-4-26b-a4b-fast', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, registerCopilot: false, dryRun: false, localAgent: false, tuneSpeed: true }, deps, { emit: () => undefined, log: () => undefined });
    expect(strict).toEqual([true]);
  });
});

describe('repair stops when Copilot cannot start', () => {
  const failed: GateReport = {
    recipe: 'gemma-4-26b-a4b-fast',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    pass: false,
    gates: [{ id: 'speed', status: 'fail', measured: {}, threshold: {}, detail: 'failed', durationMs: 0 }],
  };

  function deps(agent: { error?: string; exitCode: number; summary: string }) {
    const order: string[] = [];
    const value: LoopDeps = {
      settings: loadSettings(),
      now: () => 1_000,
      checkPc: async () => ({ arm64: true, gpu: null, driver: null, gpuMemoryMiB: null, memoryGB: null, freeDiskGB: null, modelBudgetGB: null, enginePath: 'C:\\engine\\llama-server.exe', engineFound: true, engineVersion: 'x', engineProblem: null }),
      filesPresent: async () => true,
      downloadRecipe: async () => ({ ok: true, detail: '' }),
      startRouter: async () => ({ ok: true, detail: '' }),
      registerCopilot: async () => ({ ok: true, detail: '' }),
      runGates: async () => { order.push('measure'); return failed; },
      rollback: () => 0,
      runAgent: async () => { order.push('agent'); return { commandLine: 'copilot', args: [], timedOut: false, toolCalls: 0, ...agent }; },
      writeReport: () => 'reports/x.json',
    };
    return { value, order };
  }

  it('stops after one attempt when the CLI is missing, without measuring again', async () => {
    const d = deps({ exitCode: 1, summary: SHIM_TEXT, error: SHIM_TEXT });
    const events: BuildEvent[] = [];
    const done = await runBuild({ recipe: 'gemma-4-26b-a4b-fast', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, registerCopilot: false, dryRun: false, localAgent: false }, d.value, { emit: (e) => events.push(e), log: () => undefined });
    expect(d.order).toEqual(['measure', 'agent']);
    expect(done.pass).toBe(false);
    expect(done.summary).toBe(COPILOT_NOT_FOUND_SUMMARY);
    expect(events.find((e) => e.type === 'agent' && e.status !== 'start')).toMatchObject({ status: 'error' });
  });

  it('still stops when the error is a sandbox warning and the CLI message is in the summary', async () => {
    const d = deps({ exitCode: 1, summary: SHIM_TEXT, error: 'egress: 1 host did not resolve' });
    const done = await runBuild({ recipe: 'gemma-4-26b-a4b-fast', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, registerCopilot: false, dryRun: false, localAgent: false }, d.value, { emit: () => undefined, log: () => undefined });
    expect(d.order).toEqual(['measure', 'agent']);
    expect(done.summary).toBe(COPILOT_NOT_FOUND_SUMMARY);
  });

  it('stops after one attempt when Copilot never reached the builder tools', async () => {
    // What Copilot CLI 1.0.125 said on the Surface (2026-12-11) when the sandbox proxy refused its MCP request.
    const said = 'I couldn’t set up the recipe because the super-ultra-builder MCP tools aren’t available in this session.';
    const result = withToolsReachedCheck({ commandLine: 'mxc', args: [], exitCode: 0, timedOut: false, toolCalls: 0, summary: said }, 0);
    const d = deps({ exitCode: 0, summary: result.summary, error: result.error });
    const events: BuildEvent[] = [];
    const done = await runBuild({ recipe: 'gemma-4-26b-a4b-fast', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, registerCopilot: false, dryRun: false, localAgent: false }, d.value, { emit: (e) => events.push(e), log: () => undefined });
    expect(d.order).toEqual(['measure', 'agent']);
    expect(done.pass).toBe(false);
    expect(done.summary).toBe(COPILOT_TOOLS_UNREACHABLE_SUMMARY);
    expect(events.find((e) => e.type === 'agent' && e.status !== 'start')).toMatchObject({ status: 'error' });
  });

  it('keeps going when a finished attempt merely mentions 401 or sign-in', async () => {
    const d = deps({ exitCode: 0, summary: 'Set batch 401; the user is not logged in to anything here' });
    await runBuild({ recipe: 'gemma-4-26b-a4b-fast', model: 'auto', maxAttempts: 2, timeBudgetMin: 90, registerCopilot: false, dryRun: false, localAgent: false }, d.value, { emit: () => undefined, log: () => undefined });
    expect(d.order).toEqual(['measure', 'agent', 'measure', 'agent', 'measure']);
  });
});
