// Tool names the Copilot agent is allowed to see. They match ToolName in the shared contract.
// Wire names follow the CLI package's copilot-sdk: mcp:<server>-<tool>, e.g. mcp:github-list_issues
// is written mcp:super-ultra-builder-check_pc. Permission rules use the server name alone.

export const BUILDER_MCP_SERVER = 'super-ultra-builder';

export const AGENT_TOOL_NAMES = [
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
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

/** Value of one --available-tools entry. The model sees only these. */
export function mcpAvailableTool(tool: AgentToolName): string {
  return `mcp:${BUILDER_MCP_SERVER}-${tool}`;
}

/** One comma-separated --available-tools argument, as the CLI reference describes. */
export function availableToolsArgument(): string {
  return AGENT_TOOL_NAMES.map(mcpAvailableTool).join(',');
}

/** --deny-tool value: permission kinds, which are not the same strings as --available-tools. */
export const DENY_TOOL_ARGUMENT = 'shell,write,read,url,memory';
