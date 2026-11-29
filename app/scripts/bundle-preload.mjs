// Bundles electron/preload.ts into ONE file. The window runs with sandbox: true, and a sandboxed preload may only
// require('electron') and a few built-ins: a require('./features/ids') left by tsc makes the preload throw, the
// renderer then finds no bridge and the installed app falls back to preview mode.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function bundlePreload({ write = true } = {}) {
  const result = await build({
    entryPoints: [path.join(root, 'electron', 'preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    outfile: path.join(root, 'dist-electron', 'preload.js'),
    write,
    logLevel: 'silent',
  });
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await bundlePreload();
  console.log('preload bundled: dist-electron/preload.js');
}
