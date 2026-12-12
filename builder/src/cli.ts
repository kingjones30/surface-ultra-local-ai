#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGates } from './gates/index.js';
import { runBuild, type RunOptions } from './loop/run.js';
import { getRecipe, loadSettings } from './settings.js';
import type { BuildOptions } from './types.js';

import { runAgentEval, runBuilderEval, type EvalMode } from './local-agent/eval.js';

export type CliRequest =
  | { kind: 'run'; options: RunOptions }
  | { kind: 'gates'; recipe: string }
  | { kind: 'builder-eval'; model: string; recipe: string; mode: EvalMode; json: boolean }
  | { kind: 'help' };

export type ParseResult = { ok: true; request: CliRequest } | { ok: false; message: string };

const HELP = `super-ultra-build run --recipe <id> --model <id> [--max-attempts 5] [--time-budget 90] [--no-register] [--dry-run] [--local-agent] [--builder-model <id>] [--builder-mode agent|guided|auto] [--allow-unsandboxed] [--tune-speed]
super-ultra-build run --recipe <id> --script [--time-budget 90] [--no-register] [--dry-run]
super-ultra-build gates --recipe <id>
super-ultra-build builder-eval --model <id> [--recipe <id>] [--mode guided|agent|both] [--json]

run    Set up a recipe. Copilot may change presets only through the builder MCP tools. runGates() decides what passed.
run with --builder-model  Repair with a local builder model instead of Copilot: --builder-mode agent (the same tools
       Copilot gets), guided (one small question at a time), or auto (the mode with the better measured score in the
       builder recipe's catalog record, agent on a tie, else guided). Cannot combine with --local-agent.
run with --script  Deploy with no AI: download, start the router, run the gates, register in Copilot. No model is
       asked anything and no sign-in is needed; the first failed step ends the deploy. Takes no --model,
       --builder-model, --local-agent or --max-attempts.
gates  Run runGates once and print the report.
builder-eval  Replay recorded failure scenarios against a live model and score whether it picks the right action.
--local-agent  Use the router as the Copilot model. --model must be the same recipe id.
--allow-unsandboxed  If MXC cannot start on this host, run the agent on the host. Ignored when MXC is supported.`;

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
  let builderMode: 'agent' | 'guided' | 'auto' = 'auto';
  let evalMode: EvalMode = 'both';
  let evalJson = false;
  let maxAttempts = 5;
  let timeBudgetMin = 90;
  let registerCopilot = true;
  let dryRun = false;
  let localAgent = false;
  let allowUnsandboxed = false;
  let tuneSpeed = false;
  let script = false;
  let attemptsGiven = false;
  let runFlags = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--script') { script = true; runFlags = true; continue; }
    if (arg === '--no-register') { registerCopilot = false; runFlags = true; continue; }
    if (arg === '--dry-run') { dryRun = true; runFlags = true; continue; }
    if (arg === '--local-agent') { localAgent = true; runFlags = true; continue; }
    if (arg === '--allow-unsandboxed') { allowUnsandboxed = true; runFlags = true; continue; }
    if (arg === '--tune-speed') { tuneSpeed = true; runFlags = true; continue; }
    if (arg === '--json') { evalJson = true; continue; }
    if (arg === '--mode' || arg.startsWith('--mode=')) {
      const got = takeValue(argv, i, '--mode');
      if ('error' in got) return { ok: false, message: got.error };
      if (got.value !== 'guided' && got.value !== 'agent' && got.value !== 'both') {
        return { ok: false, message: '--mode must be guided, agent or both' };
      }
      evalMode = got.value;
      i = got.next;
      continue;
    }
    if (arg === '--builder-mode' || arg.startsWith('--builder-mode=')) {
      const got = takeValue(argv, i, '--builder-mode');
      if ('error' in got) return { ok: false, message: got.error };
      if (got.value !== 'agent' && got.value !== 'guided' && got.value !== 'auto') {
        return { ok: false, message: '--builder-mode must be agent, guided or auto' };
      }
      builderMode = got.value;
      runFlags = true;
      i = got.next;
      continue;
    }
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
      attemptsGiven = true;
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
    return { ok: true, request: { kind: 'builder-eval', model, recipe: recipe || model, mode: evalMode, json: evalJson } };
  }
  if (script) {
    if (model || builderModel || localAgent || attemptsGiven || tuneSpeed) {
      return { ok: false, message: '--script asks no model: leave out --model, --builder-model, --local-agent, --max-attempts and --tune-speed' };
    }
    const options: BuildOptions & { localAgent?: boolean } = {
      recipe,
      model: '',
      maxAttempts: 0,
      timeBudgetMin,
      registerCopilot,
      dryRun,
      localAgent: false,
      script: true,
    };
    return { ok: true, request: { kind: 'run', options } };
  }
  if (!model && !builderModel) return { ok: false, message: '--model is required (or --builder-model for the local agent, or --script)' };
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
  if (builderModel) {
    options.builderModel = builderModel;
    options.builderMode = builderMode;
  }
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
      const { model, recipe, mode, json } = parsed.request;
      let guidedOk = true;
      if (mode === 'guided' || mode === 'both') {
        const guided = await runBuilderEval(model, recipe);
        if (json) {
          process.stdout.write(`${JSON.stringify(guided, null, 2)}\n`);
        } else {
          for (const turn of guided.turns) {
            const mark = turn.modelOk ? 'ok' : 'MISS';
            process.stdout.write(`${mark} ${turn.scenario}: table ${turn.tableFix ?? '?'} / model ${turn.modelFix ?? '?'}${turn.cachedTokens !== null ? ` (cached ${turn.cachedTokens})` : ''}${turn.error ? ` [${turn.error}]` : ''}\n`);
          }
          process.stdout.write(`table ${guided.tableScore}, model ${guided.modelScore}, always-pick-1 ${guided.alwaysPick1}, ${guided.seconds}s, seed ${guided.seed}\n`);
        }
        if (mode === 'guided') {
          process.stderr.write(`builder-eval guided: table ${guided.tableScore}, model ${guided.modelScore}, always-pick-1 ${guided.alwaysPick1}\n`);
          return guided.turns.every((turn) => turn.modelOk) ? 0 : 1;
        }
        guidedOk = guided.turns.every((turn) => turn.modelOk);
      }
      if (mode === 'agent' || mode === 'both') {
        const agent = await runAgentEval(model, recipe);
        if (json) {
          process.stdout.write(`${JSON.stringify(agent, null, 2)}\n`);
        } else {
          for (const turn of agent.turns) {
            const mark = turn.pass ? 'ok' : 'MISS';
            process.stdout.write(`${mark} ${turn.scenario}: first ${turn.firstTool ?? '?'} fix ${turn.fixTool ?? 'none'} looks ${turn.lookCalls}${turn.altFix ? ` alt ${turn.altFix}` : ''} (expect ${turn.expectFirstTool})${turn.forbidden.length > 0 ? ` forbidden ${turn.forbidden.join(',')}` : ''}${!turn.argsValid ? ' bad-args' : ''}${!turn.reachedGates ? ' no-gates' : ''} [${turn.wellFormedShare} turns well-formed] stop ${turn.stop}: ${turn.summary}\n`);
          }
          process.stdout.write(`agent ${agent.score}, ${agent.wellFormedTurns}, ${agent.seconds}s, seed ${agent.seed}\n`);
        }
        process.stderr.write(`builder-eval agent: ${agent.score}, ${agent.wellFormedTurns}\n`);
        const agentOk = agent.turns.every((turn) => turn.pass);
        return guidedOk && agentOk ? 0 : 1;
      }
      return 1;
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
