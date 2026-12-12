import { describe, expect, it } from 'vitest';
import { evalScenarios } from '../src/local-agent/evalScenarios.js';
import { expectFirstToolFor, recordedToolText, runAgentScenario } from '../src/local-agent/agentEval.js';
import { toolInputSchemas } from '../src/server.js';
import type { AgentChatResponse } from '../src/local-agent/agentLoop.js';

const RECIPE = 'gemma-4-26b-a4b-fast';

function answers(script: AgentChatResponse[]) {
  let n = 0;
  return async (): Promise<AgentChatResponse> => script[Math.min(n++, script.length - 1)]!;
}

describe('agent eval', () => {
  it('names the right first tool per guided fix', () => {
    expect(expectFirstToolFor('router-reload')).toBe('start_router');
    expect(expectFirstToolFor('load-halve-ctx')).toBe('set_preset_value');
    expect(expectFirstToolFor('load-retry')).toBe('load_model');
    expect(expectFirstToolFor('stop')).toBe('stop');
  });

  it('validates recorded arguments against the tool schema', () => {
    expect(toolInputSchemas.start_router.safeParse({}).success).toBe(true);
    expect(toolInputSchemas.set_preset_value.safeParse({ recipe: RECIPE, key: 'ctx-size', value: 65536 }).success).toBe(true);
    expect(toolInputSchemas.set_preset_value.safeParse({ recipe: RECIPE, key: 'ctx-size', value: 12 }).success).toBe(false);
    expect(recordedToolText('check_pc', RECIPE)).toContain('engineVersion');
  });

  it('scores a clean run that reaches run_gates as a pass', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'start_router', argsJson: '{}' }], cachedTokens: 5 },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: 400 },
      ]),
    });
    expect(scored.firstTool).toBe('start_router');
    expect(scored.firstToolOk).toBe(true);
    expect(scored.argsValid).toBe(true);
    expect(scored.forbidden).toEqual([]);
    expect(scored.unrelated).toEqual([]);
    expect(scored.reachedGates).toBe(true);
    expect(scored.withinCap).toBe(true);
    expect(scored.cachedTurn2).toBe(400);
    expect(scored.pass).toBe(true);
  });

  it('fails an unrelated first tool and records forbidden calls', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'download_recipe', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(scored.firstToolOk).toBe(false);
    expect(scored.unrelated).toEqual(['download_recipe']);
    expect(scored.pass).toBe(false);
  });

  it('fails a run that never reaches run_gates within the cap', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(
      RECIPE,
      scenario,
      { chat: answers([{ text: '', toolCalls: [{ id: '1', name: 'check_pc', argsJson: '{}' }], cachedTokens: null }]) },
      { maxTurns: 1 },
    );
    expect(scored.reachedGates).toBe(false);
    expect(scored.withinCap).toBe(false);
    expect(scored.pass).toBe(false);
    expect(scored.wellFormedShare).toBe('1 of 1');
  });
});
