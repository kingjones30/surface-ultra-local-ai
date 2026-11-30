import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, DESCRIPTIONS, TOOL_NAMES, toolInputSchemas } from '../src/server.js';
import { makeTempRepo, pushEnv, removeTemp } from './helpers.js';

function textOf(result: { content?: unknown }): string {
  if (!Array.isArray(result.content)) return '';
  return result.content.map((item) => {
    if (item && typeof item === 'object' && 'text' in item && typeof (item as { text: unknown }).text === 'string') {
      return (item as { text: string }).text;
    }
    return '';
  }).join('\n');
}

describe('MCP server', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()?.();
  });

  it('lists exactly the builder tools, each with a one-line description', async () => {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'builder-test', version: '0.0.0' });
    await client.connect(clientTransport);
    cleanups.push(() => { void client.close(); void server.close(); });

    expect(client.getServerVersion()?.name).toBe('super-ultra-builder');
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
    for (const tool of listed.tools) {
      expect(tool.description).toBe(DESCRIPTIONS[tool.name as keyof typeof DESCRIPTIONS]);
      expect(tool.description?.includes('\n')).toBe(false);
      expect(tool.inputSchema.type).toBe('object');
    }
    expect(listed.tools.find((tool) => tool.name === 'run_gates')?.description).toBe(
      'Measure the gates for a recipe. Use after every change.',
    );
    // The served JSON schema must carry the real limits (zod 4 through the MCP SDK), not an empty object.
    const preset = listed.tools.find((tool) => tool.name === 'set_preset_value')?.inputSchema as {
      properties?: Record<string, { pattern?: string; enum?: unknown[] }>; required?: string[]; additionalProperties?: unknown;
    };
    expect(preset.additionalProperties).toBe(false);
    expect(preset.required).toEqual(expect.arrayContaining(['recipe', 'key', 'value']));
    expect(preset.properties?.recipe?.pattern).toBe('^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$');
    expect(Array.isArray(preset.properties?.key?.enum)).toBe(true);
    expect(preset.properties?.key?.enum).toContain('ctx-size');
  });

  it('rejects an unknown tool and extra arguments', async () => {
    expect(toolInputSchemas.check_pc.safeParse({ extra: true }).success).toBe(false);
    expect(toolInputSchemas.set_preset_value.safeParse({
      recipe: 'qwen3.8-27b-fast', key: 'ctx-size', value: 8192, extra: 1,
    }).success).toBe(false);

    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'builder-test', version: '0.0.0' });
    await client.connect(clientTransport);
    cleanups.push(() => { void client.close(); void server.close(); });

    let unknown: { isError?: boolean; content?: unknown };
    try {
      unknown = await client.callTool({ name: 'explode_repo', arguments: {} });
    } catch (err) {
      unknown = { isError: true, content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }] };
    }
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toMatch(/explode_repo/);
    expect(textOf(unknown)).toMatch(/not found|unknown/i);

    const extra = await client.callTool({ name: 'check_pc', arguments: { extra: true } });
    expect(extra.isError).toBe(true);
    expect(textOf(extra)).toMatch(/extra|Unrecognized/i);
  });

  it('sets a preset through the tool and rolls it back', async () => {
    const root = makeTempRepo();
    const restore = pushEnv({ SURFACE_ULTRA_REPO: root });
    cleanups.push(() => { restore(); removeTemp(root); });
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'builder-test', version: '0.0.0' });
    await client.connect(clientTransport);
    cleanups.push(() => { void client.close(); void server.close(); });

    const saved = await client.callTool({
      name: 'set_preset_value',
      arguments: { recipe: 'qwen3.8-27b-fast', key: 'ctx-size', value: 8192 },
    });
    expect(saved.isError).toBeUndefined();
    const overrides = path.join(root, 'config', 'overrides.json');
    expect(fs.existsSync(overrides)).toBe(true);
    const body = JSON.parse(fs.readFileSync(overrides, 'utf8')) as { 'qwen3.8-27b-fast': { 'ctx-size': number } };
    expect(body['qwen3.8-27b-fast']['ctx-size']).toBe(8192);

    const undone = await client.callTool({ name: 'rollback', arguments: { toEntry: 0 } });
    const undoneText = textOf(undone);
    expect(undone.isError).toBeUndefined();
    expect(undoneText).toMatch(/"reverted": 1/);
    expect(fs.existsSync(overrides)).toBe(false);
  });
});
