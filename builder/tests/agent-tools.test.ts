import { describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../src/server.js';
import { openAiTools } from '../src/local-agent/agentTools.js';
import { buildAgentSystem, buildAgentUser } from '../src/local-agent/agentPrompt.js';
import type { CatalogRecipe } from '../src/settings.js';

function recipe(id = 'gemma-4-26b-a4b-fast'): CatalogRecipe {
  return {
    id,
    title: 'Gemma 4 26B-A4B fast',
    family: 'gemma-4',
    summary: 'A fast recipe.',
    memoryGB: 24.4,
    files: [{ role: 'model', repo: 'a/b', path: 'm.gguf', saveAs: 'm.gguf', size: 10, sha256: '0'.repeat(64) }],
    preset: { 'ctx-size': 262144 },
    copilot: { name: 'Gemma fast', vision: false, maxPromptTokens: 1000 },
  };
}

describe('agent tools', () => {
  it('advertises exactly the MCP tools Copilot gets, in function-calling format', () => {
    const tools = openAiTools();
    // Generated from the same definitions, never a hand-copied list.
    expect(tools.map((t) => t.function.name)).toEqual([...TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.type).toBe('function');
      expect(tool.function.description.length).toBeGreaterThan(0);
      expect(typeof tool.function.parameters).toBe('object');
      expect((tool.function.parameters as { type?: unknown }).type).toBe('object');
    }
  });
});

describe('agent prompt', () => {
  it('keeps the system prompt byte-identical across turns and reports', () => {
    const first = buildAgentSystem(recipe());
    const second = buildAgentSystem(recipe());
    expect(second).toBe(first);
    expect(first).toContain('When something does not work');
  });

  it('tells the loop when to stop instead of acting', () => {
    const system = buildAgentSystem(recipe());
    expect(system).toContain('no disk space left');
    expect(system).toContain('this repo did not start');
    expect(system).toContain('trying a third time');
  });

  it('differs per recipe but carries the same instructions', () => {
    expect(buildAgentSystem(recipe('other-id'))).not.toBe(buildAgentSystem(recipe()));
    expect(buildAgentSystem(recipe())).toContain('gemma-4-26b-a4b-fast');
  });

  it('puts the failing report in the changing user message', () => {
    const user = buildAgentUser({ recipe: 'r', startedAt: '', finishedAt: '', gates: [], pass: false }, 12);
    expect(user).toContain('12 tool turns');
  });
});
