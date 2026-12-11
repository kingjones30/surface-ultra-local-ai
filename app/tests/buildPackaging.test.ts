import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { builtinModules, createRequire } from 'module';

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

type ExtraResource = { from: string; to: string; filter?: string[] };

function loadConfig(): { extraResources: ExtraResource[] } {
  return createRequire(__filename)('../electron-builder.config.cjs');
}

function sourceFiles(dir: string, pattern = /\.(ts|mts|cts)$/): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full, pattern);
    return pattern.test(entry.name) && !/\.d\.ts$/.test(entry.name) ? [full] : [];
  });
}

/** Packages the main process loads at run time: value imports, export-from, dynamic import() and require(). */
function runtimePackages(dir: string, pattern?: RegExp): Set<string> {
  const found = new Set<string>();
  const add = (spec: string) => {
    if (spec.startsWith('.') || spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0])) return;
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (name !== 'electron') found.add(name);
  };
  for (const file of sourceFiles(dir, pattern)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\b(?:import|export)\s+(type\s+)?[^;'"]*?\bfrom\s+['"]([^'"]+)['"]/g)) if (!m[1]) add(m[2]);
    for (const m of text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) add(m[1]);
    for (const m of text.matchAll(/\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1]);
  }
  return found;
}

describe('what the installer carries', () => {
  it('ships repo folders without Python caches, logs, weights or secrets', () => {
    const repoFolders = loadConfig().extraResources.filter((r) => r.from.startsWith('../') && Array.isArray(r.filter));
    expect(repoFolders.map((r) => r.to)).toEqual(
      expect.arrayContaining(['repo/scripts', 'repo/recipes', 'repo/services', 'repo/npu', 'repo/standards', 'repo/docs/examples']),
    );
    for (const resource of repoFolders) {
      // A .pyc records the full path of the PC that compiled it, user name included.
      for (const rule of ['!**/__pycache__{,/**}', '!**/*.{pyc,pyo}', '!**/.venv{,/**}', '!**/.env', '!**/.env.*', '!**/*.{pfx,p12,pem,key,snk}']) {
        expect(resource.filter, `${resource.to} must exclude ${rule}`).toContain(rule);
      }
    }
  });

  it('ships every file the build gates read from builder/ (a missing vision image failed the quality gate on every install)', () => {
    const builderRoot = path.join(__dirname, '..', '..', 'builder');
    const shipped = loadConfig().extraResources.filter((r) => r.to.startsWith('repo/builder/'));
    const gates = sourceFiles(path.join(builderRoot, 'src', 'gates'));
    const needed = new Set<string>();
    for (const file of gates) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/path\.join\(ctx\.settings\.repoRoot,\s*'builder',\s*((?:'[^']+',?\s*)+)\)/g)) {
        needed.add(['builder', ...[...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])].join('/'));
      }
    }
    expect([...needed]).toContain('builder/assets/heron-6274.png');
    for (const rel of needed) {
      expect(fs.existsSync(path.join(builderRoot, '..', rel)), `${rel} is missing from the repo`).toBe(true);
      expect(shipped.some((r) => `repo/${rel}`.startsWith(`${r.to}/`)), `${rel} is read by a gate but not shipped`).toBe(true);
    }
  });

  it('packs only the packages the main process loads; the renderer is already bundled by Vite', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const shipped = Object.keys(pkg.dependencies).sort();
    const loaded = [...runtimePackages(path.join(__dirname, '..', 'electron'))].sort();
    // Every package the main process loads must ship, or the installed app fails to start.
    for (const name of loaded) expect(shipped, `${name} is loaded by electron/ but not in dependencies`).toContain(name);
    // Anything else in dependencies is dead weight in app.asar (lucide-react alone is 34 MB).
    for (const name of shipped) expect(loaded, `${name} is in dependencies but electron/ never loads it`).toContain(name);
  });

  it('declares every package the build scripts import, never relying on one another package happens to bring', () => {
    // esbuild (scripts/bundle-preload.mjs) once arrived only because vitest 3 depended on it; vitest 5 does not.
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const declared = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]);
    const used = runtimePackages(path.join(__dirname, '..', 'scripts'), /\.(mjs|cjs|js)$/);
    expect([...used]).toEqual(expect.arrayContaining(['esbuild', '@resvg/resvg-js']));
    for (const name of used) expect(declared.has(name), `${name} is imported by scripts/ but not declared in package.json`).toBe(true);
  });

  it('locks the Electron fuses: only Node mode stays, for the builder CLI; app.asar must match its embedded hash', () => {
    const config = (createRequire(__filename)('../electron-builder.config.cjs') as { electronFuses: Record<string, boolean> }).electronFuses;
    expect(config).toEqual({
      runAsNode: true,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
    });
    // runAsNode must stay on exactly as long as the app runs the builder as its own binary in Node mode.
    const launch = fs.readFileSync(path.join(__dirname, '..', 'electron', 'buildLaunch.ts'), 'utf8');
    expect(launch).toContain("ELECTRON_RUN_AS_NODE: '1'");
  });

  it('stages the builder without a shell when npm starts the build', () => {
    const stage = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'stage-builder.mjs'), 'utf8');
    expect(stage).toContain('spawnSync(process.execPath, [npmCli, ...args], { cwd, stdio: \'inherit\' })');
  });

  it('drops debug symbols from the staged builder', () => {
    const stage = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'stage-builder.mjs'), 'utf8');
    expect(stage).toMatch(/\\\.pdb\$\/i/);
    const staged = path.join(__dirname, '..', '.builder-stage', 'node_modules');
    if (fs.existsSync(staged)) {
      const pdb: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (/\.pdb$/i.test(entry.name)) pdb.push(full);
        }
      };
      walk(staged);
      expect(pdb).toEqual([]);
    }
  });
});
