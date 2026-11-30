// Production bundle of the builder CLI for the packaged app.
// Compiles builder/dist, then installs production dependencies into app/.builder-stage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const builderDir = path.resolve(appDir, '..', 'builder');
const stageDir = path.join(appDir, '.builder-stage');

function run(args, cwd) {
  // Under `npm run dist`, npm names its own CLI script: run it with this Node, no shell. A shell is only the
  // fallback for running this file directly (npm on Windows is npm.cmd, which Node will not start without one).
  const npmCli = process.env.npm_execpath;
  const result = npmCli && /\.c?js$/i.test(npmCli) && fs.existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    process.stderr.write(`npm ${args.join(' ')} failed (${path.basename(cwd)})\n`);
    process.exit(result.status ?? 1);
  }
}

if (!fs.existsSync(path.join(builderDir, 'package.json')) || !fs.existsSync(path.join(builderDir, 'package-lock.json'))) {
  process.stderr.write('builder package.json and package-lock.json are required.\n');
  process.exit(1);
}

if (!fs.existsSync(path.join(builderDir, 'node_modules', 'typescript', 'package.json'))) {
  run(['ci'], builderDir);
}
run(['run', 'build'], builderDir);
if (!fs.existsSync(path.join(builderDir, 'dist', 'cli.js'))) {
  process.stderr.write('builder dist/cli.js was not produced.\n');
  process.exit(1);
}

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });
for (const name of ['package.json', 'package-lock.json']) {
  fs.copyFileSync(path.join(builderDir, name), path.join(stageDir, name));
}
run(['ci', '--omit=dev'], stageDir);
fs.cpSync(path.join(builderDir, 'dist'), path.join(stageDir, 'dist'), { recursive: true });

// The app is Windows on Arm64 only: drop native binaries for other systems and CPUs.
const nm = path.join(stageDir, 'node_modules');
const pruned = [];
function prune(rel) {
  const full = path.join(nm, rel);
  if (fs.existsSync(full)) { fs.rmSync(full, { recursive: true, force: true }); pruned.push(rel); }
}
prune(path.join('@microsoft', 'mxc-sdk', 'bin', 'x64'));
const prebuilds = path.join(nm, 'node-pty', 'prebuilds');
if (fs.existsSync(prebuilds)) {
  for (const name of fs.readdirSync(prebuilds)) if (name !== 'win32-arm64') prune(path.join('node-pty', 'prebuilds', name));
}
const conpty = path.join(nm, 'node-pty', 'third_party', 'conpty');
if (fs.existsSync(conpty)) {
  for (const version of fs.readdirSync(conpty)) {
    for (const name of fs.readdirSync(path.join(conpty, version))) {
      if (name !== 'win10-arm64') prune(path.join('node-pty', 'third_party', 'conpty', version, name));
    }
  }
}
// Debug symbols (.pdb) are never loaded at run time, add about 26 MB, and record the paths of the PC that built them.
function pruneDebugSymbols(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) pruneDebugSymbols(full);
    else if (entry.isFile() && /\.pdb$/i.test(entry.name)) { fs.rmSync(full, { force: true }); pruned.push(path.relative(nm, full)); }
  }
}
if (fs.existsSync(nm)) pruneDebugSymbols(nm);
if (pruned.length) process.stdout.write(`Pruned non-Arm64 binaries and debug symbols: ${pruned.join(', ')}\n`);

const cli = path.join(stageDir, 'dist', 'cli.js');
const zod = path.join(stageDir, 'node_modules', 'zod', 'package.json');
if (!fs.existsSync(cli) || !fs.existsSync(zod)) {
  process.stderr.write('Builder stage is missing dist/cli.js or production dependencies.\n');
  process.exit(1);
}
process.stdout.write('Builder staged for packaging.\n');
