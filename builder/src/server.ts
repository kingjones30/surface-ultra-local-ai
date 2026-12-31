// MCP server. The entrypoint speaks stdio. A build run starts startHttpBroker instead,
// on 127.0.0.1, and Copilot (inside MXC) calls it over streamable HTTP.
// stdout is the stdio protocol stream; do not write logs there.
import http from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ROLLBACK_FLOOR_FLAG } from './copilot/command.js';
import { setRollbackFloor } from './journal.js';
import { checkPc } from './tools/check-pc.js';
import { setPresetValue, getPreset } from './tools/preset.js';
import { readLog } from './tools/read-log.js';
import { redactToolOutput } from './tools/redact.js';
import { listRecipes, downloadRecipe } from './tools/recipes.js';
import { checkRecipeFiles, useRecipeFile } from './tools/recipe-files.js';
import { registerCopilot } from './tools/register-copilot.js';
import { rollbackTool } from './tools/rollback.js';
import { loadModel, startRouter, stopRouter } from './tools/router.js';
import { runGatesTool } from './tools/run-gates.js';
import { ALLOWED_PRESET_KEYS, type PresetKey, type ToolName } from './types.js';
import { killActiveScripts } from './tools/run-script.js';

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
  'check_recipe_files',
  'use_recipe_file',
] as const satisfies readonly ToolName[];

type Listed = (typeof TOOL_NAMES)[number];
const _toolsCoverToolName: Listed extends ToolName ? (ToolName extends Listed ? true : never) : never = true;
void _toolsCoverToolName;

/**
 * Tools that only read (the eval's "look"): measuring, listing and reading change
 * nothing, so the model may call these freely before acting. Every other listed
 * tool changes the PC and counts as the fix. The agent eval derives its
 * look/act split from this set; update it when a tool's effects change.
 */
export const READ_ONLY_TOOLS: ReadonlySet<ToolName> = new Set([
  'check_pc',
  'list_recipes',
  'get_preset',
  'read_log',
  'run_gates',
  'check_recipe_files',
]);

export const DESCRIPTIONS: Record<ToolName, string> = {
  check_pc: 'Check this PC: architecture, memory, free disk on the models drive, and the NVIDIA GPU. Use before a download.',
  list_recipes: 'List every catalog recipe and whether its files are already on disk.',
  download_recipe: 'Download one recipe\'s model files. The download resumes and the catalog SHA-256 is checked.',
  start_router: 'Write presets, including overrides, and start the local model router. A running router reloads the presets, so a recipe downloaded since it started is listed. Pass restart true to stop and start a router this repo started (it never stops another program\'s server).',
  stop_router: 'Stop the local model router using only the saved PID from this repo\'s scripts.',
  load_model: 'Load one recipe on the router and wait until it is loaded, failed, or the wait times out.',
  get_preset: 'Read one recipe\'s catalog preset and the saved overrides for that recipe.',
  set_preset_value: 'Change one allowed preset value for a recipe. The value is checked and journaled before it is saved.',
  run_gates: 'Measure the gates for a recipe. Use after every change.',
  register_copilot: 'Register one recipe in the GitHub Copilot app. The app must be closed; its database is backed up first.',
  read_log: 'Read up to 200 lines from the router log, the services log, or the builder log.',
  rollback: 'Undo journaled file changes back to an entry, newest first. The Copilot database is restored only when the app is closed.',
  check_recipe_files: 'Ask Hugging Face whether each file of a recipe is still there and unchanged: ok, changed (re-uploaded), moved, gone, or unreadable, with the trusted replacement when there is one. Use when a download fails or the files gate fails. Changes nothing.',
  use_recipe_file: 'Pin a trusted publisher\'s re-uploaded or moved file (one that check_recipe_files marks canPin) for this PC. The new size and SHA-256 come from Hugging Face. Journaled. Call download_recipe next.',
};

const emptyArgs = z.object({}).strict();
const recipeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const recipeArgs = z.object({ recipe: recipeId }).strict();
const gateId = z.enum([
  'files', 'router', 'load', 'chat', 'prompt-cache', 'speed', 'quality', 'long-answer', 'copilot',
]);

