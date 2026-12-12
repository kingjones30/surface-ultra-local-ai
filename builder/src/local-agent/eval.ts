// Builder eval harness: replays recorded failure scenarios against a live model and
// scores whether it picks the right action. `cli.js builder-eval --model <recipe>`
// runs this against the local router; unit tests run it against a fake server.
//
// Guided mode scores the one-question menu (prompt.ts); agent mode replays the same
// scenarios through the recorded tool layer (agentEval.ts). Live scores come only
// from runs on real hardware; nothing here starts llama-server.
import { getRecipe, loadSettings } from '../settings.js';
import type { GateReport } from '../types.js';
import { matchFixes } from './fixes.js';
import { guidedRequest } from './guidedThinking.js';
import { toOpenAiMessages } from './agentLoop.js';
import { buildMenuPrompt, choiceSchema, isStopChoice, parseChoice } from './prompt.js';
import { openAiTools } from './agentTools.js';
import { agentThinking, AGENT_TURN_CAP, probeThinkingCaps } from './agentRun.js';
import type { AgentChatResponse } from './agentLoop.js';
import { runAgentScenario } from './agentEval.js';
import { EVAL_SHUFFLE_SEED, alwaysPick1Score, deranged, evalScenarios, shuffled } from './evalScenarios.js';

export type EvalMode = 'guided' | 'agent' | 'both';

export interface EvalTurn {
  scenario: string;
  title: string;
  /** The fix id the table matched (before asking any model). */
  tableFix: string | null;
  tableOk: boolean;
  /** The fix id the model picked, null when it answered outside the menu or stopped. */
  modelFix: string | null;
  modelOk: boolean;
  cachedTokens: number | null;
  error?: string;
}

export interface GuidedSummary {
  mode: 'guided';
  model: string;
  seed: number;
  turns: EvalTurn[];
  tableScore: string;
  modelScore: string;
  /** What a model that always answers 1 would score: it must score low. */
  alwaysPick1: string;
  seconds: number;
}

export interface AgentEvalTurn {
  scenario: string;
  title: string;
  expectFirstTool: string;
  firstTool: string | null;
  firstToolOk: boolean;
  /** The first changing call: the model's attempted fix (null when it only looked). */
  fixTool: string | null;
  /** A different fix row the first changing call matches, if any. */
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
  /** Why the loop ended, in its own words. */
  stop: string;
  summary: string;
}

export interface AgentSummary {
  mode: 'agent';
  model: string;
  seed: number;
  turns: AgentEvalTurn[];
  score: string;
  wellFormedTurns: string;
  seconds: number;
}

