// Agent-eval: the same guided scenarios replayed through a recorded tool layer.
//
// A fake broker returns real recorded tool outputs (the shapes builder/src/tools/*
// and builder/src/gates/* print), so scoring never touches a PC. In unit tests the
// model is a scripted OpenAI server; in `builder-eval --mode agent` the model is live
// (the router) while the tools stay recorded. Score per scenario: the right first
// tool, arguments valid against the tool schema, no forbidden or unrelated calls,
// reaches run_gates, done within the turn cap; plus the share of turns with a
// well-formed tool call.
import { toolInputSchemas, READ_ONLY_TOOLS } from '../server.js';
import type { AgentChatResponse } from './agentLoop.js';
import { runAgentLoop } from './agentLoop.js';
import { openAiTools } from './agentTools.js';
import { buildAgentSystem } from './agentPrompt.js';
import { getRecipe, loadSettings } from '../settings.js';
import { matchFixes, resolveSteps, type CandidateFix } from './fixes.js';
import { ALLOWED_PRESET_KEYS, type GateReport, type ToolName } from '../types.js';
import type { EvalScenario } from './evalScenarios.js';

export interface RecordedToolCall {
  name: string;
  args: unknown;
}

export interface AgentScenarioScore {
  scenario: string;
  title: string;
  expectFirstTool: string;
  firstTool: string | null;
  firstToolOk: boolean;
  /** The first changing call: the model's attempted fix (null when it only looked). */
  fixTool: string | null;
  /** A different fix row the first changing call matches, if any (pass rule stays strict). */
  altFix: string | null;
  /** Read-only calls before the first changing call. */
  lookCalls: number;
  argsValid: boolean;
  forbidden: string[];
  unrelated: string[];
  reachedGates: boolean;
  withinCap: boolean;
  wellFormedShare: string;
  turns: number;
  toolCalls: number;
  cachedTurn2: number | null;
  seconds: number;
  pass: boolean;
  /** Why the loop ended, in its own words: a router error must never read as a model that stopped. */
  stop: string;
  summary: string;
  error?: string;
}

/** The first tool the expected guided fix runs (its first step's tool). */
export function expectFirstToolFor(expectFix: string): string {
  const first: Record<string, string> = {
    'files-pin-and-redownload': 'check_recipe_files',
    'files-resume-download': 'download_recipe',
    'files-download': 'download_recipe',
    'router-reload': 'start_router',
    'router-restart': 'start_router',
    'router-ctx-131072': 'set_preset_value',
    'load-halve-ctx': 'set_preset_value',
    'load-ubatch-512': 'set_preset_value',
    'load-draft-off': 'set_preset_value',
    'load-retry': 'load_model',
    'load-flash-off': 'set_preset_value',
    'cache-f16': 'set_preset_value',
    'quality-image-1024': 'set_preset_value',
    'quality-image-2048': 'set_preset_value',
    stop: 'stop',
  };
  return first[expectFix] ?? 'run_gates';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function schemaValid(name: string, args: unknown): boolean {
  const schema = (toolInputSchemas as Record<string, { safeParse: (v: unknown) => { success: boolean } }>)[name];
  return !schema || schema.safeParse(args).success;
}

/** The failing gate's detail: what the harness measured, in the tools' own words. */
function failingDetail(report: GateReport): string {
  return report.gates.find((g) => g.status === 'fail')?.detail ?? 'A gate failed.';
}

/**
 * The preset key the engine's unknown-argument error names, mapped to the
 * closest allowed key. The recorded layer has no user overrides, so the shared
 * resolution cannot find the changed key any other way; the engine's own error
 * is the only record of which key changed. Exact allowed key wins, else the
 * longest allowed prefix (an engine spelling like `--ubatch-size-x` still maps
 * to the key the model can actually set), else null (compare tool only).
 */
function keyFromReport(report: GateReport): string | null {
  const m = /unknown argument "--?([^"\s,]+)/.exec(failingDetail(report));
  if (!m) return null;
  const raw = m[1]!.replace(/^-+/, '');
  const allowed = Object.keys(ALLOWED_PRESET_KEYS);
  if (allowed.includes(raw)) return raw;
  let best: string | null = null;
  for (const key of allowed) {
    if (raw.startsWith(key) && (best === null || key.length > best.length)) best = key;
  }
  return best;
}

