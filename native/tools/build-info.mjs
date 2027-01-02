// Writes build_info.cpp: what is fixed when the app is built (core/core.h, struct Build), with the SHA-256 of every
// file that is installed below repo\. It is compiled into the program, so the program's signature covers it.
//   node build-info.mjs OUT.cpp [--stage FOLDER]     with --stage it also lays those files out below FOLDER
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { packageFolder } from './packages.mjs';
import { put } from './put.mjs';

const native = path.resolve(import.meta.dirname, '..');
const root = path.dirname(native);
const [out, flag, stage] = process.argv.slice(2);
const json = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const brand = json('app/brand.json');
// Its own number: the Electron app beside it counts by itself (app/package.json).
const version = process.env.SU_VERSION || fs.readFileSync(path.join(native, 'VERSION'), 'utf8').trim();
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`"${version}" is not a version`);

// Only what git tracks, so a build on any PC holds the same files. No tests, no pictures for the web site, and of
// config only the examples: the other files there are the user's, and a shipped one would be put back at every start.
const folders = ['scripts', 'recipes', 'standards', 'config', 'services', 'npu', 'patches', 'docs'];
const seen = 'builder/assets/heron-6274.png';  // the picture a model has to read in the quality check
const skipped = [/^config\/(?!.*\.example\.)/, /(^|\/)\.git/, /^scripts\/tests\//, /\/test_[^/]*\.py$/, /\.(png|jpe?g|gif|mp4|webp)$/i, /^docs\/.*\.html$/];
const tracked = execFileSync('git', ['ls-files', '-z', ...folders, seen], { cwd: root, maxBuffer: 1 << 26 });
const files = tracked.toString().split('\0').filter((f) => f && (f === seen || !skipped.some((s) => s.test(f)))).sort();
const wanted = new Set(files.map((f) => path.normalize(f)));
if (stage && fs.existsSync(path.join(stage, 'repo'))) {
  const there = path.join(stage, 'repo');
  for (const entry of fs.readdirSync(there, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (entry.isFile() && !wanted.has(path.relative(there, full))) fs.rmSync(full);  // no longer shipped
  }
}
const rows = files.map((file) => {
  const data = fs.readFileSync(path.join(root, file));
  if (stage) {
    const to = path.join(stage, 'repo', file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    put(to, data);
  }
  return [file, createHash('sha256').update(data).digest('hex')];
});

const text = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
// A release takes the newest published engine: tools/release.ps1 sets these two. Until 2027-01-02 the repository had
// another name, and the engine releases from before then still say so. They are the same releases.
const repoUrl = brand.repoUrl.replace(/\/+$/, '');
const former = 'https://github.com/kingjones30/surface-ultra-local-ai/', ours = 'https://github.com/kingjones30/super-ultra';
const engineUrl = process.env.SU_ENGINE_URL ?? brand.engineUrl;
const known = {
  repoUrl,
  engineUrl: repoUrl === ours && engineUrl.startsWith(former) ? `${repoUrl}/${engineUrl.slice(former.length)}` : engineUrl,
  engineSha256: process.env.SU_ENGINE_SHA256 ?? brand.engineSha256,
};
if (known.engineUrl && (!known.engineUrl.startsWith(`${known.repoUrl}/releases/download/engine-`) || /\s|\.\.|[?#]/.test(known.engineUrl))) {
  throw new Error('the engine address is not a release of this repository');
}
if (known.engineUrl && !/^[0-9a-f]{64}$/.test(known.engineSha256)) throw new Error('the engine has no SHA-256');
for (const [name, value] of Object.entries(known)) {
  if (/[^\x20-\x7e]/.test(value)) throw new Error(`brand.json: ${name} has characters that do not belong in it`);
}
const source = `// Written by tools/build-info.mjs. Do not edit.
#include "core.h"

namespace core {
const Build& build() {
  static const Build b = {
      ${text(version)}, ${text(known.repoUrl)}, ${text(known.engineUrl)}, ${text(known.engineSha256)},
      ${fs.existsSync(path.join(root, 'app/beta.json'))}, ${/^[\d.]+-(beta|private)\b/.test(version)},
      {
${rows.map(([f, h]) => `          {${text(f)}, ${text(h)}},`).join('\n')}
      }};
  return b;
}
}  // namespace core
`;
put(out, source);
put(path.join(path.dirname(out), 'version.h'), `// Written by tools/build-info.mjs. Do not edit.
#define SU_VERSION "${version}"
#define SU_VERSION_NUMBERS ${version.split('-')[0].split('.').join(',')},0
`);
console.log(`build_info.cpp: version ${version}, ${rows.length} files${stage ? ` laid out in ${stage}` : ''}`);
if (stage) {  // the licences of everything that is inside: the app, one font, the icons
  const licence = (title, file) => `${title}\n${'='.repeat(title.length)}\n\n${fs.readFileSync(file, 'utf8').replace(/\r/g, '').trim()}\n`;
  put(path.join(stage, 'Licences.txt'), [
    licence('Super Ultra', path.join(root, 'LICENSE')),
    licence('Space Grotesk (the font of the headings)', path.join(packageFolder('@fontsource-variable/space-grotesk'), 'LICENSE')),
    licence('Lucide (the icons)', path.join(packageFolder('lucide-react'), 'LICENSE')),
  ].join('\n\n'));
}