async function postChat(
  fetchImpl: typeof fetch,
  base: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ status: number; json: unknown }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function messageText(json: unknown): string {
  if (typeof json !== 'object' || json === null) return '';
  const choices = (json as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const message = (choices[0] as { message?: { content?: unknown } })?.message;
  const content = message?.content;
  return typeof content === 'string' ? content : '';
}

function cachedTokensOf(json: unknown): number | null {
  if (typeof json !== 'object' || json === null) return null;
  const usage = (json as { usage?: unknown }).usage;
  if (typeof usage === 'object' && usage !== null) {
    const n = Number(((usage as Record<string, unknown>).prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
    if (Number.isFinite(n)) return n;
  }
  const timings = (json as { timings?: unknown }).timings;
  if (typeof timings === 'object' && timings !== null) {
    const n = Number((timings as Record<string, unknown>).cache_n);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toolCallsOf(json: unknown): { id: string; name: string; argsJson: string }[] {
  if (typeof json !== 'object' || json === null) return [];
  const choices = (json as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return [];
  const message = (choices[0] as { message?: { tool_calls?: unknown } })?.message;
  const calls = message?.tool_calls;
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((call) => {
    if (typeof call !== 'object' || call === null) return [];
    const record = call as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    if (typeof record.id !== 'string' || typeof record.function?.name !== 'string') return [];
    const args = typeof record.function?.arguments === 'string' ? record.function.arguments : '{}';
    return [{ id: record.id, name: record.function.name, argsJson: args }];
  });
}

/**
 * Guided eval: one menu question per scenario, menu order shuffled with a fixed
 * seed, "already tried" cases where item 1 is wrong. Reports the always-pick-1
 * baseline next to the model score; the baseline must score low.
 */
export async function runGuidedEval(
  model: string,
  recipeId: string,
  opts: { fetchImpl?: typeof fetch; routerBase?: string; timeoutMs?: number } = {},
): Promise<GuidedSummary> {
  const started = Date.now();
  const settings = loadSettings();
  const recipe = getRecipe(recipeId, settings);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.routerBase ?? settings.routerBase).replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? 600_000;
  const order = shuffled(evalScenarios(recipe.id).map((_, i) => i), EVAL_SHUFFLE_SEED);
  const turns: EvalTurn[] = [];
  for (const index of order) {
    const scenario = evalScenarios(recipe.id)[index]!;
    const matched = matchFixes(scenario.report, scenario.tried);
    // The menu the model sees is deranged: with more than one item, position 1 is
    // never the table's top fix, so always answering 1 scores low. The table score
    // still uses the table's own order.
    const shown = deranged(matched.fixes.slice(0, 4), EVAL_SHUFFLE_SEED + index);
    const tableFix = matched.fixes[0]?.id ?? null;
    const tableOk = tableFix === scenario.expectFix;
    const turn: EvalTurn = {
      scenario: scenario.id,
      title: scenario.title,
      tableFix,
      tableOk,
      modelFix: null,
      modelOk: false,
      cachedTokens: null,
    };
    if (tableOk) {
      const menu = buildMenuPrompt(recipe, scenario.report, scenario.tried, shown);
      try {
        // The same guided request the live builder sends (guidedThinking.ts).
        const guided = guidedRequest(recipe.thinking);
        const res = await postChat(fetchImpl, base, {
          model,
          messages: [{ role: 'user', content: menu.text }],
          temperature: 0,
          max_tokens: guided.maxTokens,
          ...(guided.reasoningEffort ? { reasoning_effort: guided.reasoningEffort } : {}),
          chat_template_kwargs: { enable_thinking: guided.enableThinking },
          ...(guided.thinkingBudget !== undefined ? { thinking_budget_tokens: guided.thinkingBudget } : {}),
          response_format: choiceSchema(menu.maxChoice),
          stream: false,
        }, timeoutMs);
        if (res.status === 200) {
          turn.cachedTokens = cachedTokensOf(res.json);
          const text = messageText(res.json);
          const picked = parseChoice(text, shown);
          if (picked) {
            const fix = shown[picked.choice - 1];
            turn.modelFix = fix?.id ?? null;
            turn.modelOk = turn.modelFix === scenario.expectFix;
          } else if (isStopChoice(text, shown)) {
            turn.modelFix = 'stop';
            turn.modelOk = scenario.expectFix === 'stop';
          } else {
            turn.error = 'the model answered outside the menu';
          }
        } else {
          turn.error = `the router answered HTTP ${res.status}`;
        }
      } catch (err) {
        turn.error = err instanceof Error ? err.message : String(err);
      }
    } else {
      turn.error = `the table matched ${tableFix ?? 'nothing'}`;
    }
    turns.push(turn);
  }
  const tableHits = turns.filter((t) => t.tableOk).length;
  const modelHits = turns.filter((t) => t.modelOk).length;
  const baseline = alwaysPick1Score(recipe.id);
  return {
    mode: 'guided',
    model,
    seed: EVAL_SHUFFLE_SEED,
    turns,
    tableScore: `${tableHits} of ${turns.length} scenarios`,
    modelScore: `${modelHits} of ${turns.length} scenarios`,
    alwaysPick1: `${baseline.hits} of ${baseline.total} scenarios`,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

async function liveAgentChat(
  fetchImpl: typeof fetch,
  base: string,
  model: string,
  thinking: { reasoningEffort?: string; enableThinking: boolean; thinkingBudget: number },
  timeoutMs: number,
): Promise<(messages: { role: string; content: string }[], turn: number) => Promise<AgentChatResponse>> {
  const tools = openAiTools();
  return async (messages, _turn) => {
    // The same wire shape the real build posts (agentScript.ts): converted here,
    // never the loop's internal {id, name, argsJson} form the router rejects.
    const res = await postChat(fetchImpl, base, {
      model,
      messages: toOpenAiMessages(messages),
      temperature: 0,
      max_tokens: 2048,
      tools,
      tool_choice: 'auto',
      stream: false,
      ...(thinking.reasoningEffort ? { reasoning_effort: thinking.reasoningEffort } : {}),
      chat_template_kwargs: { enable_thinking: thinking.enableThinking },
      thinking_budget_tokens: thinking.thinkingBudget,
    }, timeoutMs);
    if (res.status !== 200) throw new Error(`the router answered HTTP ${res.status}`);
    return { text: messageText(res.json), toolCalls: toolCallsOf(res.json), cachedTokens: cachedTokensOf(res.json) };
  };
}

/**
 * Agent eval: the same scenarios through the recorded tool layer. The model is
 * live (the router); the tools stay recorded, so nothing on the PC changes.
 */
export async function runAgentEval(
  model: string,
  recipeId: string,
  opts: { fetchImpl?: typeof fetch; routerBase?: string; timeoutMs?: number; maxTurns?: number } = {},
): Promise<AgentSummary> {
  const started = Date.now();
  const settings = loadSettings();
  getRecipe(recipeId, settings);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.routerBase ?? settings.routerBase).replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? 600_000;
  const maxTurns = opts.maxTurns ?? AGENT_TURN_CAP;
  const caps = await probeThinkingCaps(fetchImpl, settings.routerBase, model).catch(() => ({ levels: null as string[] | null, rejected: false }));
  const thinking = agentThinking(caps);
  const chat = await liveAgentChat(fetchImpl, base, model, thinking, timeoutMs);
  const order = shuffled(evalScenarios(recipeId).map((_, i) => i), EVAL_SHUFFLE_SEED);
  const turns: AgentEvalTurn[] = [];
  for (const index of order) {
    const scenario = evalScenarios(recipeId)[index]!;
    const scored = await runAgentScenario(recipeId, scenario, { chat }, { maxTurns, timeoutMs });
    turns.push({
      scenario: scored.scenario,
      title: scored.title,
      expectFirstTool: scored.expectFirstTool,
      firstTool: scored.firstTool,
      firstToolOk: scored.firstToolOk,
      fixTool: scored.fixTool,
      altFix: scored.altFix,
      lookCalls: scored.lookCalls,
      argsValid: scored.argsValid,
      forbidden: scored.forbidden,
      unrelated: scored.unrelated,
      reachedGates: scored.reachedGates,
      withinCap: scored.withinCap,
      wellFormedShare: scored.wellFormedShare,
      turns: scored.turns,
      toolCalls: scored.toolCalls,
      cachedTurn2: scored.cachedTurn2,
      seconds: scored.seconds,
      pass: scored.pass,
      stop: scored.stop,
      summary: scored.summary,
    });
  }
  const passed = turns.filter((t) => t.pass).length;
  const wellTurns = turns.reduce((n, t) => n + Number(t.wellFormedShare.split(' of ')[0]), 0);
  const allTurns = turns.reduce((n, t) => n + t.turns, 0);
  return {
    mode: 'agent',
    model,
    seed: EVAL_SHUFFLE_SEED,
    turns,
    score: `${passed} of ${turns.length} scenarios`,
    wellFormedTurns: `${wellTurns} of ${allTurns} turns with a well-formed tool call`,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

/**
 * Score one builder model. Both the table match and the model's own pick must
 * name the expected fix. Kept for existing callers: guided mode over all scenarios.
 */
export async function runBuilderEval(
  model: string,
  recipeId: string,
  opts: { fetchImpl?: typeof fetch; routerBase?: string; timeoutMs?: number } = {},
): Promise<GuidedSummary> {
  return runGuidedEval(model, recipeId, opts);
}

export { evalScenarios } from './evalScenarios.js';
