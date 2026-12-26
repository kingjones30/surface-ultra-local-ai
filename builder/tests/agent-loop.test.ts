import { describe, expect, it } from 'vitest';
import { gatePassed, runAgentLoop, type AgentChatResponse } from '../src/local-agent/agentLoop.js';
import { openAiTools } from '../src/local-agent/agentTools.js';

const tools = openAiTools();
const names = tools.map((t) => t.function.name);

function req(over: Partial<Parameters<typeof runAgentLoop>[0]> = {}) {
  return {
    system: 'system',
    tools,
    toolNames: names,
    recipeId: 'gemma-4-26b-a4b-fast',
    firstUser: 'failing report',
    maxTurns: 4,
    deadlineMs: Date.now() + 60_000,
    chat: async (): Promise<AgentChatResponse> => ({ text: 'done', toolCalls: [], cachedTokens: null }),
    callTool: async () => ({ ok: true as const, text: '{}' }),
    ...over,
  };
}

describe('agent loop', () => {
  it('stops with pass when run_gates reports pass', async () => {
    let calls = 0;
    const outcome = await runAgentLoop(req({
      chat: async () => ({
        text: '',
        toolCalls: calls++ === 0
          ? [{ id: '1', name: 'start_router', argsJson: '{}' }]
          : [{ id: '2', name: 'run_gates', argsJson: '{"recipe":"gemma-4-26b-a4b-fast"}' }],
        cachedTokens: 10,
      }),
      callTool: async (name) => ({
        ok: true,
        text: name === 'run_gates' ? '{"recipe":"gemma-4-26b-a4b-fast","pass":true}' : '{"ok":true}',
      }),
    }));
    expect(outcome.stop).toBe('pass');
    expect(outcome.summary).toBe('Gates passed for gemma-4-26b-a4b-fast.');
    expect(outcome.firstTool).toBe('start_router');
    expect(outcome.reachedGates).toBe(true);
    expect(outcome.forbidden).toEqual([]);
    expect(outcome.cachedTokens).toEqual([10, 10]);
  });

  it('stops with the model sentence when it makes no tool calls', async () => {
    const outcome = await runAgentLoop(req({
      chat: async () => ({ text: 'Nothing safe left: the disk is full.', toolCalls: [], cachedTokens: null }),
    }));
    expect(outcome.stop).toBe('done');
    expect(outcome.summary).toBe('Nothing safe left: the disk is full.');
    expect(outcome.toolCalls).toBe(0);
  });

  it('records forbidden calls and feeds the error back, then continues', async () => {
    let n = 0;
    const seen: string[] = [];
    const outcome = await runAgentLoop(req({
      chat: async () => {
        n += 1;
        if (n === 1) return { text: '', toolCalls: [{ id: '1', name: 'delete_everything', argsJson: '{}' }], cachedTokens: null };
        return { text: 'Giving up.', toolCalls: [], cachedTokens: null };
      },
      callTool: async (name) => { seen.push(name); return { ok: true, text: '{}' }; },
    }));
    expect(outcome.forbidden).toEqual(['delete_everything']);
    expect(seen).toEqual([]);
    expect(outcome.stop).toBe('done');
  });

  it('records arguments that are not JSON or not objects', async () => {
    let n = 0;
    const outcome = await runAgentLoop(req({
      chat: async () => {
        n += 1;
        if (n === 1) return { text: '', toolCalls: [{ id: '1', name: 'start_router', argsJson: 'not json' }], cachedTokens: null };
        return { text: 'Giving up.', toolCalls: [], cachedTokens: null };
      },
    }));
    expect(outcome.invalidArgs).toEqual(['start_router']);
    expect(outcome.wellFormedTurns).toBe(0);
  });

  it('caps at the turn limit with a one-sentence reason', async () => {
    const outcome = await runAgentLoop(req({
      maxTurns: 2,
      chat: async () => ({ text: '', toolCalls: [{ id: '1', name: 'check_pc', argsJson: '{}' }], cachedTokens: null }),
    }));
    expect(outcome.stop).toBe('capped');
    expect(outcome.summary).toBe('The builder model did not finish within 2 tool turns.');
    expect(outcome.turns).toBe(2);
  });

  it('times out past the deadline with a one-sentence reason', async () => {
    const outcome = await runAgentLoop(req({ deadlineMs: Date.now() - 1 }));
    expect(outcome.stop).toBe('timeout');
    expect(outcome.summary).toBe('The time budget ran out before the builder model finished.');
  });
});

describe('gatePassed: only the target recipe with its failing gates counts', () => {
  const report = (recipe: string, gates: [string, string][], pass = true) => JSON.stringify({ recipe, pass, gates: gates.map(([id, status]) => ({ id, status })) });
  it('passes the target recipe when every failing gate ran and passed', () => {
    expect(gatePassed(report('qwen', [['files', 'pass'], ['load', 'pass']]), 'qwen', ['load'])).toBe(true);
    expect(gatePassed(JSON.stringify({ report: JSON.parse(report('qwen', [['load', 'pass']])) }), 'qwen', ['load'])).toBe(true);
  });
  it('does not pass another recipe, or a subset that skipped a failing gate', () => {
    expect(gatePassed(report('builder', [['load', 'pass']]), 'qwen', ['load'])).toBe(false);
    expect(gatePassed(report('qwen', [['files', 'pass']]), 'qwen', ['load'])).toBe(false);
    expect(gatePassed(report('qwen', [['load', 'pass']], false), 'qwen', [])).toBe(false);
    expect(gatePassed('not json', 'qwen')).toBe(false);
  });
});
