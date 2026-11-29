import { describe, expect, it } from 'vitest';
import { channelAllowed, FEATURE_IDS } from '../electron/features/ids';
import { features } from '../src/features/registry';
import type { Page } from '../src/types';

const pages: Page[] = ['welcome', 'home', 'check', 'essentials', 'engine', 'models', 'copilot', 'build', 'voice', 'settings'];

describe('feature channels', () => {
  it('allows the channels the app already uses', () => {
    for (const channel of ['brand', 'models:download', 'download-progress', 'build-stream', 'build:start', 'catalog-updated', 'update-status', 'log', 'window', 'script:run', 'settings:get']) {
      expect(channelAllowed(channel)).toBe(true);
    }
  });

  it('rejects empty, unknown, and parent-path channels', () => {
    expect(channelAllowed('')).toBe(false);
    expect(channelAllowed('not-a-feature')).toBe(false);
    expect(channelAllowed('brand/../secret')).toBe(false);
    expect(FEATURE_IDS.length).toBe(new Set(FEATURE_IDS).size);
  });

  it('registers every existing screen once', () => {
    const ids = features.map((feature) => feature.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...pages].sort());
  });
});
