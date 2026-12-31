export const FEATURE_IDS = [
  'welcome', 'brand', 'check', 'system', 'essentials', 'winget', 'engine',
  'models', 'catalog', 'download', 'copilot', 'build', 'voice', 'npu', 'services', 'docs',
  'home', 'router', 'startup', 'chat', 'settings', 'updates', 'update', 'dialog',
  'script', 'shell', 'log', 'window',
  'library', 'copilot-center', 'palette', 'tour',
  'monitor', 'bench', 'doctor', 'local', 'dashboard', 'hermes', 'routing',
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];

/** Channels the renderer actually calls. Handlers that are not in this set stay unreachable. */
export const UI_CHANNELS = [
  'bench:done', 'bench:export', 'bench:list', 'bench:log', 'bench:standards', 'bench:start', 'bench:status', 'bench:stop',
  'brand',
  'build-stream', 'build:models', 'build:report', 'build:reports', 'build:reset', 'build:signin-cancel', 'build:signin-clear', 'build:signin-start', 'build:signin-status', 'build:signin-wait', 'build:snapshot', 'build:start', 'build:stop',
  'catalog', 'catalog-updated', 'catalog:meta',
  'chat:delete', 'chat:list', 'chat:read', 'chat:rename', 'chat:write',
  'copilot-center:install', 'copilot-center:install-log', 'copilot-center:install-stop', 'copilot-center:mcp-add',
  'copilot-center:providers', 'copilot-center:remove', 'copilot-center:repair-all', 'copilot-center:tools',
  'copilot:auto-set', 'copilot:auto-status', 'copilot:close', 'copilot:open', 'copilot:status',
  'dialog:modelsDir',
  'doctor:copy', 'doctor:fix', 'doctor:hash', 'doctor:hash-progress', 'doctor:last', 'doctor:progress', 'doctor:run',
  'docs:add', 'docs:ask', 'docs:create', 'docs:delete', 'docs:info', 'docs:list', 'docs:pick', 'docs:progress', 'docs:reindex', 'docs:rename',
  'download-progress',
  'engine:download', 'engine:open-smart-app-control', 'engine:pick', 'engine:progress', 'engine:smart-app-control', 'engine:status',
  'engine:update', 'engine:use-recommended',
  'hermes:open', 'hermes:status',
  'library:delete', 'library:delete-recipe', 'library:import', 'library:list', 'library:pick',
  'library:plan-delete', 'library:plan-delete-recipe', 'library:plan-repair', 'library:repair', 'library:repair-stop',
  'library:sources', 'library:verify', 'library:verify-progress',
  'local:abort', 'local:open',
  'log',
  'models:cancel', 'models:delete', 'models:download', 'models:pause', 'models:state',
  'models:get-settings', 'models:set-setting', 'models:thinking-props', 'models:try-settings',
  'dashboard:engine', 'dashboard:load', 'dashboard:set-mode', 'dashboard:snapshot', 'dashboard:unload',
  'monitor:sample',
  'npu:openTensorRt', 'npu:pickZip', 'npu:setStartup', 'npu:startupStatus', 'npu:state',
  'router:status',
  'routing:explain', 'routing:get', 'routing:key-delete', 'routing:key-set', 'routing:live', 'routing:models', 'routing:save-outside', 'routing:save-ready',
  'script:run',
  'services:health', 'services:speech', 'services:transcribe', 'services:voices',
  'settings:get', 'settings:save',
  'shell:openExternal',
  'startup:last', 'startup:status',
  'system',
  'tour:get', 'tour:set',
  'update-status',
  'updates:check', 'updates:get', 'updates:install', 'updates:setChannel',
  'window',
  'winget:install', 'winget:status',
] as const;

const ALLOWED = new Set<string>(UI_CHANNELS);
const LOCAL_EVENT = /^local:event:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function channelAllowed(channel: string): boolean {
  if (!channel || channel.includes('..')) return false;
  if (ALLOWED.has(channel)) return true;
  return LOCAL_EVENT.test(channel);
}
