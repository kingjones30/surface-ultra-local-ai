import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { copyChanged, copyChangedSync, copySummary } from '../electron/repoCopy';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-repocopy-'));
  temps.push(dir);
  return dir;
}
afterEach(() => { for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function put(root: string, rel: string, text: string, mtime?: Date) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

describe("the user's copy of the bundled repo", () => {
  it('copies everything the first time, then only what changed, and keeps files only the user has', () => {
    const src = tempDir();
    const dest = tempDir();
    const old = new Date('2026-01-01T00:00:00Z');
    put(src, 'scripts/Start-Local-Models.ps1', 'v1', old);
    put(src, 'recipes/catalog.json', '{"v":1}', old);
    put(src, 'builder/node_modules/zod/package.json', '{}', old);
    put(dest, 'config/settings.json', 'mine');

    const skipModules = (rel: string) => rel.toLowerCase() === path.join('builder', 'node_modules').toLowerCase();
    expect(copyChangedSync(src, dest, skipModules)).toEqual({ checked: 2, copied: 2, failed: [] });
    expect(fs.existsSync(path.join(dest, 'builder', 'node_modules'))).toBe(false);
    expect(fs.statSync(path.join(dest, 'recipes', 'catalog.json')).mtimeMs).toBe(fs.statSync(path.join(src, 'recipes', 'catalog.json')).mtimeMs);

    // A new version changes one file: only that one is copied.
    expect(copyChangedSync(src, dest, skipModules)).toEqual({ checked: 2, copied: 0, failed: [] });
    put(src, 'recipes/catalog.json', '{"v":2}', new Date('2026-02-01T00:00:00Z'));
    expect(copyChangedSync(src, dest, skipModules)).toEqual({ checked: 2, copied: 1, failed: [] });
    expect(fs.readFileSync(path.join(dest, 'recipes', 'catalog.json'), 'utf8')).toBe('{"v":2}');
    // Same size and time but a different file in the copy: the times differ unless it came from the bundle.
    put(dest, 'scripts/Start-Local-Models.ps1', 'xx');
    expect(copyChangedSync(src, dest, skipModules).copied).toBe(1);
    expect(fs.readFileSync(path.join(dest, 'scripts', 'Start-Local-Models.ps1'), 'utf8')).toBe('v1');
    expect(fs.readFileSync(path.join(dest, 'config', 'settings.json'), 'utf8')).toBe('mine');
  });

  it('copies a large folder in the background the same way', async () => {
    const src = tempDir();
    const dest = tempDir();
    const when = new Date('2026-03-01T00:00:00Z');
    for (let i = 0; i < 120; i += 1) put(src, `pkg${i % 7}/lib/file${i}.js`, `module.exports = ${i};`, when);
    expect(await copyChanged(src, dest, 4)).toEqual({ checked: 120, copied: 120, failed: [] });
    expect(fs.readFileSync(path.join(dest, 'pkg3', 'lib', 'file10.js'), 'utf8')).toBe('module.exports = 10;');
    expect(await copyChanged(src, dest, 4)).toEqual({ checked: 120, copied: 0, failed: [] });
    put(src, 'pkg0/lib/file0.js', 'module.exports = "new";', new Date('2026-04-01T00:00:00Z'));
    expect(await copyChanged(src, dest)).toEqual({ checked: 120, copied: 1, failed: [] });
  });

  it('copies every other file when one cannot be copied, and names it', async () => {
    const src = tempDir();
    const dest = tempDir();
    const when = new Date('2026-03-01T00:00:00Z');
    for (const name of ['a.js', 'b.js', 'c.js']) put(src, `pkg/${name}`, name, when);
    // A folder where the copy of b.js has to go: that one file cannot be written.
    fs.mkdirSync(path.join(dest, 'pkg', 'b.js'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'pkg', 'b.js', 'keep'), 'x');
    const result = await copyChanged(src, dest);
    expect(result.checked).toBe(3);
    expect(result.copied).toBe(2);
    expect(result.failed.map((f) => f.file)).toEqual([path.join('pkg', 'b.js')]);
    expect(copySummary('Packages', result, 12)).toMatch(/^Packages: 2 of 3 files copied in 12 ms; 1 could not be copied: pkg.b\.js \(/);
    const sync = copyChangedSync(src, dest);
    expect(sync.failed.map((f) => f.file)).toEqual([path.join('pkg', 'b.js')]);
    expect(copySummary('Scripts', { checked: 5, copied: 0, failed: [] }, 3)).toBe('Scripts: 0 of 5 files copied in 3 ms');
  });

  it('opens the window before the large copy: the app copies only small files before it, the rest after', () => {
    const host = fs.readFileSync(path.resolve(__dirname, '../electron/host.ts'), 'utf8');
    expect(host).not.toContain('fs.cpSync(');
    const repoRootFn = host.slice(host.indexOf('function repoRoot()'), host.indexOf('function builderBundleReady('));
    expect(repoRootFn).toContain('copyChangedSync(src, dest, (rel) => rel.toLowerCase() === BUILDER_MODULES.toLowerCase())');
    const readyFn = host.slice(host.indexOf('function builderReady()'));
    const readyBody = readyFn.slice(0, readyFn.indexOf('return builderModules;'));
    expect(readyBody).toContain('await copyChanged(path.join(src, BUILDER_MODULES), path.join(dest, BUILDER_MODULES), 8,');
    // What happened is written where it can be read after a first start or an update.
    expect(host).toContain("path.join(app.getPath('userData'), 'logs', 'repo-copy.log')");
    // The marker is written only when every file made it, so a failed copy is tried again.
    expect(readyBody).toMatch(/if \(result\.failed\.length\) throw[\s\S]*?fs\.writeFileSync\(marker, app\.getVersion\(\)\);/);
    // The copy starts once the window is on screen.
    const onReady = host.slice(host.indexOf('function onReady()'));
    expect(onReady.slice(0, onReady.indexOf('void checkForUpdates();'))).toMatch(/win\.once\('show', prepareRepo\)/);
    // Everything that runs the builder waits for that copy.
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../electron', rel), 'utf8');
    expect(read('buildRun.ts')).toMatch(/await host\.builderReady\(\);[\s\S]*?return start\(host, body\);/);
    expect(read('features/doctor/collect.ts')).toMatch(/await ctx\.builderReady\(\);[\s\S]*?builder', 'dist', 'cli\.js'/);
    expect(read('features/library/index.ts')).toMatch(/ctx\.builderReady\(\)[\s\S]*?filesGate\(ctx\.repoRoot\(\)/);
  });
});
