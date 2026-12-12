// OpenAI function-calling tools for the local agent loop.
//
// The list is generated from the same definitions the MCP server advertises
// (builder/src/server.ts: TOOL_NAMES, DESCRIPTIONS, toolInputSchemas), never a
// hand-copied list, so the builder model always sees exactly the tools Copilot gets.
import * as zod from 'zod';
import { listAdvertisedTools } from '../server.js';

export interface OpenAiFunctionTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

function zodToJsonSchema(schema: zod.ZodTypeAny): Record<string, unknown> {
  const converter = zod as unknown as { toJSONSchema?: (schema: unknown) => unknown };
  if (typeof converter.toJSONSchema === 'function') {
    const out = converter.toJSONSchema(schema) as Record<string, unknown>;
    delete out.$schema;
    return out;
  }
  // No converter in this zod build: the MCP server still validates every call,
  // so an open shape here cannot run an unchecked tool.
  return { type: 'object' };
}

/** The same tools Copilot gets, in OpenAI function-calling format. */
export function openAiTools(): OpenAiFunctionTool[] {
  return listAdvertisedTools().map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: zodToJsonSchema(tool.schema),
    },
  }));
}
