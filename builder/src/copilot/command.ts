import { availableToolsArgument, BUILDER_MCP_SERVER, DENY_TOOL_ARGUMENT } from './tools.js';

/** File name inside the Copilot working directory. --additional-mcp-config @this resolves against -C. */
export const MCP_CONFIG_FILENAME = 'mcp-config.json';

/** File name inside the Copilot working directory. COPILOT_PROVIDERS_CONFIG points at the absolute path. */
export const PROVIDERS_CONFIG_FILENAME = 'providers.json';

export interface McpServerConfig {
  mcpServers: {
    'super-ultra-builder': {
      type: 'local';
      command: 'node';
      args: string[];
      cwd: string;
      tools: ['*'];
      deferTools: 'never';
    };
  };
}

/** Tells the separate stdio server where this build's journal entries start (see setRollbackFloor in journal.ts). */
export const ROLLBACK_FLOOR_FLAG = '--rollback-floor';

/** `rollbackFloor`: the stdio server is its own process, so it only knows this build's floor when it is told. */
export function buildMcpConfig(serverJs: string, repoRoot: string, rollbackFloor = 0): McpServerConfig {
  return {
    mcpServers: {
      'super-ultra-builder': {
        type: 'local',
        command: 'node',
        args: rollbackFloor > 0 ? [serverJs, ROLLBACK_FLOOR_FLAG, String(rollbackFloor)] : [serverJs],
        cwd: repoRoot,
        tools: ['*'],
        deferTools: 'never',
      },
    },
  };
}

/** HTTP MCP server, the shape `copilot help mcp` documents for a remote server. */
export interface HttpMcpServerConfig {
  mcpServers: {
    'super-ultra-builder': {
      type: 'http';
      url: string;
      headers: { Authorization: string };
      tools: ['*'];
      deferTools: 'never';
    };
  };
}

export function buildHttpMcpConfig(url: string, token: string): HttpMcpServerConfig {
  return {
    mcpServers: {
      'super-ultra-builder': {
        type: 'http',
        url,
        headers: { Authorization: `Bearer ${token}` },
        tools: ['*'],
        deferTools: 'never',
      },
    },
  };
}

/** Replace a bearer token so logs and dry-run text can be shown. */
export function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join('<redacted>');
}

export interface ProvidersConfig {
  providers: { name: string; type: 'openai'; baseUrl: string }[];
  models: {
    id: string;
    provider: string;
    name: string;
    maxPromptTokens: number;
    maxOutputTokens: number;
    capabilities: { supports: { vision: boolean; toolCalls: true } };
  }[];
}

export function buildProvidersConfig(input: {
  recipeId: string;
  displayName: string;
  baseUrl: string;
  maxPromptTokens: number;
  vision: boolean;
}): ProvidersConfig {
  return {
    providers: [
      { name: 'surface-ultra-router', type: 'openai', baseUrl: input.baseUrl },
    ],
    models: [
      {
        id: input.recipeId,
        provider: 'surface-ultra-router',
        name: input.displayName,
        maxPromptTokens: input.maxPromptTokens,
        maxOutputTokens: 8192,
        capabilities: { supports: { vision: input.vision, toolCalls: true } },
      },
    ],
  };
}

export interface CopilotCommandInput {
  cwd: string;
  model: string;
  prompt: string;
  /** The providers.json this run gets, when the model is one of its own. */
  localProvider?: ProvidersConfig;
}

/**
 * The value for --model. A model from providers.json has to be named with its provider: Copilot CLI 1.0.129 answers a
 * bare id with `Model "<id>" is not available.` (measured 2026-12-31). A model hosted by GitHub keeps its plain name.
 */
export function copilotModelName(model: string, localProvider?: ProvidersConfig): string {
  const own = localProvider?.models.find((entry) => entry.id === model);
  return own ? `${own.provider}/${own.id}` : model;
}

/** Argv after the `copilot` executable. Order is the order documented in docs/build-with-copilot.md. */
export function buildCopilotArgs(input: CopilotCommandInput): string[] {
  return [
    '-C', input.cwd,
    '--model', copilotModelName(input.model, input.localProvider),
    '--additional-mcp-config', `@${MCP_CONFIG_FILENAME}`,
    '--disable-builtin-mcps',
    '--available-tools', availableToolsArgument(),
    '--allow-tool', BUILDER_MCP_SERVER,
    '--deny-tool', DENY_TOOL_ARGUMENT,
    '--no-ask-user',
    '--no-custom-instructions',
    '--no-auto-update',
    '--output-format', 'json',
    '-p', input.prompt,
  ];
}

/**
 * One argument quoted the way CommandLineToArgvW reads it back: a backslash is literal unless it comes before a
 * quote, so only the backslashes before a quote or before the closing quote are doubled.
 */
export function quoteArg(arg: string): string {
  if (arg.length === 0) return '""';
  if (!/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      slashes += 1;
      continue;
    }
    if (ch === '"') {
      out += `${'\\'.repeat(slashes * 2 + 1)}"`;
    } else {
      out += `${'\\'.repeat(slashes)}${ch}`;
    }
    slashes = 0;
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`;
}

/** One display line. The prompt is the final -p argument and may contain newlines. */
export function formatCopilotCommand(args: string[], envPrefix?: string): string {
  const rendered = ['copilot', ...args.map(quoteArg)].join(' ');
  return envPrefix ? `${envPrefix} ${rendered}` : rendered;
}