export const toolInputSchemas = {
  check_pc: emptyArgs,
  list_recipes: emptyArgs,
  download_recipe: recipeArgs,
  start_router: z.object({ restart: z.boolean().optional() }).strict(),
  stop_router: emptyArgs,
  load_model: recipeArgs,
  get_preset: recipeArgs,
  set_preset_value: z.object({
    recipe: recipeId,
    key: z.enum(PRESET_KEYS),
    value: z.union([z.string(), z.number(), z.boolean()]),
  }).strict().superRefine((args, ctx) => {
    // The same range and enum rules validatePresetValue enforces, so a value outside
    // them is refused at the schema (and the agent eval counts it as bad arguments).
    const rule = ALLOWED_PRESET_KEYS[args.key];
    if (rule.kind === 'int') {
      if (typeof args.value !== 'number' || !Number.isInteger(args.value) || args.value < rule.min || args.value > rule.max) {
        ctx.addIssue({ code: 'custom', path: ['value'], message: `${args.key} must be an integer from ${rule.min} to ${rule.max}.` });
      }
    } else {
      const allowed = rule.values as readonly (string | number)[];
      if (!(typeof args.value === 'string' || typeof args.value === 'number') || !allowed.some((item) => item === args.value)) {
        ctx.addIssue({ code: 'custom', path: ['value'], message: `${args.key} must be one of: ${allowed.join(', ')}.` });
      }
    }
  }),
  run_gates: z.object({
    recipe: recipeId,
    gates: z.array(gateId).max(32).optional(),
  }).strict(),
  register_copilot: recipeArgs,
  read_log: z.object({
    source: z.enum(['router', 'services', 'builder']),
    lines: z.number().int().min(1).max(200).optional(),
  }).strict(),
  rollback: z.object({
    toEntry: z.number().int().min(0).optional(),
  }).strict(),
  check_recipe_files: recipeArgs,
  use_recipe_file: z.object({
    recipe: recipeId,
    saveAs: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/),
  }).strict(),
} satisfies Record<ToolName, z.ZodTypeAny>;

/** The exact tool list this MCP server advertises, for the local agent loop. */
export interface AdvertisedTool { name: ToolName; description: string; schema: z.ZodTypeAny }

export function listAdvertisedTools(): AdvertisedTool[] {
  return TOOL_NAMES.map((name) => ({ name, description: DESCRIPTIONS[name], schema: toolInputSchemas[name] }));
}

function toolResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: redactToolOutput(JSON.stringify(value, null, 2)) }] };
}

function toolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { isError: true as const, content: [{ type: 'text' as const, text: redactToolOutput(message) }] };
}

/** Tool calls still running. A broker closes when Copilot or the local agent timed out, and the tool it was waiting
 *  on (a 6 h download, a gate run) used to keep going: its result then landed after the measure or the rollback. */
const inFlight = new Set<Promise<unknown>>();

async function call(fn: () => Promise<unknown>) {
  const work = (async () => {
    try {
      return toolResult(await fn());
    } catch (err) {
      return toolError(err);
    }
  })();
  inFlight.add(work);
  try {
    return await work;
  } finally {
    inFlight.delete(work);
  }
}

/**
 * Stops the tool calls still running: their scripts' process trees are killed (again each second, since a tool such
 * as run_gates starts its next script when one ends) until every call has returned, or maxMs passes.
 */
export async function stopInFlightTools(maxMs = 60_000, kill: () => number = killActiveScripts): Promise<number> {
  const started = inFlight.size;
  const until = Date.now() + maxMs;
  while (inFlight.size > 0 && Date.now() < until) {
    kill();
    await Promise.race([Promise.allSettled([...inFlight]), new Promise((resolve) => setTimeout(resolve, 1000))]);
  }
  return started;
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'super-ultra-builder', version: '0.1.0' },
    { instructions: 'Set up a recipe only through these tools. Call run_gates after every change and use its report as the result.' },
  );
  server.registerTool('check_pc', { description: DESCRIPTIONS.check_pc, inputSchema: toolInputSchemas.check_pc }, async () => call(() => checkPc()));
  server.registerTool('list_recipes', { description: DESCRIPTIONS.list_recipes, inputSchema: toolInputSchemas.list_recipes }, async () => call(() => Promise.resolve(listRecipes())));
  server.registerTool('download_recipe', { description: DESCRIPTIONS.download_recipe, inputSchema: toolInputSchemas.download_recipe }, async (args) => call(() => downloadRecipe(args.recipe)));
  server.registerTool('start_router', { description: DESCRIPTIONS.start_router, inputSchema: toolInputSchemas.start_router }, async (args) => call(() => startRouter({ restart: args.restart === true })));
  server.registerTool('stop_router', { description: DESCRIPTIONS.stop_router, inputSchema: toolInputSchemas.stop_router }, async () => call(() => stopRouter()));
  server.registerTool('load_model', { description: DESCRIPTIONS.load_model, inputSchema: toolInputSchemas.load_model }, async (args) => call(() => loadModel(args.recipe)));
  server.registerTool('get_preset', { description: DESCRIPTIONS.get_preset, inputSchema: toolInputSchemas.get_preset }, async (args) => call(() => Promise.resolve(getPreset(args.recipe))));
  server.registerTool('set_preset_value', { description: DESCRIPTIONS.set_preset_value, inputSchema: toolInputSchemas.set_preset_value }, async (args) => call(() => Promise.resolve(setPresetValue(args.recipe, args.key, args.value))));
  server.registerTool('run_gates', { description: DESCRIPTIONS.run_gates, inputSchema: toolInputSchemas.run_gates }, async (args) => call(() => runGatesTool(args.recipe, args.gates)));
  server.registerTool('register_copilot', { description: DESCRIPTIONS.register_copilot, inputSchema: toolInputSchemas.register_copilot }, async (args) => call(() => registerCopilot(args.recipe)));
  server.registerTool('read_log', { description: DESCRIPTIONS.read_log, inputSchema: toolInputSchemas.read_log }, async (args) => call(() => Promise.resolve(readLog(args.source, args.lines ?? 200))));
  server.registerTool('rollback', { description: DESCRIPTIONS.rollback, inputSchema: toolInputSchemas.rollback }, async (args) => call(() => Promise.resolve(rollbackTool(args.toEntry ?? 0))));
  server.registerTool('check_recipe_files', { description: DESCRIPTIONS.check_recipe_files, inputSchema: toolInputSchemas.check_recipe_files }, async (args) => call(() => checkRecipeFiles(args.recipe)));
  server.registerTool('use_recipe_file', { description: DESCRIPTIONS.use_recipe_file, inputSchema: toolInputSchemas.use_recipe_file }, async (args) => call(() => useRecipeFile(args.recipe, args.saveAs)));
  return server;
}