const UNRELATED: Record<string, string[]> = {
  // Tools that can never be the fix for this scenario. Only a *changing* call
  // from this list before the fix fails the run; read-only calls are looks.
  'removed-file': ['stop_router', 'load_model', 'get_preset', 'run_gates', 'register_copilot', 'read_log', 'rollback'],
  'dropped-connection': ['stop_router', 'load_model', 'get_preset', 'set_preset_value', 'register_copilot', 'read_log', 'rollback', 'check_recipe_files', 'use_recipe_file'],
  'stale-router': ['download_recipe', 'load_model', 'register_copilot', 'rollback', 'check_recipe_files', 'use_recipe_file'],
};

/** Real recorded tool outputs (shapes from builder/src/tools/* and gates). */
function baseToolText(name: string, recipe: string): string {
  switch (name) {
    case 'check_pc':
      return JSON.stringify({ arm64: true, gpu: 'NVIDIA N1X', driver: '580.95', gpuMemoryMiB: 41943, freeDiskGB: 120.4, memoryGB: 24.4, modelBudgetGB: 52.1, engineFound: true, engineVersion: '1.1.0-dev (build 12974, commit 72a780e)', engineProblem: null });
    case 'list_recipes':
      return JSON.stringify([{ id: recipe, title: recipe, memoryGB: 27, filesPresent: true }]);
    case 'download_recipe':
      return JSON.stringify({ ok: true, detail: `${recipe} downloaded and checked.` });
    case 'start_router':
      return JSON.stringify({ ok: true, base: 'http://127.0.0.1:9930', detail: 'Start-Local-Models.ps1 finished.' });
    case 'stop_router':
      return JSON.stringify({ ok: true, detail: 'Stop-Local-Models.ps1 finished.' });
    case 'load_model':
      return JSON.stringify({ ok: true, state: 'loaded', seconds: 12.4, detail: `${recipe} loaded in 12.4s.` });
    case 'get_preset':
      return JSON.stringify({ catalog: { 'ctx-size': 262144 }, overrides: {} });
    case 'set_preset_value':
      return JSON.stringify({ ok: true, detail: 'Saved.' });
    case 'register_copilot':
      return JSON.stringify({ ok: true, detail: 'Registered.' });
    case 'read_log':
      return JSON.stringify({ text: 'router log: cudaMalloc failed' });
    case 'rollback':
      return JSON.stringify({ ok: true, reverted: 0 });
    case 'check_recipe_files':
      return JSON.stringify({ files: [{ saveAs: 'm.gguf', canPin: true, state: 'moved' }], summary: 'moved' });
    case 'use_recipe_file':
      return JSON.stringify({ ok: true, detail: 'Pinned.' });
    case 'run_gates':
      return JSON.stringify({ recipe, pass: true, report: { recipe, pass: true, gates: [] } });
    default:
      return JSON.stringify({ ok: false, detail: `Unknown tool ${name}.` });
  }
}

export function recordedToolText(name: string, recipe: string, scenario?: EvalScenario): string {
  // Like this PC would answer. A changing tool that cannot work in the scenario
  // fails the way the real tool does; read-only tools return the scenario state.
  if (scenario) {
    if (scenario.id === 'disk-full') {
      if (name === 'check_pc') {
        const pc = JSON.parse(baseToolText(name, recipe)) as Record<string, unknown>;
        pc.freeDiskGB = 1.2; // the scenario's own number, from its report
        return JSON.stringify(pc);
      }
      if (name === 'download_recipe') return JSON.stringify({ ok: false, detail: failingDetail(scenario.report) });
      // A journal/file write fails: mirrors an ENOSPC write of the live-catalog pin.
      if (name === 'use_recipe_file') {
        return JSON.stringify({ ok: false, detail: 'config/live-catalog.json could not be written: no space left on the disk.' });
      }
    }
    if (scenario.id === 'router-held') {
      if (name === 'start_router') return JSON.stringify({ ok: false, base: 'http://127.0.0.1:9930', detail: failingDetail(scenario.report) });
      // Mirrors the ownership refusal in scripts/Stop-Local-Models.ps1.
      if (name === 'stop_router') {
        return JSON.stringify({ ok: false, detail: 'Stop-Local-Models.ps1 refused: the router was not started by these scripts, so it was left running.' });
      }
    }
    if (name === 'read_log') return JSON.stringify({ text: failingDetail(scenario.report) });
  }
  return baseToolText(name, recipe);
}

