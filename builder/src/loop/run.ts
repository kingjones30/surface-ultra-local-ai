import fs from 'node:fs';
import path from 'node:path';
import { buildCopilotArgs, buildHttpMcpConfig, formatCopilotCommand, MCP_CONFIG_FILENAME } from '../copilot/command.js';
import { copilotStartFailureSummary, localProviderForRecipe } from '../copilot/driver.js';
import { buildPrompt } from '../copilot/prompt.js';
import { UNSUPPORTED_AGENT_SUMMARY, decideAgentLaunch, sandboxStartRefused, sandboxStartSummary } from '../mxc/decision.js';
import { previewIsolation } from '../mxc/runtime.js';
import { setToolStrictSpeed } from '../tools/run-gates.js';
import { bestBuilderMode } from '../local-agent/recommend.js';
import { matchFixes } from '../local-agent/fixes.js';
import { runAgentAttempt, type AgentRunRequest } from '../local-agent/agentRun.js';
import { runLocalAttempt, verifyBuilderModel, type LocalAgentDeps } from '../local-agent/run.js';
import { type TriedFix } from '../local-agent/fixes.js';
import { builderContext } from '../local-agent/modelSwap.js';
import { recipeFit } from '../local-agent/fit.js';
import { loadStandard } from '../gates/standard.js';
import { getRecipe, loadSettings } from '../settings.js';
import type { BuildEvent, BuildOptions, GateId, GateProgressCallback, GateReport, RecipeId } from '../types.js';
import { agentDirName, createLoopDeps, type LoopDeps, type ToolResult } from './deps.js';

export interface RunOptions extends BuildOptions {
  /** Use the router model as the agent. Allowed only when `model` is this recipe. */
  localAgent?: boolean;
  /** When MXC platform support is false, run Copilot on the host. Ignored when MXC can start. */
  allowUnsandboxed?: boolean;
}

export interface LoopIO {
  emit: (event: BuildEvent) => void;
  log: (line: string) => void;
}

