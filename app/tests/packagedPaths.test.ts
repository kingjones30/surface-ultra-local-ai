import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

describe('packaged-app paths (regressions found by running the built app)', () => {
  it('runs Python by its real interpreter path, trying python before the packaged py launcher', () => {
    const src = read('electron/features/copilot-center/index.ts');
    const order = src.indexOf("cmd: 'python'");
    const launcher = src.indexOf("cmd: 'py'");
    expect(order).toBeGreaterThan(-1);
    expect(launcher).toBeGreaterThan(order);
    expect(src).toContain('print(sys.executable)');
    expect(src).toContain('os.path.exists(sys.argv[1])');
  });

  it('re-copies the bundled repo when the app version changes', () => {
    const src = read('electron/host.ts');
    expect(src).toContain('app.getVersion()');
    expect(src).toMatch(/copiedVersion !== version/);
    expect(src).toMatch(/force: true/);
  });

  it('bundles the recommended-tools list used by Copilot Center', () => {
    const cfg = read('electron-builder.config.cjs');
    expect(cfg).toContain("to: 'repo/docs/examples'");
  });
});
