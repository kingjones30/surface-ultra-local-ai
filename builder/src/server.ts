// MCP stdio server. stdout is the protocol stream; do not write logs there.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { checkPc } from './tools/check-pc.js';
import { setPresetValue, getPreset } from './tools/preset.js';
import { readLog } from './tools/read-log.js';
import { listRecipes, downloadRecipe } from './tools/recipes.js';
import { registerCopilot } from './tools/register-copilot.js';
import { rollbackTool } from './tools/rollback.js';
import { loadModel, startRouter, stopRouter } from './tools/router.js';
import { runGatesTool } from './tools/run-gates.js';
import { ALLOWED_PRESET_KEYS, type PresetKey, type ToolName } from './types.js';

const PRESET_KEYS = Object.keys(ALLOWED_PRESET_KEYS) as [PresetKey, ...PresetKey[]];

export const TOOL_NAMES = [
  'check_pc',
  'list_recipes',
  'download_recipe',
  'start_router',
  'stop_router',
  'load_model',
  'get_preset',
  'set_preset_value',
  'run_gates',
  'register_copilot',
  'read_log',
  'rollback',
] as const satisfies readonly ToolName[];

type Listed = (typeof TOOL_NAMES)[number];
const _toolsCoverToolName: Listed extends ToolName ? (ToolName extends Listed ? true : never) : never = true;
void _toolsCoverToolName;

export const DESCRIPTIONS: Record<ToolName, string> = {
  check_pc: 'Check this PC: architecture, memory, free disk on the models drive, and the NVIDIA GPU. Use before a download.',
  list_recipes: 'List every catalog recipe and whether its files are already on disk.',
  download_recipe: 'Download one recipe\'s model files. The download resumes and the catalog SHA-256 is checked.',
  start_router: 'Write presets, including overrides, and start the local model router. Restart it only when this repo started it and overrides changed.',
  stop_router: 'Stop the local model router using only the saved PID from this repo\'s scripts.',
  load_model: 'Load one recipe on the router and wait until it is loaded, failed, or the wait times out.',
  get_preset: 'Read one recipe\'s catalog preset and the saved overrides for that recipe.',
  set_preset_value: 'Change one allowed preset value for a recipe. The value is checked and journaled before it is saved.',
  run_gates: 'Measure the gates for a recipe. Use after every change.',
  register_copilot: 'Register one recipe in the GitHub Copilot app. The app must be closed; its database is backed up first.',
  read_log: 'Read up to 200 lines from the router log, the services log, or the builder log.',
  rollback: 'Undo journaled file changes back to an entry, newest first. The Copilot database is restored only when the app is closed.',
};

const emptyArgs = z.object({}).strict();
const recipeArgs = z.object({ recipe: z.string().min(1) }).strict();
const gateId = z.enum([
  'files', 'router', 'load', 'chat', 'prompt-cache', 'speed', 'quality', 'long-answer', 'copilot',
]);

export const toolInputSchemas = {
  check_pc: emptyArgs,
  list_recipes: emptyArgs,
  download_recipe: recipeArgs,
  start_router: emptyArgs,
  stop_router: emptyArgs,
  load_model: recipeArgs,
  get_preset: recipeArgs,
  set_preset_value: z.object({
    recipe: z.string().min(1),
    key: z.enum(PRESET_KEYS),
    value: z.union([z.string(), z.number(), z.boolean()]),
  }).strict(),
  run_gates: z.object({
    recipe: z.string().min(1),
    gates: z.array(gateId).optional(),
  }).strict(),
  register_copilot: recipeArgs,
  read_log: z.object({
    source: z.enum(['router', 'services', 'builder']),
    lines: z.number().int().min(1).max(200).optional(),
  }).strict(),
  rollback: z.object({
    toEntry: z.number().int().min(0).optional(),
  }).strict(),
} satisfies Record<ToolName, z.ZodTypeAny>;

function toolResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function toolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] };
}

async function call(fn: () => Promise<unknown>) {
  try {
    return toolResult(await fn());
  } catch (err) {
    return toolError(err);
  }
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'super-ultra-builder', version: '0.1.0' },
    { instructions: 'Set up a recipe only through these tools. Call run_gates after every change and use its report as the result.' },
  );
  server.registerTool('check_pc', { description: DESCRIPTIONS.check_pc, inputSchema: toolInputSchemas.check_pc }, async () => call(() => checkPc()));
  server.registerTool('list_recipes', { description: DESCRIPTIONS.list_recipes, inputSchema: toolInputSchemas.list_recipes }, async () => call(() => Promise.resolve(listRecipes())));
  server.registerTool('download_recipe', { description: DESCRIPTIONS.download_recipe, inputSchema: toolInputSchemas.download_recipe }, async (args) => call(() => downloadRecipe(args.recipe)));
  server.registerTool('start_router', { description: DESCRIPTIONS.start_router, inputSchema: toolInputSchemas.start_router }, async () => call(() => startRouter()));
  server.registerTool('stop_router', { description: DESCRIPTIONS.stop_router, inputSchema: toolInputSchemas.stop_router }, async () => call(() => stopRouter()));
  server.registerTool('load_model', { description: DESCRIPTIONS.load_model, inputSchema: toolInputSchemas.load_model }, async (args) => call(() => loadModel(args.recipe)));
  server.registerTool('get_preset', { description: DESCRIPTIONS.get_preset, inputSchema: toolInputSchemas.get_preset }, async (args) => call(() => Promise.resolve(getPreset(args.recipe))));
  server.registerTool('set_preset_value', { description: DESCRIPTIONS.set_preset_value, inputSchema: toolInputSchemas.set_preset_value }, async (args) => call(() => Promise.resolve(setPresetValue(args.recipe, args.key, args.value))));
  server.registerTool('run_gates', { description: DESCRIPTIONS.run_gates, inputSchema: toolInputSchemas.run_gates }, async (args) => call(() => runGatesTool(args.recipe, args.gates)));
  server.registerTool('register_copilot', { description: DESCRIPTIONS.register_copilot, inputSchema: toolInputSchemas.register_copilot }, async (args) => call(() => registerCopilot(args.recipe)));
  server.registerTool('read_log', { description: DESCRIPTIONS.read_log, inputSchema: toolInputSchemas.read_log }, async (args) => call(() => Promise.resolve(readLog(args.source, args.lines ?? 200))));
  server.registerTool('rollback', { description: DESCRIPTIONS.rollback, inputSchema: toolInputSchemas.rollback }, async (args) => call(() => Promise.resolve(rollbackTool(args.toEntry ?? 0))));
  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void server.close().finally(() => process.exit(0));
  };
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  await server.connect(transport);
}

function runningAsEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(path.resolve(entry)).href.toLowerCase() === import.meta.url.toLowerCase();
  } catch {
    return false;
  }
}

if (runningAsEntrypoint()) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
