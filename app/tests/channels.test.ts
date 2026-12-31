import { describe, expect, it } from 'vitest';
import { channelAllowed, FEATURE_IDS } from '../electron/features/ids';
import { features, featuresIn } from '../src/features/registry';
import type { Page } from '../src/types';

const pages: Page[] = [
  'welcome', 'home', 'check', 'essentials', 'engine', 'models', 'copilot', 'build', 'bench',
  'voice', 'chat', 'docs', 'settings', 'library', 'copilot-center', 'palette', 'tour', 'monitor', 'doctor', 'dashboard', 'hermes', 'routing',
];

describe('feature channels', () => {
  it('allows the channels the app already uses', () => {
    for (const channel of ['brand', 'models:download', 'models:get-settings', 'models:set-setting', 'models:thinking-props', 'download-progress', 'build-stream', 'build:start', 'catalog-updated', 'update-status', 'log', 'window', 'script:run', 'settings:get', 'chat:list', 'shell:openExternal', 'local:open']) {
      expect(channelAllowed(channel)).toBe(true);
    }
    expect(channelAllowed('local:event:11111111-1111-4111-8111-111111111111')).toBe(true);
  });

  it('rejects empty, unknown, and parent-path channels', () => {
    expect(channelAllowed('')).toBe(false);
    expect(channelAllowed('not-a-feature')).toBe(false);
    expect(channelAllowed('brand/../secret')).toBe(false);
    expect(channelAllowed('chat:complete')).toBe(false);
    expect(channelAllowed('chat:stream')).toBe(false);
    expect(channelAllowed('chat:abort')).toBe(false);
    expect(channelAllowed('catalog:refresh')).toBe(false);
    expect(channelAllowed('engine:build')).toBe(false);
    expect(channelAllowed('script:run:extra')).toBe(false);
    expect(channelAllowed('local:event:not-a-uuid')).toBe(false);
    expect(FEATURE_IDS.length).toBe(new Set(FEATURE_IDS).size);
  });

  it('registers every existing screen once', () => {
    const ids = features.map((feature) => feature.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...pages].sort());
    const chat = features.find((feature) => feature.id === 'chat');
    expect(chat).toMatchObject({ title: 'Chat', icon: 'chat', group: 'workspace', order: 15 });
    const use = featuresIn('workspace').map((feature) => feature.id);
    expect(use.indexOf('home')).toBeLessThan(use.indexOf('chat'));
    expect(use.indexOf('chat')).toBeLessThan(use.indexOf('models'));
  });

  it('keeps setup steps out of the daily navigation', () => {
    const setup = featuresIn('setup').map((feature) => feature.id);
    expect(setup).toEqual(['welcome', 'check', 'essentials', 'engine', 'copilot']);
    for (const group of ['workspace', 'build', 'system'] as const) {
      for (const id of featuresIn(group).map((feature) => feature.id)) expect(setup).not.toContain(id);
    }
  });
});
