// The layers of the app, checked in its own source text: who may include whom, who may touch the disk or start a
// program, and how long a line may be. node tests/layers.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const native = path.resolve(import.meta.dirname, '..');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: native, encoding: 'utf8' }).split('\n')
  .filter((f) => /\.(cpp|h)$/.test(f) && fs.existsSync(path.join(native, f)));
const where = new Map(files.map((f) => [path.basename(f), path.dirname(f)]));  // names are used once
let bad = 0;
const fail = (file, line, why) => {
  bad++;
  console.log(`FAIL ${file}:${line + 1} ${why}`);
};

// Each folder may use itself and these.
const below = {
  core: ['engine', 'core/build', 'core/pdf'],
  'core/pdf': ['core'],  // bytes in, text out; it knows only how to unpack them
  'core/build': ['core', 'engine'],  // Build Mode; the rest of the core sees only deploy.h
  engine: ['core'],  // json.h and logic.h only, see below
  ui: ['host'],  // resource.h: the numbers of the font and the icon
  app: ['core', 'engine', 'ui', 'host'],  // system.h: clipboard, dialogs, posted work
  host: ['app', 'core', 'engine', 'ui', 'setup'],
  setup: ['core', 'engine', 'ui', 'host'],
};
const only = { 'core>core/build': [], 'core>core/pdf': ['pdf.h'], 'core/pdf>core': ['archive.h'], 'engine>core': ['json.h', 'logic.h', 'os.h'], 'ui>host': ['resource.h'], 'app>host': ['system.h', 'sound.h'], 'setup>host': ['hardening.h', 'resource.h', 'system.h'], 'host>setup': ['install.h'] };

// What a page must leave to the core. state.json, the window's own small file, is the one exception.
const forbidden = /\b(os::(readFile|writeFile|list|removeFile|removeTree|makeFolders|move)|process::|net::|loopback_http|CreateFileW|CreateProcessW|ShellExecute\w*|LoadLibrary\w*|RegSetValue\w*)\b/;
// Every program starts in core/programs, except these: the contained ones, the updater, the installer's own starts.
const starters = ['core/programs.cpp', 'core/container.cpp', 'core/updates.cpp', 'setup/install.cpp', 'setup/main.cpp'];
const sockets = ['core/net.cpp', 'core/egress.cpp', 'engine/loopback.cpp'];

for (const file of files) {
  const folder = path.dirname(file);
  const lines = fs.readFileSync(path.join(native, file), 'utf8').split('\n');
  lines.forEach((line, n) => {
    const named = line.match(/^#include "([^"]+)"/)?.[1];
    const from = named && where.get(path.basename(named));
    if (from && from !== folder && below[folder]) {
      if (!below[folder].includes(from)) fail(file, n, `${folder}/ may not use ${from}/${path.basename(named)}`);
      const list = only[`${folder}>${from}`];
      if (list && !list.includes(path.basename(named)) && file !== 'core/deploy.h') fail(file, n, `${folder}/ may use only ${list.join(', ')} of ${from}/`);
    }
    const code = line.replace(/\/\/.*/, '');
    if (folder === 'app' && forbidden.test(code) && !code.includes('state.json')) fail(file, n, 'a page leaves this to the core');
    if (folder === 'ui' && forbidden.test(code)) fail(file, n, 'the drawing kit knows no files and no programs');
    const product = !file.startsWith('tests/') && !file.includes('/tests/');
    if (product && /\b(CreateProcessW|CreateProcessAsUserW|ShellExecuteExW?|ShellExecuteW|WinExec|_?w?system)\s*\(/.test(code) && !starters.includes(file) && !code.includes('system(')) {
      if (file !== 'host/system.cpp') fail(file, n, 'programs start in core/programs only');
    }
    if (product && folder !== 'app' && /(^|[^:\w.>])(connect|WSAConnect|WinHttpConnect|InternetOpen\w*)\s*\(/.test(code) && !sockets.includes(file)) fail(file, n, 'connections are made in core/net, core/egress and engine/loopback only');
    if (/\b(strcpy|strcat|sprintf|vsprintf|gets|wcscpy|wcscat|lstrcpy\w*|alloca)\s*\(/.test(code)) fail(file, n, 'this function does not know how much room there is');
    if (/\t/.test(line)) fail(file, n, 'a tab');
    if (/\.gap\((?:[3-9]\d|\d{3,})\)/.test(code)) fail(file, n, 'gap is a distance, not the height of something drawn');
    // A long sentence for the user, or a long name of Windows, stays in one piece.
    if (line.length > 120 && !/"/.test(line) && !/[A-Z_]{40}/.test(line)) fail(file, n, `${line.length} columns`);
  });
}
// Every call the core offers has somebody who makes it. One without is a button that was forgotten, or dead code.
const asked = ['settings:get', 'catalog', 'models:get-settings'];  // by tests/parity.mjs, to see what the core has in mind
const texts = files.filter((f) => !f.startsWith('tests/') && !f.includes('/tests/')).map((f) => [f, fs.readFileSync(path.join(native, f), 'utf8')]);
const offered = texts.flatMap(([f, text]) => [...text.matchAll(/\bon\("([\w:-]+)"/g)].map((m) => ({ f, name: m[1], line: text.slice(0, m.index).split('\n').length - 1 })));
const rest = texts.map(([, text]) => text.replace(/\bon\("[\w:-]+"/g, '')).join('\n');
for (const { f, name, line } of offered) {
  if (!asked.includes(name) && !rest.includes(`"${name}"`)) fail(f, line, `nobody calls ${name}`);
}
console.log(`layers: ${files.length} files, ${bad} places against the rules`);
process.exit(bad ? 1 : 0);
