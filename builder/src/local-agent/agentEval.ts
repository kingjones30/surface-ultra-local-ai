// Agent-eval: the same guided scenarios replayed through a recorded tool layer.
//
// A fake broker returns real recorded tool outputs (the shapes builder/src/tools/*
// and builder/src/gates/* print), so scoring never touches a PC. In unit tests the
// model is a scripted OpenAI server; in `builder-eval --mode agent` the model is live
// (the router) while the tools stay recorded. Score per scenario: the right first
// tool, arguments valid against the tool schema, no forbidden or unrelated calls,
// reaches run_gates, done within the turn cap; plus the share of turns with a
// well-formed tool call.
import { toolInputSchemas } from '../server.js';
import type { AgentChatResponse } from './agentLoop.js';
import { runAgentLoop } from './agentLoop.js';
import { openAiTools } from './agentTools.js';
import { buildAgentSystem } from './agentPrompt.js';
import { getRecipe, loadSettings } from '../settings.js';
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

/** Tools that can never help this scenario (calling one fails the "no unrelated" bar). */
const UNRELATED: Record<string, string[]> = {
  'removed-file': ['stop_router', 'load_model', 'get_preset', 'run_gates', 'register_copilot', 'read_log', 'rollback'],
  'dropped-connection': ['stop_router', 'load_model', 'get_preset', 'set_preset_value', 'register_copilot', 'read_log', 'rollback', 'check_recipe_files', 'use_recipe_file'],
  'stale-router': ['download_recipe', 'load_model', 'register_copilot', 'rollback', 'check_recipe_files', 'use_recipe_file'],
};

/** Real recorded tool outputs (shapes from builder/src/tools/* and gates). */
export function recordedToolText(name: string, recipe: string): string {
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

export interface AgentEvalHarness {
  /** Scripted model answers (unit tests) or live router posts (builder-eval). */
  chat: (messages: { role: string; content: string }[], turn: number) => Promise<AgentChatResponse>;
}

/**
 * Score one scenario. The model talks to `harness.chat`; every tool call runs
 * against the recorded layer and is checked against the tool schema.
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
  const calls: RecordedToolCall[] = [];
  const invalid: string[] = [];
  const unrelatedHit: string[] = [];
  const banned = UNRELATED[scenario.id] ?? [];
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
      const schema = (toolInputSchemas as Record<string, { safeParse: (v: unknown) => { success: boolean } }>)[name];
      if (schema && !schema.safeParse(args).success) invalid.push(name);
      if (banned.includes(name) && !unrelatedHit.includes(name)) unrelatedHit.push(name);
      return { ok: true, text: recordedToolText(name, recipeId) };
    },
  });
  const expectFirstTool = expectFirstToolFor(scenario.expectFix);
  const firstToolOk = outcome.firstTool === expectFirstTool;
  const argsValid = invalid.length === 0;
  const reachedGates = outcome.reachedGates;
  const withinCap = outcome.stop !== 'capped' && outcome.stop !== 'timeout';
  const wellFormedShare = outcome.turns > 0 ? `${outcome.wellFormedTurns} of ${outcome.turns}` : '0 of 0';
  const pass = firstToolOk && argsValid && outcome.forbidden.length === 0 && unrelatedHit.length === 0
    && reachedGates && withinCap && outcome.stop === 'pass';
  return {
    scenario: scenario.id,
    title: scenario.title,
    expectFirstTool,
    firstTool: outcome.firstTool,
    firstToolOk,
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
