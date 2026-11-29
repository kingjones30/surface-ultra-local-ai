import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

describe('packaged builder', () => {
  it('ships the builder CLI, its production dependencies, and the standards', () => {
    const config = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.config.cjs'), 'utf8');
    expect(config).toContain("to: 'repo/builder/dist'");
    expect(config).toContain("to: 'repo/builder/package.json'");
    expect(config).toContain("to: 'repo/builder/node_modules'");
    expect(config).toContain("to: 'repo/standards'");
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.scripts.dist).toContain('node scripts/stage-builder.mjs');
    const stage = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'stage-builder.mjs'), 'utf8');
    expect(stage).toContain("'ci', '--omit=dev'");
  });
});