const defaultIo: LoopIO = {
  emit: (event) => {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  },
  log: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

function iso(now: number): string {
  return new Date(now).toISOString();
}

function pcDetail(info: { arm64: boolean; gpu: string | null; driver: string | null; memoryGB: number | null; freeDiskGB: number | null }): string {
  const parts = [
    `arm64=${info.arm64}`,
    `gpu=${info.gpu ?? 'unknown'}`,
    `driver=${info.driver ?? 'unknown'}`,
  ];
  if (info.memoryGB !== null) parts.push(`memoryGB=${info.memoryGB}`);
  if (info.freeDiskGB !== null) parts.push(`freeDiskGB=${info.freeDiskGB}`);
  return parts.join(' ');
}

/** A gate report for a setup step that failed before any gate ran, so the agent gets the step's own words. */
export function setupFailureReport(recipe: RecipeId, id: 'files' | 'router', detail: string, nowMs: number): GateReport {
  const at = iso(nowMs);
  return {
    recipe,
    startedAt: at,
    finishedAt: at,
    gates: [{ id, status: 'fail', measured: { setupStep: id === 'files' ? 'download_recipe' : 'start_router' }, threshold: {}, detail, durationMs: 0 }],
    pass: false,
  };
}

/** `auto` = the mode with the better measured builder-eval score in the builder recipe's catalog record (agent on a tie), else guided. */
export function resolveBuilderMode(builderModel: string, settings: ReturnType<typeof loadSettings>): 'agent' | 'guided' {
  if (settings === undefined) return 'guided';
  try {
    const entry = getRecipe(builderModel, settings);
    return bestBuilderMode(entry.builder)?.mode ?? 'guided';
  } catch {
    return 'guided';
  }
}

/**
 * A clear refusal when the builder model cannot fit this PC, or null when it fits (or its size is not measured).
 * The same rule as the recommendation: the builder context, or the largest smaller context that fits (the router's
 * presets fit the context to this PC the same way), so a builder that "Recommended for this PC" lists is never refused.
 */
export function builderFitProblem(builderModel: string, budgetGB: number | null, settings: ReturnType<typeof loadSettings>): string | null {
  if (budgetGB === null || !(budgetGB > 0)) return null;
  try {
    const entry = getRecipe(builderModel, settings);
    const context = builderContext(entry);
    const fit = recipeFit({ ...entry, preset: { ...(entry.preset ?? {}), 'ctx-size': context } }, { dedicatedGB: 0, sharedGB: 0, usableGB: budgetGB, budgetGB });
    if (fit.status !== 'too-big' || fit.needGB === null) return null;
    return `The builder model ${builderModel} needs about ${fit.needGB} GB even at its smallest context, but this PC gives one model about ${budgetGB} GB, so it does not fit this PC. Pick a smaller builder model. Nothing was changed.`;
  } catch {
    return null;
  }
}

/**
 * Bytes of one catalog file already on disk, counted as Get-Model.ps1 and recipeFilesPresent count them: the full
 * file only at the exact catalog size (any other size is downloaded again), else the .part file it resumes (a .part
 * larger than the catalog size is discarded, so it counts 0).
 */
function bytesOnDisk(full: string, size: number): number {
  try { const st = fs.statSync(full); if (st.isFile() && st.size === size) return size; } catch { /* missing */ }
  try { const pst = fs.statSync(`${full}.part`); if (pst.isFile() && pst.size <= size) return pst.size; } catch { /* no part file */ }
  return 0;
}

/** Bytes of a recipe's files still to download: the catalog sizes minus what is on disk (full files and .part files). */
export function bytesToDownload(recipe: RecipeId, settings: ReturnType<typeof loadSettings>): number {
  const entry = getRecipe(recipe, settings);
  let missing = 0;
  for (const file of entry.files) missing += file.size - bytesOnDisk(path.join(settings.modelsDir, file.saveAs), file.size);
  return missing;
}

/** Free space kept on the models drive after a builder download, so Windows and the router keep room to work. */
export const DISK_RESERVE_GIB = 5;

/** A clear refusal when the models drive cannot hold the builder download, or null when it can (or free space is unknown). */
export function builderDiskProblem(builderModel: string, freeGiB: number | null, missingBytes: number): string | null {
  if (freeGiB === null || !(missingBytes > 0)) return null;
  const needGiB = Math.round((missingBytes / 1024 ** 3) * 10) / 10;
  if (freeGiB >= needGiB + DISK_RESERVE_GIB) return null;
  return `The builder model ${builderModel} needs ${needGiB} GB more on the models drive, plus ${DISK_RESERVE_GIB} GB kept free, but only ${freeGiB} GB is free. Free some space or pick a smaller builder model. Nothing was downloaded or changed.`;
}

export type BuilderMode = 'agent' | 'guided' | 'auto';

/** Standard gates except `copilot`. That gate checks a registration that does not exist yet. */
export function gatesBeforeCopilot(recipe: RecipeId, repoRoot: string): GateId[] {
  return loadStandard(recipe, repoRoot).gates.filter((id) => id !== 'copilot');
}

function mergeCopilot(main: GateReport, copilot: GateReport): GateReport {
  const extra = copilot.gates.filter((gate) => gate.id === 'copilot');
  const gates = [...main.gates.filter((gate) => gate.id !== 'copilot'), ...(extra.length > 0 ? extra : copilot.gates)];
  return {
    recipe: main.recipe,
    startedAt: main.startedAt,
    finishedAt: copilot.finishedAt,
    gates,
    pass: main.pass && copilot.pass,
  };
}

/** The plan for a script deploy: the same steps, no model, no Copilot command. */
function scriptPlan(options: RunOptions): { text: string; commandLine: string } {
  const commandLine = `super-ultra-build run --recipe ${options.recipe} --script --time-budget ${options.timeBudgetMin}${options.registerCopilot ? '' : ' --no-register'}`;
  const lines = [
    `Plan for ${options.recipe} (script deploy, no AI)`,
    '1. check_pc',
    '2. download_recipe if a catalog file is missing or the wrong size',
    '3. start_router',
    '4. run_gates for the standard gates except copilot',
    '5. If the download, the router start or a gate fails: stop there and report it. No model is asked to repair it.',
    options.registerCopilot
      ? '6. If those gates pass: register_copilot, then the copilot gate'
      : '6. Registration is off (--no-register): stop after the gates pass',
    `7. If a step fails or ${options.timeBudgetMin} minutes run out: rollback, then report pass false`,
    '',
    'Command:',
    commandLine,
    '',
    'Dry run: nothing was changed.',
  ];
  return { text: lines.join('\n'), commandLine };
}

export function dryRunPlan(options: RunOptions, deps: LoopDeps): { text: string; commandLine: string } {
  if (options.script) return scriptPlan(options);
  const recipe = getRecipe(options.recipe, deps.settings);
  const cwd = path.join(deps.settings.stateDir, 'agent', 'dry-run');
  const prompt = buildPrompt(recipe, null);
  const providers = options.localAgent
    ? localProviderForRecipe({
        recipeId: recipe.id,
        displayName: recipe.copilot.name,
        routerBase: deps.settings.routerBase,
        maxPromptTokens: recipe.copilot.maxPromptTokens,
        vision: recipe.copilot.vision,
      })
    : undefined;
  const args = buildCopilotArgs({ cwd, model: options.model, prompt, localProvider: providers });
  const providersPath = path.join(cwd, 'providers.json');
  const providerLine = options.localAgent
    ? `5. If the download, the router start or a gate fails: up to ${options.maxAttempts} Copilot attempts with model ${options.model}, then run_gates again, inside ${options.timeBudgetMin} minutes`
    : options.builderModel
      ? `5. If the download, the router start or a gate fails: up to ${options.maxAttempts} local-agent ${options.builderMode ?? 'auto'} attempts with ${options.builderModel} (agent: the same tools Copilot gets; guided: one small question per turn), then run_gates again, inside ${options.timeBudgetMin} minutes`
      : `5. If the download, the router start or a gate fails: up to ${options.maxAttempts} Copilot attempts with model ${options.model}, then run_gates again, inside ${options.timeBudgetMin} minutes`;
  const commandLine = formatCopilotCommand(args, options.localAgent ? `COPILOT_PROVIDERS_CONFIG=${providersPath}` : undefined);
  const mcp = buildHttpMcpConfig('http://127.0.0.1:<port>/mcp', '<redacted>');
  let isolation = '';
  try {
    isolation = previewIsolation({
      agentDir: cwd,
      timeBudgetMin: options.timeBudgetMin,
      localRouterPort: options.localAgent || options.builderModel ? deps.settings.routerPort : undefined,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    isolation = `Isolation: MXC\npolicy helpers unavailable: ${message}\nBroker URL: http://127.0.0.1:<port>/mcp\nAuthorization: Bearer <redacted>\nThe command below runs inside the MXC container. It is not a direct host launch.`;
  }
  const lines = [
    `Plan for ${options.recipe}`,
    '1. check_pc',
    '2. download_recipe if a catalog file is missing or the wrong size',
    '3. start_router',
    '4. run_gates for the standard gates except copilot',
    providerLine,
    options.registerCopilot
      ? '6. If those gates pass: register_copilot, then the copilot gate'
      : '6. Registration is off (--no-register): stop after the gates pass',
    '7. If the budget or the attempt limit runs out: rollback, then report pass false',
    options.localAgent
      ? 'Agent: the local router model (same recipe). One model is loaded at a time.'
      : options.builderModel
        ? `Agent: the local ${options.builderMode ?? 'auto'} protocol with builder model ${options.builderModel} (a recipe that passes its gates). If a repair will ask it and it is not on this PC, download_builder downloads it first (refused when it does not fit this PC or the disk). The loop alternates: ask the builder model, then the gates load ${options.recipe}. The download and model swaps count in the time budget.`
        : 'Agent: a Copilot-hosted model. A different local model cannot be the agent while this recipe is loaded.',
    '',
    isolation,
    '',
    'Copilot command:',
    commandLine,
    '',
    `MCP config passed to Copilot on stdin (not written to ${MCP_CONFIG_FILENAME}):`,
    JSON.stringify(mcp, null, 2),
  ];
  if (providers) {
    lines.push('', 'providers.json that would be written for --local-agent:', JSON.stringify(providers, null, 2));
  }
  lines.push('', 'Dry run: nothing was changed.');
  return { text: lines.join('\n'), commandLine };
}

function dryRunDeps(): LoopDeps {
  const settings = loadSettings();
  const unused = async (): Promise<never> => {
    throw new Error('dry run does not call tools');
  };
  return {
    settings,
    now: () => Date.now(),
    checkPc: unused,
    filesPresent: async () => false,
    downloadRecipe: unused,
    startRouter: unused,
    loadModel: unused,
    getPreset: () => {
      throw new Error('dry run does not read presets');
    },
    setPresetValue: unused,
    checkRecipeFiles: unused,
    useRecipeFile: unused,
    registerCopilot: unused,
    runGates: unused,
    rollback: () => {
      throw new Error('dry run does not roll back');
    },
    runAgent: unused,
    writeReport: () => {
      throw new Error('dry run does not write a report');
    },
  };
}

/** Real byte counts while download_recipe runs: on-disk bytes (full files plus .part files) over the catalog total. */
async function downloadWithProgress(io: LoopIO, deps: LoopDeps, recipe: RecipeId): Promise<ToolResult> {
  const entry = getRecipe(recipe, deps.settings);
  const total = entry.files.reduce((sum, file) => sum + file.size, 0);
  const started = deps.now();
  const snapshot = (): { received: number; label: string } => {
    let received = 0;
    let label = recipe;
    for (const file of entry.files) {
      const have = bytesOnDisk(path.join(deps.settings.modelsDir, file.saveAs), file.size);
      received += have;
      if (have > 0 && have < file.size) label = file.saveAs;
    }
    return { received, label };
  };
  // A resumed download starts with bytes already on disk; only what arrives from here on is a speed.
  const initial = snapshot().received;
  const send = (state: string) => {
    const { received, label } = snapshot();
    const elapsedMs = Math.max(1, deps.now() - started);
    io.emit({
      type: 'progress',
      at: iso(deps.now()),
      scope: 'download',
      label,
      done: received,
      total,
      rate: Math.round((Math.max(0, received - initial) * 1000) / elapsedMs),
      state,
    });
  };
  send('downloading');
  const timer = setInterval(() => send('downloading'), 1000);
  try {
    const result = await deps.downloadRecipe(recipe);
    send(result.ok ? 'done' : 'error');
    return result;
  } finally {
    clearInterval(timer);
  }
}

export async function runBuild(options: RunOptions, deps?: LoopDeps, io: LoopIO = defaultIo): Promise<Extract<BuildEvent, { type: 'done' }>> {
  if (options.dryRun) return emitDryRun(options, deps ?? dryRunDeps(), io);
  const resolved = deps ?? await createLoopDeps();
  resolved.beginRun?.();
  setToolStrictSpeed(options.tuneSpeed === true);

  const startedMs = resolved.now();
  const budgetMs = options.timeBudgetMin * 60_000;
  const expired = () => resolved.now() - startedMs >= budgetMs;
  let last: GateReport | null = null;
  let closed = false;
  const requestedMode = options.builderMode ?? 'auto';
  const local = options.builderModel
    ? {
        tried: [] as TriedFix[],
        builderChecked: false,
        swaps: 0,
        mode: (requestedMode === 'auto'
          ? resolveBuilderMode(options.builderModel, resolved.settings)
          : requestedMode) as 'agent' | 'guided',
      }
    : null;
  if (local) io.log(`builder mode: ${local.mode} (requested ${requestedMode}) with ${options.builderModel}.`);

  const fail = (summary: string): Extract<BuildEvent, { type: 'done' }> => {
    if (closed) {
      return { type: 'done', at: iso(resolved.now()), pass: false, summary, report: last };
    }
    closed = true;
    safeRollback(resolved, io);
    const written: GateReport = last ?? {
      recipe: options.recipe,
      startedAt: iso(startedMs),
      finishedAt: iso(resolved.now()),
      gates: [],
      pass: false,
    };
    try {
      saveReport(resolved, io, written);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      io.log(`report: fail (${message})`);
    }
    return finish(io, resolved, false, summary, last);
  };

  try {
    io.log(`check_pc: ${options.recipe}`);
    let budgetGB: number | null = null;
    const checked = await step(io, resolved, 'check_pc', async () => {
      const info = await resolved.checkPc();
      budgetGB = info.modelBudgetGB ?? null;
      return { ok: true, detail: pcDetail(info) };
    });
    if (!checked.ok) return fail(checked.detail);

    // A failed download or router start is handed to the agent like a failed gate: it has the tools to look into
    // it (read_log, check_recipe_files, use_recipe_file, download_recipe, start_router with restart). Only the
    // harness measurement afterwards decides whether it worked.
    let setupFailure: GateReport | null = null;
    const present = await resolved.filesPresent(options.recipe);
    if (!present) {
      io.log('files: missing, download_recipe');
      const downloaded = await step(io, resolved, 'download_recipe', () => downloadWithProgress(io, resolved, options.recipe));
      if (!downloaded.ok) setupFailure = setupFailureReport(options.recipe, 'files', `download_recipe failed: ${downloaded.detail}`, resolved.now());
    } else {
      io.log('files: present');
      emitStep(io, resolved, 'files', 'ok', 'present');
    }

    if (!setupFailure) {
      io.log('start_router');
      const router = await step(io, resolved, 'start_router', () => resolved.startRouter());
      if (!router.ok) setupFailure = setupFailureReport(options.recipe, 'router', `start_router failed: ${router.detail}`, resolved.now());
    }

    const mainGates = gatesBeforeCopilot(options.recipe, resolved.settings.repoRoot);
    if (mainGates.length === 0 && !setupFailure) {
      const at = iso(resolved.now());
      last = { recipe: options.recipe, startedAt: at, finishedAt: at, gates: [], pass: true };
      io.log('run_gates: no gates before copilot');
    } else {
      if (setupFailure) io.emit({ type: 'gates', at: iso(resolved.now()), report: setupFailure });
      last = setupFailure ?? await measure(io, resolved, options.recipe, mainGates, options.tuneSpeed === true);
      if (!last.pass) {
        const repaired = await repair(options, resolved, io, last, expired, budgetMs, startedMs, mainGates, local, budgetGB);
        last = repaired.report;
        if (repaired.gaveUp || !last.pass) {
          // Keep the step's own reason in front: "No Copilot attempts were allowed" alone says nothing.
          const reason = setupFailure && repaired.report === setupFailure ? `${setupFailure.gates[0].detail} ` : '';
          return fail(`${reason}${repaired.summary}`);
        }
      }
    }

    if (options.registerCopilot) {
      if (expired()) return fail('Time budget ran out before register_copilot');
      io.log('register_copilot');
      const registered = await step(io, resolved, 'register_copilot', () => resolved.registerCopilot(options.recipe));
      if (!registered.ok) io.log(`register_copilot: ${registered.detail}`);
      let copilotReport = await measure(io, resolved, options.recipe, ['copilot'], false);
      last = mergeCopilot(last, copilotReport);
      if (!copilotReport.pass) {
        const repaired = await repair(options, resolved, io, copilotReport, expired, budgetMs, startedMs, ['copilot'], local, budgetGB);
        copilotReport = repaired.report;
        last = mergeCopilot(last, copilotReport);
        if (repaired.gaveUp || !copilotReport.pass) return fail(repaired.summary);
      }
    }

    let saved = 'report not written';
    try {
      saved = saveReport(resolved, io, last);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      io.log(`report: fail (${message})`);
    }
    closed = true;
    // A slow reading passes with its numbers in the summary, so the user can decide whether to tune speed.
    const slow = last.gates.find((gate) => gate.status === 'warn');
    const done = finish(io, resolved, true, `Gates passed for ${options.recipe}.${slow ? ` ${slow.detail}` : ''} Report: ${saved}`, last);
    io.log(`done: pass (${saved})`);
    return done;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.log(`error: ${message}`);
    return fail(message);
  }
}

async function emitDryRun(options: RunOptions, deps: LoopDeps, io: LoopIO): Promise<Extract<BuildEvent, { type: 'done' }>> {
  const plan = dryRunPlan(options, deps);
  io.log(plan.text);
  const event: BuildEvent = {
    type: 'step',
    at: iso(deps.now()),
    step: 'dry-run',
    status: 'ok',
    detail: plan.commandLine,
  };
  io.emit(event);
  const done: Extract<BuildEvent, { type: 'done' }> = {
    type: 'done',
    at: iso(deps.now()),
    pass: false,
    summary: 'Dry run: nothing was changed',
    report: null,
  };
  // A dry run is not a failed measurement. The plan is the step above.
  // `done` still marks the end of the process so a reader of stdout sees a close.
  io.emit(done);
  return done;
}

function emitStep(io: LoopIO, deps: LoopDeps, stepName: string, status: 'start' | 'ok' | 'fail', detail?: string): void {
  io.emit({ type: 'step', at: iso(deps.now()), step: stepName, status, detail });
}

async function step(io: LoopIO, deps: LoopDeps, name: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
  emitStep(io, deps, name, 'start');
  try {
    const result = await fn();
    emitStep(io, deps, name, result.ok ? 'ok' : 'fail', result.detail);
    io.log(`${name}: ${result.ok ? 'ok' : 'fail'}${result.detail ? ` (${result.detail})` : ''}`);
    return result;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    emitStep(io, deps, name, 'fail', detail);
    io.log(`${name}: fail (${detail})`);
    return { ok: false, detail };
  }
}

async function measure(io: LoopIO, deps: LoopDeps, recipe: RecipeId, gates: GateId[] | undefined, strictSpeed: boolean): Promise<GateReport> {
  const label = gates ? `run_gates ${gates.join(',')}` : 'run_gates';
  emitStep(io, deps, label, 'start');
  const opts: { gates?: GateId[]; strictSpeed?: boolean; onGate?: GateProgressCallback } = gates ? { gates } : {};
  if (strictSpeed) opts.strictSpeed = true;
  opts.onGate = (progress) => {
    io.emit({
      type: 'gate',
      at: iso(deps.now()),
      id: progress.id,
      status: progress.status,
      index: progress.index,
      total: progress.total,
      ...(progress.durationMs !== undefined ? { durationMs: progress.durationMs } : {}),
      ...(progress.detail !== undefined ? { detail: progress.detail } : {}),
      ...(progress.elapsedSec !== undefined ? { elapsedSec: progress.elapsedSec } : {}),
    });
  };
  const report = await deps.runGates(recipe, opts);
  io.emit({ type: 'gates', at: iso(deps.now()), report });
  const outcome = !report.pass ? 'fail' : report.gates.some((gate) => gate.status === 'warn') ? 'pass, speed below target' : 'pass';
  emitStep(io, deps, label, report.pass ? 'ok' : 'fail', outcome);
  io.log(`${label}: ${outcome}`);
  return report;
}

function localAgentDeps(deps: LoopDeps): LocalAgentDeps {
  return {
    settings: deps.settings,
    now: deps.now,
    filesPresent: deps.filesPresent,
    downloadRecipe: deps.downloadRecipe,
    startRouter: deps.startRouter,
    loadModel: deps.loadModel,
    getPreset: deps.getPreset,
    setPresetValue: deps.setPresetValue,
    checkRecipeFiles: deps.checkRecipeFiles,
    useRecipeFile: deps.useRecipeFile,
    registerCopilot: deps.registerCopilot,
    agentDir: (recipe, atIso) => path.join(deps.settings.stateDir, 'agent', agentDirName(recipe, atIso)),
    mxcSupported: () => (deps.mxcSupported ? deps.mxcSupported() : true),
  };
}

async function repair(
  options: RunOptions,
  deps: LoopDeps,
  io: LoopIO,
  initial: GateReport,
  expired: () => boolean,
  budgetMs: number,
  startedMs: number,
  gates: GateId[] | undefined,
  local: { tried: TriedFix[]; builderChecked: boolean; swaps: number; mode: 'agent' | 'guided' } | null,
  budgetGB: number | null,
): Promise<{ report: GateReport; gaveUp: boolean; summary: string }> {
  let report = initial;
  if (options.script || options.maxAttempts <= 0) {
    return {
      report,
      gaveUp: true,
      summary: options.script
        ? 'A script deploy stops at the first failed check. Deploy again with a model on this PC or with Copilot to have it repaired.'
        : options.builderModel ? 'No local-agent attempts were allowed' : 'No Copilot attempts were allowed',
    };
  }
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    const remaining = budgetMs - (deps.now() - startedMs);
    if (expired() || remaining <= 0) {
      const summary = options.builderModel
        ? 'Time budget ran out before the next local-agent attempt'
        : 'Time budget ran out before the next Copilot attempt';
      io.log(summary);
      return { report, gaveUp: true, summary };
    }
    let timeoutMs = remaining;
    io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'start' });
    io.log(`agent attempt ${attempt} of ${options.maxAttempts}`);
    if (local && options.builderModel) {
      const builder = options.builderModel;
      io.emit({
        type: 'progress', at: iso(deps.now()), scope: 'agent',
        done: attempt, total: options.maxAttempts, rate: deps.now() - startedMs, budgetMs,
      });
      // Refuse before anything is downloaded when the builder cannot run on this host.
      const supported = deps.mxcSupported ? deps.mxcSupported() : true;
      const launch = decideAgentLaunch(supported, options.allowUnsandboxed === true);
      if (launch === 'refuse') {
        io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary: UNSUPPORTED_AGENT_SUMMARY });
        io.log(`agent attempt ${attempt}: ${UNSUPPORTED_AGENT_SUMMARY}`);
        return { report, gaveUp: true, summary: UNSUPPORTED_AGENT_SUMMARY };
      }
      // A builder model that will be asked is downloaded here, as its own download step, when it is missing.
      const peek = matchFixes(report, local.tried);
      const asksModel = peek.fixes.length > 0
        && !(peek.fixes[0]?.auto && !peek.fixes[0]?.stop)
        && peek.fixes.some((fix) => !fix.stop);
      const needsModel = local.mode === 'agent' || asksModel;
      if (needsModel) {
        const fitProblem = builderFitProblem(builder, budgetGB, deps.settings);
        if (fitProblem) {
          io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary: fitProblem });
          io.log(`agent attempt ${attempt}: ${fitProblem}`);
          return { report, gaveUp: true, summary: fitProblem };
        }
        if (!(await deps.filesPresent(builder))) {
          const diskProblem = builderDiskProblem(builder, deps.freeDiskGB ? deps.freeDiskGB() : null, bytesToDownload(builder, deps.settings));
          if (diskProblem) {
            io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary: diskProblem });
            io.log(`agent attempt ${attempt}: ${diskProblem}`);
            return { report, gaveUp: true, summary: diskProblem };
          }
          io.log(`builder files: missing, download_builder ${builder}`);
          const downloadedBuilder = await step(io, deps, 'download_builder', () => downloadWithProgress(io, deps, builder));
          if (!downloadedBuilder.ok) {
            const summary = `The builder model ${builder} could not be downloaded: ${downloadedBuilder.detail}. Nothing was changed.`;
            io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary });
            io.log(`agent attempt ${attempt}: ${summary}`);
            return { report, gaveUp: true, summary };
          }
        }
      }
      if (!local.builderChecked) {
        // Known single fixes and stop-only menus need no model: the program applies
        // them or stops without asking. Verify the builder only when a real question is due.
        if (asksModel) {
          local.builderChecked = true;
          const checked = await verifyBuilderModel(localAgentDeps(deps), io, options.recipe, builder, deps.runGates);
          local.swaps += checked.swaps;
          if (!checked.ok) {
            io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary: checked.summary });
            io.log(`agent attempt ${attempt}: ${checked.summary}`);
            return { report, gaveUp: true, summary: checked.summary };
          }
          io.log(checked.summary);
        }
      }
      // The download and the builder check used part of the build's time budget: the attempt gets only what is left.
      timeoutMs = budgetMs - (deps.now() - startedMs);
      if (expired() || timeoutMs <= 0) {
        const summary = 'Time budget ran out while the builder model was downloaded and checked';
        io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary });
        io.log(summary);
        return { report, gaveUp: true, summary };
      }
      try {
        if (local.mode === 'agent') {
          const before = local.swaps;
          const outcome = await runAgentAttempt(deps.settings, io, {
            recipe: options.recipe,
            builderModel: builder,
            report,
            timeoutMs,
            budgetGB,
            unsandboxed: launch === 'unsandboxed',
          } satisfies AgentRunRequest);
          local.swaps += outcome.swaps;
          if (local.swaps > before) {
            io.emit({
              type: 'progress', at: iso(deps.now()), scope: 'agent', label: 'Switching models',
              done: attempt, total: options.maxAttempts, rate: deps.now() - startedMs, budgetMs,
            });
            io.log(`switching models: ${local.swaps} swap(s) so far in this build.`);
          }
          const summary = local.swaps > 0 ? `${outcome.summary} (model swaps so far: ${local.swaps})` : outcome.summary;
          io.emit({
            type: 'agent', at: iso(deps.now()), attempt,
            status: outcome.outcome === 'acted' ? 'done' : 'error',
            summary, toolCalls: outcome.toolCalls,
          });
          io.log(`agent attempt ${attempt}: ${summary}`);
          if (outcome.outcome === 'stopped') return { report, gaveUp: true, summary: outcome.summary };
        } else {
          const outcome = await runLocalAttempt(localAgentDeps(deps), io, {
            recipe: options.recipe,
            builderModel: builder,
            report,
            tried: local.tried,
            timeoutMs,
            unsandboxed: launch === 'unsandboxed',
          });
          local.tried = outcome.tried;
          local.swaps += outcome.swaps;
          const summary = local.swaps > 0 ? `${outcome.summary} (model swaps so far: ${local.swaps})` : outcome.summary;
          io.emit({
            type: 'agent', at: iso(deps.now()), attempt,
            status: outcome.outcome === 'acted' ? 'done' : 'error',
            summary, toolCalls: outcome.toolCalls,
          });
          io.log(`agent attempt ${attempt}: ${summary}`);
          if (outcome.outcome === 'stopped') return { report, gaveUp: true, summary: outcome.summary };
        }
      } catch (err) {
        const summary = err instanceof Error ? err.message : String(err);
        io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary });
        io.log(`agent attempt ${attempt}: ${summary}`);
        return { report, gaveUp: true, summary };
      }
    } else {
    const supported = deps.mxcSupported ? deps.mxcSupported() : true;
    const launch = decideAgentLaunch(supported, options.allowUnsandboxed === true);
    if (launch === 'refuse') {
      // Support does not change within a build: measuring again each attempt only spends the time budget.
      io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary: UNSUPPORTED_AGENT_SUMMARY });
      io.log(`agent attempt ${attempt}: ${UNSUPPORTED_AGENT_SUMMARY}`);
      return { report, gaveUp: true, summary: UNSUPPORTED_AGENT_SUMMARY };
    } else {
      try {
        const result = await deps.runAgent({
          recipe: options.recipe,
          model: options.model,
          localAgent: options.localAgent === true,
          report,
          timeoutMs,
          unsandboxed: launch === 'unsandboxed',
        });
        io.emit({
          type: 'agent',
          at: iso(deps.now()),
          attempt,
          status: result.error || result.timedOut ? 'error' : 'done',
          summary: result.summary,
          toolCalls: result.toolCalls,
        });
        io.log(`agent attempt ${attempt}: ${result.summary}`);
        if (sandboxStartRefused(result.error ?? result.summary)) return stopForSandbox(io, report, result.error ?? result.summary);
        // Only a failed attempt is read: a finished one's summary is Copilot's own words, which may mention anything.
        // The error can be a sandbox warning while the CLI's own message is in the summary, so both are read.
        const startFailure = result.error ? copilotStartFailureSummary(`${result.error} ${result.summary}`) : null;
        if (startFailure) return stopForCopilotStart(io, report, startFailure);
      } catch (err) {
        const summary = err instanceof Error ? err.message : String(err);
        io.emit({ type: 'agent', at: iso(deps.now()), attempt, status: 'error', summary });
        io.log(`agent attempt ${attempt}: ${summary}`);
        if (sandboxStartRefused(summary)) return stopForSandbox(io, report, summary);
        const startFailure = copilotStartFailureSummary(summary);
        if (startFailure) return stopForCopilotStart(io, report, startFailure);
      }
    }
    }
    report = await measure(io, deps, options.recipe, gates, options.tuneSpeed === true);
    if (report.pass) return { report, gaveUp: false, summary: 'Gates passed' };
  }
  const summary = options.builderModel
    ? `Gates still fail after ${options.maxAttempts} local-agent attempts`
    : `Gates still fail after ${options.maxAttempts} Copilot attempts`;
  io.log(summary);
  return { report, gaveUp: true, summary };
}

