#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGates } from './gates/index.js';
import { runBuild, type RunOptions } from './loop/run.js';
import { getRecipe, loadSettings } from './settings.js';
import type { BuildOptions } from './types.js';

import { runBuilderEval } from './local-agent/eval.js';

export type CliRequest =
  | { kind: 'run'; options: RunOptions }
  | { kind: 'gates'; recipe: string }
  | { kind: 'builder-eval'; model: string; recipe: string }
  | { kind: 'help' };

export type ParseResult = { ok: true; request: CliRequest } | { ok: false; message: string };

const HELP = `super-ultra-build run --recipe <id> --model <id> [--max-attempts 5] [--time-budget 90] [--no-register] [--dry-run] [--local-agent] [--builder-model <id>] [--allow-unsandboxed] [--tune-speed]
super-ultra-build gates --recipe <id>
super-ultra-build builder-eval --model <id> [--recipe <id>]

run    Set up a recipe. Copilot may change presets only through the builder MCP tools. runGates() decides what passed.
run with --builder-model  Repair with the local menu-protocol agent instead of Copilot. The builder model is another
       installed recipe that already passes its gates; a broken model cannot fix itself. Cannot combine with --local-agent.
gates  Run runGates once and print the report.
builder-eval  Replay recorded failure scenarios against a live model and score whether it picks the right action.
--local-agent  Use the router as the Copilot model. --model must be the same recipe id.
--allow-unsandboxed  If MXC cannot start on this host, run Copilot on the host. Ignored when MXC is supported.`;

