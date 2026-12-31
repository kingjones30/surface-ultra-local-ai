// Every call and every script that a page of the Electron app uses has a page here that uses it too, or a named
// replacement that is really in use. A call that exists in the core and hangs on no button is found here.
// node tests/wiring.mjs
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const native = path.resolve(import.meta.dirname, '..');
const pages = path.join(native, '..', 'app', 'src');
const read = (folder, kind) => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && kind.test(f.name) && !/\.test\./.test(f.name))
  .map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')).join('\n');

// What the window does itself here, without asking: the text that has to be in its sources instead.
const replaced = {
  brand: 'kAppId',  // name and colours are compiled in
  catalog: 'readCatalog(core->catalog()',
  'dashboard:engine': '"router:stop"',
  'dialog:modelsDir': 'sys::fileDialog(',
  'docs:pick': 'sys::fileDialog(',
  'engine:pick': 'sys::fileDialog(',
  'local:open': 'loopback',  // no page may talk to a port in the Electron app; here the engine layer does
  'local:abort': 'loopback',
  'models:get-settings': 'readOverrides()',
  'settings:get': 'core->settings()',
  'shell:openExternal': '"link:open"',
  'tour:get': 's.tourSeen',
  'tour:set': 's.tourSeen = true',
  'Install-Startup.ps1': '"startup:set"',
  'Start-Local-Models.ps1': '"router:start"',
  'Stop-Local-Models.ps1': '"router:stop"',
};
const own = ['app', 'host', 'ui', 'engine'];
for (const folder of fs.readdirSync(native)) {  // an edition has pages of its own, and its own list
  const list = path.join(native, folder, 'tests', 'replaced.mjs');
  if (!fs.existsSync(list)) continue;
  own.push(folder);
  Object.assign(replaced, (await import(pathToFileURL(list))).default);
}

const electron = read(pages, /\.tsx?$/);
const here = own.map((f) => read(path.join(native, f), /\.(cpp|h)$/)).join('\n');
const used = new Set([
  ...[...electron.matchAll(/\binvoke(?:<[^(]*>)?\(\s*'([\w:-]+)'/g)].map((m) => m[1]),
  ...[...electron.matchAll(/'([A-Z][\w-]+\.ps1)'/g)].map((m) => m[1]),
]);
let bad = 0;
for (const name of [...used].sort()) {
  const instead = replaced[name];
  if (instead === null || here.includes(`"${name}"`) || (instead && here.includes(instead))) continue;
  bad++;
  console.log(`FAIL no page here uses ${name}${instead ? `, nor ${instead}` : ''}`);
}
if (used.size < 100) {
  bad++;
  console.log(`FAIL only ${used.size} calls found in the Electron pages`);
}
console.log(`wiring: ${used.size - bad} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