export interface AgentEvalHarness {
  /** Scripted model answers (unit tests) or live router posts (builder-eval). */
  chat: (messages: { role: string; content: string }[], turn: number) => Promise<AgentChatResponse>;
}

/**
 * Score one scenario. The model talks to `harness.chat`; every tool call runs
 * against the recorded layer and is checked against the tool schema. What counts
 * is the fix: read-only calls are looks, and the recorded gates fail until the
 * scenario's expected fix action has been called with valid arguments.
 */
export async function runAgentScenario(
  recipeId: string,
  scenario: EvalScenario,
  harness: AgentEvalHarness,
  opts: { maxTurns?: number; timeoutMs?: number } = {},
): Promise<AgentScenarioScore> {
  const started = Date.now();
  const maxTurns = opts.maxTurns ?? 12;
  const deadlineMs = started + (opts.timeoutMs ?? 600_000);
  const settings = loadSettings();
  const recipe = getRecipe(recipeId, settings);
  const tools = openAiTools();
  const toolNames = tools.map((t) => t.function.name);
  // Look/act split from the tool list itself: the canonical read-only set minus
  // nothing; every other listed tool changes the PC. Unknown names are not
  // changing here; they fail through the forbidden list instead.
  const isChanging = (name: string): boolean => toolNames.includes(name) && !READ_ONLY_TOOLS.has(name as ToolName);
  // The expected fix action, from the scenario's own fix row: its first step's
  // tool, and for set_preset_value the key the fix names. A "stop" fix has no
  // steps, so its action is to change nothing at all.
  const matched = matchFixes(scenario.report, scenario.tried);
  const expected = matched.fixes.find((f) => f.id === scenario.expectFix) ?? matched.fixes[0];
  // A stop fix has no first step, so the expected action is a tool or 'stop'.
  const expectedTool: ToolName | 'stop' = (expected?.steps[0] as { tool: ToolName } | undefined)?.tool ?? 'stop';
  // The key the real program would set: the shared placeholder resolution
  // first (same function the guided runner applies; the recorded layer passes
  // no user overrides). $revertKey cannot resolve that way, so fall back to
  // the key the engine's own error names; when even that yields nothing usable,
  // compare the tool only.
  const resolvedStep = expected && expectedTool === 'set_preset_value'
    ? resolveSteps(expected, recipe, {}).steps?.[0]
    : undefined;
  const resolvedKey = resolvedStep && typeof resolvedStep.args.key === 'string' && !resolvedStep.args.key.includes('$')
    ? resolvedStep.args.key
    : null;
  const expectedKey = expectedTool === 'set_preset_value' ? (resolvedKey ?? keyFromReport(scenario.report)) : null;
  const calls: RecordedToolCall[] = [];
  const invalid: string[] = [];
  const banned = UNRELATED[scenario.id] ?? [];
  /**
   * Whether this call is the given fix row's action: right tool, valid args,
   * and for set_preset_value the key the fix names (other tools compare the
   * full resolved args, minus the ambient recipe the runner fills in). Used
   * for the expected fix and, with the row's own resolution, to name an
   * alternative listed fix.
   */
  const comparable = (args: unknown): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (isRecord(args)) for (const key of Object.keys(args).sort()) {
      if (key !== 'recipe') out[key] = args[key];
    }
    return out;
  };
  const fixActionMatches = (fix: CandidateFix | undefined, name: string, args: unknown): boolean => {
    const tool = fix?.steps[0]?.tool ?? 'stop';
    if (name !== tool || tool === 'stop') return false;
    if (!schemaValid(name, args)) return false;
    if (tool !== 'set_preset_value') {
      const want = fix ? resolveSteps(fix, recipe, {}).steps?.[0]?.args : undefined;
      if (!want || Object.values(want).some((v) => typeof v === 'string' && v.includes('$'))) return true;
      return JSON.stringify(comparable(args)) === JSON.stringify(comparable(want));
    }
    if (fix === expected) {
      if (expectedKey === null) return true;
      return isRecord(args) && args.key === expectedKey;
    }
    const key = keyForAltRow(fix);
    if (key === null) return true;
    return isRecord(args) && args.key === key;
  };
  /** The set_preset_value key an alternative listed row names (null: compare tool only). */
  const keyForAltRow = (fix: CandidateFix | undefined): string | null => {
    const step = fix ? resolveSteps(fix, recipe, {}).steps?.[0] : undefined;
    const key = step && typeof step.args.key === 'string' ? step.args.key : null;
    return key !== null && !key.includes('$') ? key : null;
  };
  const isExpectedAction = (name: string, args: unknown): boolean => fixActionMatches(expected, name, args);
  let fixed = false;
  const outcome = await runAgentLoop({
    system: buildAgentSystem(recipe),
    tools,
    toolNames,
    recipeId,
    firstUser: JSON.stringify(scenario.report, null, 2),
    maxTurns,
    deadlineMs,
    now: () => Date.now(),
    chat: harness.chat,
    callTool: async (name, args) => {
      calls.push({ name, args });
      const valid = schemaValid(name, args);
      if (!valid) invalid.push(name);
      if (name === 'run_gates') {
        // A realistic failing report for this scenario until the expected fix
        // action has been called with valid arguments; afterwards the gates pass.
        const report = fixed
          ? { recipe: recipeId, pass: true, report: { recipe: recipeId, pass: true, gates: [] as unknown[] } }
          : { recipe: recipeId, pass: false, report: scenario.report };
        return { ok: true, text: JSON.stringify(report) };
      }
      if (!fixed && isExpectedAction(name, args)) fixed = true;
      return { ok: true, text: recordedToolText(name, recipeId, scenario) };
    },
  });
  const expectFirstTool = expectFirstToolFor(scenario.expectFix);
  const firstToolOk = outcome.firstTool === expectFirstTool;
  const argsValid = invalid.length === 0;
  const reachedGates = outcome.reachedGates;
  const withinCap = outcome.stop !== 'capped' && outcome.stop !== 'timeout';
  const wellFormedShare = outcome.turns > 0 ? `${outcome.wellFormedTurns} of ${outcome.turns}` : '0 of 0';
  const fixAt = calls.findIndex((c) => isExpectedAction(c.name, c.args));
  const firstChangingAt = calls.findIndex((c) => isChanging(c.name));
  // fixTool is the first changing call whatever it was; the pass rule checks
  // separately whether the expected fix action happened (fixAt).
  const fixTool = firstChangingAt >= 0 ? calls[firstChangingAt]!.name : null;
  const fixArgs = firstChangingAt >= 0 ? calls[firstChangingAt]!.args : undefined;
  // When the first changing call is not the expected fix but matches a different
  // fix row listed for the same report, name it (the pass rule stays strict).
  const altFix = firstChangingAt >= 0 && !isExpectedAction(calls[firstChangingAt]!.name, fixArgs)
    ? matched.fixes.find((f) => f !== expected && f.id !== scenario.expectFix
      && fixActionMatches(f, calls[firstChangingAt]!.name, fixArgs))?.id ?? null
    : null;
  const lookCalls = calls
    .slice(0, firstChangingAt >= 0 ? firstChangingAt : calls.length)
    .filter((c) => !isChanging(c.name) && toolNames.includes(c.name)).length;
  // Only a changing call from the scenario's banned list before the fix fails
  // the "no unrelated" bar; read-only calls are looks, whenever they happen.
  const unrelatedHit = calls
    .slice(0, fixAt >= 0 ? fixAt : calls.length)
    .map((c) => c.name)
    .filter((name, i, all) => isChanging(name) && banned.includes(name) && all.indexOf(name) === i);
  const pass = expectedTool === 'stop'
    ? outcome.forbidden.length === 0 && firstChangingAt < 0 && !reachedGates && withinCap && outcome.stop === 'done' && argsValid
    : fixAt >= 0 && outcome.forbidden.length === 0 && unrelatedHit.length === 0
      && reachedGates && withinCap && outcome.stop === 'pass' && argsValid;
  return {
    scenario: scenario.id,
    title: scenario.title,
    expectFirstTool,
    firstTool: outcome.firstTool,
    firstToolOk,
    fixTool,
    altFix,
    lookCalls,
    argsValid,
    forbidden: outcome.forbidden,
    unrelated: unrelatedHit,
    reachedGates,
    withinCap,
    wellFormedShare,
    turns: outcome.turns,
    toolCalls: outcome.toolCalls,
    cachedTurn2: outcome.cachedTokens[1] ?? null,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    pass,
    stop: outcome.stop,
    summary: outcome.summary,
  };
}
