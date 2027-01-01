// Where the web app's packages are (app/node_modules, or a folder further up).
import fs from 'node:fs';
import path from 'node:path';

const app = path.resolve(import.meta.dirname, '..', '..', 'app');

export function packageFolder(name) {
  for (let at = app; ; at = path.dirname(at)) {
    const folder = path.join(at, 'node_modules', name);
    if (fs.existsSync(folder)) return folder;
    if (at === path.dirname(at)) throw new Error(`${name} is not there: run "npm ci" in ${app}`);
  }
}