export function createBrokerToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface HttpBroker {
  port: number;
  url: string;
  token: string;
  /** MCP requests that carried this run's token and reached /mcp. 0 after an attempt: Copilot never reached the tools. */
  mcpRequests: () => number;
  close: () => Promise<void>;
}

function bearerMatches(header: string | string[] | undefined, token: string): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  const match = typeof raw === 'string' ? /^Bearer (.*)$/i.exec(raw.trim()) : null;
  const presented = match?.[1] ?? '';
  // SHA-256 both sides so a different length does not skip the compare.
  const actual = createHash('sha256').update(presented).digest();
  const expected = createHash('sha256').update(token).digest();
  return presented.length > 0 && timingSafeEqual(actual, expected);
}

function loopbackHost(value: string | undefined, port: number): boolean {
  if (!value) return false;
  const host = value.trim().toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

function readBody(req: http.IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    connection: 'close',
  });
  res.end(payload);
}

/**
 * Streamable HTTP MCP broker bound to 127.0.0.1 on a free port.
 * Every /mcp request must carry this run's bearer token. Stdio is unchanged.
 */
export async function startHttpBroker(token: string = createBrokerToken()): Promise<HttpBroker> {
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; mcp: McpServer }>();
  let port = 0;
  let mcpRequests = 0;

  const server = http.createServer(async (req, res) => {
    try {
      if (!loopbackHost(req.headers.host, port)) {
        sendJson(res, 403, { error: 'forbidden' });
        return;
      }
      const origin = req.headers.origin;
      if (typeof origin === 'string' && origin.length > 0) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          sendJson(res, 403, { error: 'forbidden' });
          return;
        }
        if (!loopbackHost(originHost, port)) {
          sendJson(res, 403, { error: 'forbidden' });
          return;
        }
      }
      if (!bearerMatches(req.headers.authorization, token)) {
        res.setHeader('www-authenticate', 'Bearer');
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname !== '/mcp') {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      mcpRequests += 1;
      const method = req.method ?? 'GET';
      if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
        sendJson(res, 405, { error: 'method not allowed' });
        return;
      }
      const sessionHeader = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
      const body = method === 'POST' ? await readBody(req, 4 * 1024 * 1024) : undefined;
      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) {
          sendJson(res, 404, { error: 'session not found' });
          return;
        }
        await existing.transport.handleRequest(req, res, body);
        return;
      }
      if (method !== 'POST') {
        sendJson(res, 400, { error: 'expected an initialize request' });
        return;
      }
      const mcp = createServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, mcp });
        },
        onsessionclosed: (id) => {
          sessions.delete(id);
        },
      });
      transport.onclose = () => {
        const id = transport.sessionId;
        if (id) sessions.delete(id);
      };
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      sendJson(res, 400, { error: 'bad request' });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('broker did not bind to 127.0.0.1'));
        return;
      }
      port = address.port;
      resolve();
    });
  });

  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    mcpRequests: () => mcpRequests,
    close: async () => {
      await stopInFlightTools();
      for (const session of sessions.values()) {
        await session.transport.close().catch(() => undefined);
        await session.mcp.close().catch(() => undefined);
      }
      sessions.clear();
      if (!server.listening) return;
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

/**
 * The rollback floor the build passed on the command line (0 without one: `rollback` may go back to the start). A value
 * that is not a journal entry number ends the server: without the floor, `rollback` could undo earlier builds.
 */
export function rollbackFloorFrom(argv: readonly string[]): number {
  const at = argv.indexOf(ROLLBACK_FLOOR_FLAG);
  if (at < 0) return 0;
  const value = argv[at + 1] ?? '';
  if (!/^\d{1,15}$/.test(value)) throw new Error(`${ROLLBACK_FLOOR_FLAG} needs a journal entry number.`);
  return Number(value);
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  setRollbackFloor(rollbackFloorFrom(argv));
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
