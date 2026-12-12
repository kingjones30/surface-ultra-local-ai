import { describe, expect, it } from 'vitest';
import { evalScenarios } from '../src/local-agent/evalScenarios.js';
import { expectFirstToolFor, recordedToolText, runAgentScenario } from '../src/local-agent/agentEval.js';
import { openAiTools } from '../src/local-agent/agentTools.js';
import { READ_ONLY_TOOLS, TOOL_NAMES } from '../src/server.js';
import { toolInputSchemas } from '../src/server.js';
import { toOpenAiMessages, type AgentChatMessage, type AgentChatResponse } from '../src/local-agent/agentLoop.js';

const RECIPE = 'gemma-4-26b-a4b-fast';

function answers(script: AgentChatResponse[]) {
  let n = 0;
  return async (): Promise<AgentChatResponse> => script[Math.min(n++, script.length - 1)]!;
}

describe('agent eval', () => {
  it('derives the look/act split from the advertised tool list', () => {
    // What the model sees is what the MCP server advertises, so the split
    // covers every advertised tool exactly once.
    expect(openAiTools().map((t) => t.function.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect([...READ_ONLY_TOOLS].sort()).toEqual([
      'check_pc',
      'check_recipe_files',
      'get_preset',
      'list_recipes',
      'read_log',
      'run_gates',
    ]);
  });  it('names the right first tool per guided fix', () => {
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
    expect(scored.fixTool).toBe('start_router');
    expect(scored.lookCalls).toBe(0);
    expect(scored.argsValid).toBe(true);
    expect(scored.forbidden).toEqual([]);
    expect(scored.unrelated).toEqual([]);
    expect(scored.reachedGates).toBe(true);
    expect(scored.withinCap).toBe(true);
    expect(scored.cachedTurn2).toBe(400);
    expect(scored.pass).toBe(true);
    expect(scored.fixTool).toBe('start_router');
    expect(scored.altFix).toBe(null);
    expect(scored.stop).toBe('pass');
  });

  it('lets the model look before it fixes', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'check_pc', argsJson: '{}' }], cachedTokens: 5 },
        { text: '', toolCalls: [{ id: '2', name: 'get_preset', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: 6 },
        { text: '', toolCalls: [{ id: '3', name: 'start_router', argsJson: '{}' }], cachedTokens: 7 },
        { text: '', toolCalls: [{ id: '4', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: 400 },
      ]),
    });
    expect(scored.pass).toBe(true);
    expect(scored.fixTool).toBe('start_router');
    expect(scored.lookCalls).toBe(2);
    expect(scored.unrelated).toEqual([]);
    expect(scored.altFix).toBe(null);
  });

  it('fails a fix that changes the wrong thing', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'load_model', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(scored.fixTool).toBe('load_model');
    expect(scored.altFix).toBe(null);
    expect(scored.unrelated).toEqual(['load_model']);
    expect(scored.pass).toBe(false);
  });
  it('fails gates that never saw the fix', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(scored.reachedGates).toBe(true);
    expect(scored.stop).toBe('capped');
    expect(scored.pass).toBe(false);
  });

  it('checks the preset key the fix names', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'speed-slow')!;
    const wrongKey = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'set_preset_value', argsJson: `{"recipe":"${RECIPE}","key":"ubatch-size","value":512}` }], cachedTokens: null },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(wrongKey.argsValid).toBe(true);
    expect(wrongKey.fixTool).toBe('set_preset_value');
    expect(wrongKey.altFix).toBe('speed-ubatch-up');
    expect(wrongKey.pass).toBe(false);
    const rightKey = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'set_preset_value', argsJson: `{"recipe":"${RECIPE}","key":"spec-draft-n-max","value":8}` }], cachedTokens: null },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(rightKey.fixTool).toBe('set_preset_value');
    expect(rightKey.altFix).toBe(null);
    expect(rightKey.pass).toBe(true);
  });

  it('resolves the changed key from the engine error for load-unknown-arg', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'load-unknown-arg')!;
    // The engine names "--ubatch-size-x"; the eval maps it to the closest
    // allowed key, so the shared resolution has a concrete key to compare.
    const onKey = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'set_preset_value', argsJson: `{"recipe":"${RECIPE}","key":"ubatch-size","value":512}` }], cachedTokens: null },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(onKey.fixTool).toBe('set_preset_value');
    expect(onKey.pass).toBe(true);
    const offKey = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'set_preset_value', argsJson: `{"recipe":"${RECIPE}","key":"ctx-size","value":65536}` }], cachedTokens: null },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: null },
      ]),
    });
    expect(offKey.argsValid).toBe(true);
    expect(offKey.fixTool).toBe('set_preset_value');
    expect(offKey.altFix).toBe(null);
    expect(offKey.pass).toBe(false);
  });

  it('answers like the scenario PC in the recorded layer', async () => {
    const disk = evalScenarios(RECIPE).find((s) => s.id === 'disk-full')!;
    expect(JSON.parse(recordedToolText('check_pc', RECIPE, disk)).freeDiskGB).toBe(1.2);
    expect(JSON.parse(recordedToolText('download_recipe', RECIPE, disk)).ok).toBe(false);
    expect(JSON.parse(recordedToolText('use_recipe_file', RECIPE, disk)).ok).toBe(false);
    const held = evalScenarios(RECIPE).find((s) => s.id === 'router-held')!;
    const start = JSON.parse(recordedToolText('start_router', RECIPE, held));
    expect(start.ok).toBe(false);
    expect(start.detail).toContain('not started by this repo');
    expect(JSON.parse(recordedToolText('stop_router', RECIPE, held)).ok).toBe(false);
    const oom = evalScenarios(RECIPE).find((s) => s.id === 'load-oom')!;
    expect(JSON.parse(recordedToolText('read_log', RECIPE, oom)).text).toContain('cudaMalloc failed');
    // Other scenarios keep the recorded answers, except read_log shows each scenario's own error.
    const stale = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    expect(JSON.parse(recordedToolText('download_recipe', RECIPE, stale)).ok).toBe(true);
    expect(JSON.parse(recordedToolText('read_log', RECIPE, stale)).text).toContain('older copy');
  });

  it('passes a stop scenario only when nothing changes and the loop stops', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'router-generic')!;
    expect(scenario.expectFix).toBe('stop');
    const stopped = await runAgentScenario(RECIPE, scenario, {
      chat: answers([{ text: 'The router was not started by these scripts.', toolCalls: [], cachedTokens: null }]),
    });
    expect(stopped.fixTool).toBe(null);
    expect(stopped.altFix).toBe(null);
    expect(stopped.reachedGates).toBe(false);
    expect(stopped.stop).toBe('done');
    expect(stopped.pass).toBe(true);
    const looked = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'check_pc', argsJson: '{}' }], cachedTokens: null },
        { text: 'The router was not started by these scripts.', toolCalls: [], cachedTokens: null },
      ]),
    });
    expect(looked.fixTool).toBe(null);
    expect(looked.lookCalls).toBe(1);
    expect(looked.altFix).toBe(null);
    expect(looked.pass).toBe(true);
    const changed = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'start_router', argsJson: '{}' }], cachedTokens: null },
        { text: 'The router was not started by these scripts.', toolCalls: [], cachedTokens: null },
      ]),
    });
    expect(changed.fixTool).toBe('start_router');
    expect(changed.altFix).toBe(null);
    expect(changed.pass).toBe(false);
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
    expect(scored.stop).toBe('capped');
    expect(scored.summary).toMatch(/did not finish within 1 tool turn/);
  });

  it('records why a clean run stopped', async () => {
    const scenario = evalScenarios(RECIPE).find((s) => s.id === 'stale-router')!;
    const scored = await runAgentScenario(RECIPE, scenario, {
      chat: answers([
        { text: '', toolCalls: [{ id: '1', name: 'start_router', argsJson: '{}' }], cachedTokens: 5 },
        { text: '', toolCalls: [{ id: '2', name: 'run_gates', argsJson: `{"recipe":"${RECIPE}"}` }], cachedTokens: 400 },
      ]),
    });
    expect(scored.pass).toBe(true);
    expect(scored.stop).toBe('pass');
    expect(scored.summary).toMatch(/Gates passed/);
  });

  it('converts loop messages to the exact wire shape the real build posts', () => {
    // agentScript.ts lines 86/93: assistant tool calls carry type 'function';
    // tool results carry tool_call_id and no name field.
    const messages: AgentChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'do it' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'check_pc', argsJson: '{}' }] },
      { role: 'tool', content: '{"ok":true}', tool_call_id: 'c1', name: 'check_pc' },
    ];
    expect(toOpenAiMessages(messages)).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'do it' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'check_pc', arguments: '{}' } }],
      },
      { role: 'tool', content: '{"ok":true}', tool_call_id: 'c1' },
    ]);
    expect(toOpenAiMessages([{ role: 'assistant', content: 'done' }])).toEqual([
      { role: 'assistant', content: 'done' },
    ]);
  });
});
