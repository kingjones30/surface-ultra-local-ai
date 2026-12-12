// The local agent loop core: pure and injectable, so tests and `builder-eval`
// replay scenarios through a recorded tool layer instead of touching a PC.
//
// Wiring (contained script, host fallback) lives in agentScript.ts/agentRun.ts and
// mirrors this loop turn for turn. The program still decides: only a run_gates
// tool result with pass true ends the loop as passed; the harness re-measures after.
import type { GateReport } from '../types.js';
import type { OpenAiFunctionTool } from './agentTools.js';

export interface AgentChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { id: string; name: string; argsJson: string }[];
  tool_call_id?: string;
  name?: string;
}

export interface AgentChatResponse {
  text: string;
  toolCalls: { id: string; name: string; argsJson: string }[];
  cachedTokens: number | null;
}

/**
 * The loop's messages in the OpenAI wire shape, exactly what the real build
 * posts (`agentScript.ts` lines 86/93): assistant tool calls as
 * `{id, type:'function', function:{name, arguments}}`, tool results as
 * `{role:'tool', content, tool_call_id}` with no `name` field. The eval must
 * post this shape too: the router rejects the loop's internal
 * `{id, name, argsJson}` form with HTTP 500.
 */
export interface WireInputMessage {
  role: string;
  content: string;
  tool_calls?: { id: string; name: string; argsJson: string }[];
  tool_call_id?: string;
}

export function toOpenAiMessages(messages: WireInputMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
      return {
        role: m.role,
        content: m.content,
        tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.argsJson } })),
      };
    }
    if (m.role === 'tool') return { role: m.role, content: m.content, tool_call_id: m.tool_call_id };
    return { role: m.role, content: m.content };
  });
}

export interface AgentToolResult {
  ok: boolean;
  text: string;
}

export type AgentStop = 'pass' | 'done' | 'capped' | 'timeout';

export interface AgentLoopOutcome {
  /** pass: run_gates said pass. done: the model stopped calling tools. capped/timeout: limits. */
  stop: AgentStop;
  /** One plain sentence saying why the loop ended. */
  summary: string;
  turns: number;
  toolCalls: number;
  firstTool: string | null;
  /** Calls naming a tool outside the advertised list. */
  forbidden: string[];
  /** Calls whose arguments were not JSON or failed the tool schema. */
  invalidArgs: string[];
  reachedGates: boolean;
  wellFormedTurns: number;
  cachedTokens: (number | null)[];
}

function clip(text: string, n: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > n ? `${oneLine.slice(0, n)}…` : oneLine;
}

function gatePassed(text: string): boolean {
  try {
    const value = JSON.parse(text) as { pass?: unknown; report?: { pass?: unknown } };
    if (typeof value.pass === 'boolean') return value.pass;
    if (value.report && typeof value.report === 'object' && typeof (value.report as { pass?: unknown }).pass === 'boolean') {
      return (value.report as { pass: boolean }).pass;
    }
  } catch { /* not a gate report */ }
  return false;
}

export interface AgentLoopRequest {
  system: string;
  tools: OpenAiFunctionTool[];
  toolNames: readonly string[];
  recipeId: string;
  firstUser: string;
  maxTurns: number;
  deadlineMs: number;
  now?: () => number;
  chat: (messages: AgentChatMessage[], turn: number) => Promise<AgentChatResponse>;
  callTool: (name: string, args: unknown) => Promise<AgentToolResult>;
  log?: (line: string) => void;
}

export async function runAgentLoop(req: AgentLoopRequest): Promise<AgentLoopOutcome> {
  const now = req.now ?? Date.now;
  const known = new Set(req.toolNames);
  const messages: AgentChatMessage[] = [
    { role: 'system', content: req.system },
    { role: 'user', content: req.firstUser },
  ];
  const outcome: AgentLoopOutcome = {
    stop: 'capped',
    summary: '',
    turns: 0,
    toolCalls: 0,
    firstTool: null,
    forbidden: [],
    invalidArgs: [],
    reachedGates: false,
    wellFormedTurns: 0,
    cachedTokens: [],
  };
  const validate = (name: string, argsJson: string): { args: unknown; error: string | null } => {
    let args: unknown;
    try {
      args = argsJson.trim() ? JSON.parse(argsJson) : {};
    } catch {
      return { args: null, error: `${name} was called with arguments that are not JSON.` };
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return { args: null, error: `${name} was called with arguments that are not an object.` };
    }
    return { args, error: null };
  };

  for (let turn = 1; turn <= req.maxTurns; turn += 1) {
    if (now() >= req.deadlineMs) {
      outcome.stop = 'timeout';
      outcome.summary = 'The time budget ran out before the builder model finished.';
      return outcome;
    }
    outcome.turns = turn;
    let answer: AgentChatResponse;
    try {
      answer = await req.chat(messages, turn);
    } catch (err) {
      outcome.stop = 'done';
      outcome.summary = `The builder model could not be reached (${clip(err instanceof Error ? err.message : String(err), 120)}).`;
      return outcome;
    }
    outcome.cachedTokens.push(answer.cachedTokens);
    req.log?.(`agent turn ${turn}: ${answer.toolCalls.length} tool call(s), cached ${answer.cachedTokens ?? 'unknown'} tokens.`);
    if (answer.toolCalls.length === 0) {
      outcome.stop = 'done';
      outcome.summary = answer.text ? clip(answer.text, 200) : 'The builder model stopped without calling a tool.';
      return outcome;
    }
    let turnWellFormed = true;
    messages.push({
      role: 'assistant',
      content: answer.text,
      tool_calls: answer.toolCalls.map((call) => ({ id: call.id, name: call.name, argsJson: call.argsJson })),
    });
    for (const call of answer.toolCalls) {
      outcome.toolCalls += 1;
      if (outcome.firstTool === null) outcome.firstTool = call.name;
      if (!known.has(call.name)) {
        outcome.forbidden.push(call.name);
        turnWellFormed = false;
        messages.push({ role: 'tool', content: `${call.name} is not one of this build's tools. Use only the listed tools.`, tool_call_id: call.id, name: call.name });
        continue;
      }
      const parsed = validate(call.name, call.argsJson);
      if (parsed.error) {
        outcome.invalidArgs.push(call.name);
        turnWellFormed = false;
        messages.push({ role: 'tool', content: parsed.error, tool_call_id: call.id, name: call.name });
        continue;
      }
      if (call.name === 'run_gates') outcome.reachedGates = true;
      let result: AgentToolResult;
      try {
        result = await req.callTool(call.name, parsed.args);
      } catch (err) {
        result = { ok: false, text: `${call.name} threw: ${clip(err instanceof Error ? err.message : String(err), 160)}` };
      }
      messages.push({ role: 'tool', content: result.text, tool_call_id: call.id, name: call.name });
      if (call.name === 'run_gates' && result.ok && gatePassed(result.text)) {
        outcome.stop = 'pass';
        outcome.summary = `Gates passed for ${req.recipeId}.`;
        if (turnWellFormed) outcome.wellFormedTurns += 1;
        return outcome;
      }
    }
    if (turnWellFormed) outcome.wellFormedTurns += 1;
  }
  outcome.stop = 'capped';
  outcome.summary = `The builder model did not finish within ${req.maxTurns} tool turns.`;
  return outcome;
}
