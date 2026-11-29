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
  const result = spawnSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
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

const cli = path.join(stageDir, 'dist', 'cli.js');
const zod = path.join(stageDir, 'node_modules', 'zod', 'package.json');
if (!fs.existsSync(cli) || !fs.existsSync(zod)) {
  process.stderr.write('Builder stage is missing dist/cli.js or production dependencies.\n');
  process.exit(1);
}
process.stdout.write('Builder staged for packaging.\n');
