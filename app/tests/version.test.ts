import { describe, expect, it } from 'vitest';
import { bumpPatch, channelFileName, engineTag, formatYyyymmdd, nightlyTag, nightlyVersion, parseAppVersion, stableTag } from '../src/lib/version';

const DATE = new Date(Date.UTC(2026, 10, 29));

describe('version and channel naming', () => {
  it('formats UTC dates as yyyymmdd', () => {
    expect(formatYyyymmdd(DATE)).toBe('20261129');
    expect(formatYyyymmdd(new Date(Date.UTC(2026, 0, 5)))).toBe('20260105');
  });
  it('builds nightly version and tag from the package version', () => {
    expect(nightlyVersion('1.0.0', DATE)).toBe('1.0.0-nightly.20261129');
    expect(nightlyVersion('v1.2.3', DATE)).toBe('1.2.3-nightly.20261129');
    expect(nightlyTag(DATE)).toBe('nightly-20261129');
  });
  it('builds stable and engine tags', () => {
    expect(stableTag('1.0.1')).toBe('v1.0.1');
    expect(engineTag(12613)).toBe('engine-12613');
    expect(engineTag('12613')).toBe('engine-12613');
  });
  it('bumps only the patch component', () => {
    expect(bumpPatch('1.0.0')).toBe('1.0.1');
    expect(bumpPatch('1.2.9-nightly.20261129')).toBe('1.2.10');
  });
  it('maps channels to updater channel files', () => {
    expect(channelFileName('stable')).toBe('latest');
    expect(channelFileName('nightly')).toBe('nightly');
  });
  it('parses built versions back into channel and base', () => {
    expect(parseAppVersion('1.0.0-nightly.20261129')).toEqual({ base: '1.0.0', channel: 'nightly', date: '20261129' });
    expect(parseAppVersion('v1.0.1')).toEqual({ base: '1.0.1', channel: 'stable', date: null });
  });
  it('rejects invalid versions and builds', () => {
    expect(() => nightlyVersion('1.0', DATE)).toThrow(/Invalid base version/);
    expect(() => engineTag('b123')).toThrow(/Invalid llama build/);
  });
});
