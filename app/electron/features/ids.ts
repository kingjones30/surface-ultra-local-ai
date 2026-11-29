export const FEATURE_IDS = [
  'welcome', 'brand', 'check', 'system', 'essentials', 'winget', 'engine',
  'models', 'catalog', 'download', 'copilot', 'build', 'voice', 'npu', 'services', 'docs',
  'home', 'router', 'startup', 'chat', 'settings', 'updates', 'update', 'dialog',
  'script', 'shell', 'log', 'window',
  'library', 'copilot-center', 'palette', 'tour',
  'monitor', 'bench', 'doctor', 'local',
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];

export function channelAllowed(channel: string): boolean {
  if (!channel || channel.includes('..')) return false;
  return FEATURE_IDS.some((id) => channel === id || channel.startsWith(`${id}:`) || channel.startsWith(`${id}-`));
}