function takeValue(argv: string[], i: number, flag: string): { value: string; next: number } | { error: string } {
  const current = argv[i] ?? '';
  const eq = current.indexOf('=');
  if (eq !== -1) return { value: current.slice(eq + 1), next: i };
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` };
  return { value, next: i + 1 };
}

function parseIntFlag(raw: string, flag: string): { ok: true; value: number } | { ok: false; message: string } {
  if (!/^\d+$/.test(raw)) return { ok: false, message: `${flag} must be a whole number of 0 or more` };
  return { ok: true, value: Number(raw) };
}

export function parseArgs(argv: string[]): ParseResult {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) return { ok: true, request: { kind: 'help' } };
  const command = argv[0];
  if (command !== 'run' && command !== 'gates' && command !== 'builder-eval') return { ok: false, message: `Unknown command '${command ?? ''}'.\n${HELP}` };

  let recipe = '';
  let model = '';
  let builderModel = '';
  let maxAttempts = 5;
  let timeBudgetMin = 90;
  let registerCopilot = true;
  let dryRun = false;
  let localAgent = false;
  let allowUnsandboxed = false;
  let tuneSpeed = false;
  let runFlags = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--no-register') { registerCopilot = false; runFlags = true; continue; }
    if (arg === '--dry-run') { dryRun = true; runFlags = true; continue; }
    if (arg === '--local-agent') { localAgent = true; runFlags = true; continue; }
    if (arg === '--allow-unsandboxed') { allowUnsandboxed = true; runFlags = true; continue; }
    if (arg === '--tune-speed') { tuneSpeed = true; runFlags = true; continue; }
    if (arg === '--recipe' || arg.startsWith('--recipe=')) {
      const got = takeValue(argv, i, '--recipe');
      if ('error' in got) return { ok: false, message: got.error };
      recipe = got.value;
      i = got.next;
      continue;
    }
    if (arg === '--model' || arg.startsWith('--model=')) {
      const got = takeValue(argv, i, '--model');
      if ('error' in got) return { ok: false, message: got.error };
      model = got.value;
      runFlags = true;
      i = got.next;
      continue;
    }
    if (arg === '--builder-model' || arg.startsWith('--builder-model=')) {
      const got = takeValue(argv, i, '--builder-model');
      if ('error' in got) return { ok: false, message: got.error };
      builderModel = got.value;
      runFlags = true;
      i = got.next;
      continue;
    }
    if (arg === '--max-attempts' || arg.startsWith('--max-attempts=')) {
      const got = takeValue(argv, i, '--max-attempts');
      if ('error' in got) return { ok: false, message: got.error };
      const parsed = parseIntFlag(got.value, '--max-attempts');
      if (!parsed.ok) return parsed;
      maxAttempts = parsed.value;
      runFlags = true;
      i = got.next;
      continue;
    }
    if (arg === '--time-budget' || arg.startsWith('--time-budget=')) {
      const got = takeValue(argv, i, '--time-budget');
      if ('error' in got) return { ok: false, message: got.error };
      const parsed = parseIntFlag(got.value, '--time-budget');
      if (!parsed.ok) return parsed;
      timeBudgetMin = parsed.value;
      runFlags = true;
      i = got.next;
      continue;
    }
    return { ok: false, message: `Unknown argument '${arg}'.\n${HELP}` };
  }

  if (!recipe && command !== 'builder-eval') return { ok: false, message: '--recipe is required' };
  if (command === 'gates') {
    if (runFlags) return { ok: false, message: 'gates only accepts --recipe' };
    return { ok: true, request: { kind: 'gates', recipe } };
  }
  if (command === 'builder-eval') {
    if (!model) return { ok: false, message: 'builder-eval needs --model' };
    return { ok: true, request: { kind: 'builder-eval', model, recipe: recipe || model } };
  }
  if (!model && !builderModel) return { ok: false, message: '--model is required (or --builder-model for the local agent)' };
  if (builderModel && localAgent) {
    return { ok: false, message: '--builder-model cannot be combined with --local-agent' };
  }
  if (builderModel && builderModel === recipe) {
    return { ok: false, message: `--builder-model must be a different recipe than --recipe ${recipe}. A broken model cannot fix itself.` };
  }
  if (localAgent && model !== recipe) {
    return { ok: false, message: `--local-agent requires --model ${recipe}, the recipe being tuned. The router loads one model at a time.` };
  }
  const options: BuildOptions & { localAgent?: boolean; allowUnsandboxed?: boolean } = {
    recipe,
    model: model || builderModel,
    maxAttempts,
    timeBudgetMin,
    registerCopilot,
    dryRun,
    localAgent,
  };
  if (builderModel) options.builderModel = builderModel;
  if (allowUnsandboxed) options.allowUnsandboxed = true;
  if (tuneSpeed) options.tuneSpeed = true;
  return { ok: true, request: { kind: 'run', options } };
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`${parsed.message}\n`);
    return 2;
  }
  if (parsed.request.kind === 'help') {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  try {
    if (parsed.request.kind === 'run') {
      getRecipe(parsed.request.options.recipe, loadSettings());
      if (parsed.request.options.builderModel) getRecipe(parsed.request.options.builderModel, loadSettings());
    } else if (parsed.request.kind === 'gates') {
      getRecipe(parsed.request.recipe, loadSettings());
    } else {
      getRecipe(parsed.request.model, loadSettings());
      getRecipe(parsed.request.recipe, loadSettings());
    }
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  if (parsed.request.kind === 'gates') {
    try {
      const report = await runGates(parsed.request.recipe);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      process.stderr.write(`gates: ${report.pass ? 'pass' : 'fail'}\n`);
      return report.pass ? 0 : 1;
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (parsed.request.kind === 'builder-eval') {
    try {
      const summary = await runBuilderEval(parsed.request.model, parsed.request.recipe);
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      const missed = summary.turns.filter((turn) => !turn.modelOk);
      process.stderr.write(`builder-eval: table ${summary.tableScore}, model ${summary.modelScore}\n`);
      return missed.length === 0 ? 0 : 1;
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  const done = await runBuild(parsed.request.options);
  return parsed.request.options.dryRun || done.pass ? 0 : 1;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = path.normalize(fileURLToPath(import.meta.url));
  const launched = path.normalize(path.resolve(entry));
  return here.toLowerCase() === launched.toLowerCase();
}

if (isDirectRun()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