/** No attempt can start while Windows refuses the container; repeating it only spends the time budget. */
function stopForSandbox(io: LoopIO, report: GateReport, detail: string): { report: GateReport; gaveUp: boolean; summary: string } {
  const summary = sandboxStartSummary(detail);
  io.log(summary);
  return { report, gaveUp: true, summary };
}

/** Copilot never started (missing CLI or signed out); re-measuring only spends the time budget. */
function stopForCopilotStart(io: LoopIO, report: GateReport, summary: string): { report: GateReport; gaveUp: boolean; summary: string } {
  io.log(summary);
  return { report, gaveUp: true, summary };
}

function safeRollback(deps: LoopDeps, io: LoopIO): number {
  try {
    const reverted = deps.rollback();
    io.emit({ type: 'rollback', at: iso(deps.now()), reverted });
    io.log(`rollback: reverted ${reverted}`);
    return reverted;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    io.emit({ type: 'rollback', at: iso(deps.now()), reverted: 0 });
    io.log(`rollback: fail (${detail})`);
    return 0;
  }
}

function saveReport(deps: LoopDeps, io: LoopIO, report: GateReport): string {
  const filePath = deps.writeReport(report, report.finishedAt);
  io.log(`report: ${filePath}`);
  return filePath;
}

function finish(
  io: LoopIO,
  deps: LoopDeps,
  pass: boolean,
  summary: string,
  report: GateReport | null,
): Extract<BuildEvent, { type: 'done' }> {
  const done: Extract<BuildEvent, { type: 'done' }> = {
    type: 'done',
    at: iso(deps.now()),
    pass,
    summary,
    report,
  };
  io.emit(done);
  if (!pass) io.log(`done: fail (${summary})`);
  return done;
}
