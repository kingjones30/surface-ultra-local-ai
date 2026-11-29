import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM build script without types
import { bundlePreload } from '../scripts/bundle-preload.mjs';

describe('preload bundle', () => {
  it('is one self-contained file: only require("electron"), no local requires (sandboxed preloads cannot load them)', async () => {
    const result = await bundlePreload({ write: false });
    const text = new TextDecoder().decode(result.outputFiles[0].contents);
    const requires = Array.from(text.matchAll(/require\(["']([^"']+)["']\)/g)).map((m) => m[1]);
    expect(requires.every((name) => name === 'electron')).toBe(true);
    expect(text).toContain('exposeInMainWorld');
    expect(text).toContain('channelAllowed');
  });
});
