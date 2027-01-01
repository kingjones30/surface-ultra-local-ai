// The same questions to the C++ core and to the Electron app's own backend; every difference is printed.
// node native/tests/parity.mjs [part of a case's name]   Both sides get their own fresh folders, a fake router and no
// access to the user's data. Differences that are meant are listed in MEANT with the reason.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { auto, PLAYED_KEYS } from './parity-routing.mjs';
import { cases } from './parity-cases.mjs';

const native = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.dirname(native);
const app = path.join(repo, 'app');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'su-parity-'));
const only = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '';
const { build } = createRequire(path.join(app, 'package.json'))('esbuild');

// ---- a router and services that answer the same to both
const asked = [];
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};
const catalogFile = path.join(repo, 'recipes', 'catalog.json');
const ids = JSON.parse(fs.readFileSync(catalogFile, 'utf8')).recipes.map((r) => r.id);
const meaning = (text) => {   // the same words give the same direction, which is all a search needs
  const v = new Array(32).fill(0.01);
  for (const word of text.toLowerCase().split(/\W+/).filter(Boolean)) v[zlib.crc32(word) % 32] += 1;
  return v;
};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    asked.push({ from: req.headers['x-side'], line: `${req.method} ${req.url}`, body });
    if (req.url === '/health') return json(res, { status: 'ok' });
    if (req.url === '/models') return json(res, { data: [{ id: ids[0], status: { value: 'loaded' } }, { id: ids[1], status: { value: 'unloaded' } }] });
    if (req.url.startsWith('/props')) return json(res, { default_generation_settings: { n_ctx: 4096 }, chat_template: 'x' });
    if (req.url === '/models/load') return json(res, { success: true });
    if (req.url === '/v1/chat/completions') {
      return json(res, { choices: [{ message: { content: ' 51 ', reasoning_content: 'über 51' } }], usage: { completion_tokens: 7 } });
    }
    if (req.url === '/v1/embeddings') {
      const data = JSON.parse(body).input.map((text, index) => ({ index, embedding: meaning(text) }));
      return json(res, { data, model: 'played', backend: 'cpu' });
    }
    if (req.url === '/v1/rerank') {
      const { query, documents } = JSON.parse(body);
      const words = query.toLowerCase().split(/\W+/).filter(Boolean);
      const results = documents.map((d, index) => ({ index, relevance_score: words.filter((w) => d.toLowerCase().includes(w)).length }));
      return json(res, { results: results.sort((a, b) => b.relevance_score - a.relevance_score), model: 'played', backend: 'cpu' });
    }
    if (req.url.startsWith('/auto/')) {
      const answer = auto(req.url.slice(6), body);
      return json(res, answer.body, answer.status);
    }
    return json(res, { error: 'no' }, 404);
  });
});
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
const port = server.address().port;

// ---- two sides
const tracked = execFileSync('git', ['ls-files', '-z', 'scripts', 'recipes', 'standards', 'config'], { cwd: repo }).toString().split('\0').filter(Boolean);
// Scripts that would start real servers are played: they say what they were given, and one of them fails.
const played = {
  'scripts/Start-Local-Models.ps1': 'Write-Output "router $args"\n[Console]::Error.WriteLine("a warning")\nexit 0\n',
  'scripts/Start-AI-Services.ps1': 'Write-Output "services $args"\nexit 3\n',
  // Keys are never stored from here: this one says what it was given, on the command line and by standard input.
  'scripts/auto_outside.py': PLAYED_KEYS,
};
const content = (f) => (played[f] === undefined ? fs.readFileSync(path.join(repo, f)) : Buffer.from(played[f]));
const lay = (dir) => {
  for (const f of tracked) {
    const to = path.join(dir, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, content(f));
  }
};
const engineDir = process.env.SU_TEST_ENGINE ?? '';
const surroundings = (side) => ({
  ...process.env, SURFACE_ULTRA_SERVICESPORT: String(port), LOCALAPPDATA: path.join(work, side, 'local'), APPDATA: path.join(work, side, 'roaming'), USERPROFILE: path.join(work, side, 'home'),
});

class Side {
  constructor(name, program, args, env, encode, decode) {
    this.name = name;
    this.waiting = new Map();
    this.pushes = [];
    this.next = 1;
    this.encode = encode;
    this.child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.errors = '';
    this.child.stderr.on('data', (d) => { this.errors += d; });
    createInterface({ input: this.child.stdout }).on('line', (l) => {
      const m = decode(l);
      if (m?.push) this.pushes.push(m);
      if (!m?.id) return;
      this.waiting.get(m.id)?.(m);
      this.waiting.delete(m.id);
    });
  }
  ask(call, args) {
    const id = this.next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ error: 'no answer in 90 s' }), 90_000);
      this.waiting.set(id, (m) => { clearTimeout(timer); resolve('error' in m ? { error: m.error } : { value: m.value ?? null }); });
      this.child.stdin.write(`${this.encode(id, call, args)}\n`);
    });
  }
}

async function electronSide() {
  const root = path.join(work, 'ts');
  await build({
    bundle: true, logLevel: 'error', entryPoints: [path.join(native, 'tests', 'original', 'main.ts')], platform: 'node', format: 'cjs', target: 'node24',
    outfile: path.join(root, 'app', 'dist-electron', 'main.js'), external: ['pdfjs-dist', 'pdfjs-dist/*'],
    alias: { electron: path.join(native, 'tests', 'original', 'electronModule.ts'), 'electron-updater': path.join(native, 'tests', 'original', 'updaterModule.ts') },
  });
  for (const f of ['package.json', 'brand.json']) fs.copyFileSync(path.join(app, f), path.join(root, 'app', f));
  lay(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const env = { ...surroundings('ts'), SUPER_ULTRA_NATIVE_DATA: path.join(root, 'data'), SUPER_ULTRA_NATIVE_HOST: path.join(native, '.build', 'none.exe') };
  return new Side('electron', process.execPath, [path.join(root, 'app', 'dist-electron', 'main.js')], env,
    (id, ch, args) => `U${JSON.stringify({ t: 'invoke', id, ch, args })}`,
    (l) => {
      if (l[0] !== 'U') return null;
      const m = JSON.parse(l.slice(1));
      if (m.t === 'push') return { push: m.ch, value: m.p };
      return m.ok === false || m.e ? { id: m.id, error: m.e ?? m.error } : { id: m.id, value: m.v };
    });
}
function coreSide() {
  const root = path.join(work, 'core');
  lay(path.join(root, 'install', 'repo'));
  lay(path.join(root, 'repo'));
  const files = Object.fromEntries(tracked.map((f) => [f, crypto.createHash('sha256').update(content(f)).digest('hex')]));
  fs.writeFileSync(path.join(root, 'files.json'), JSON.stringify(files));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const { version } = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
  const { repoUrl } = JSON.parse(fs.readFileSync(path.join(app, 'brand.json'), 'utf8'));
  const env = {
    ...surroundings('core'), SU_INSTALL: path.join(root, 'install'), SU_DATA: path.join(root, 'data'), SU_REPO: path.join(root, 'repo'),
    SU_LOCAL: path.join(work, 'core', 'local', 'Super Ultra'), SU_FILES: path.join(root, 'files.json'), SU_VERSION: version, SU_REPO_URL: repoUrl,
    SUPER_ULTRA_NATIVE_DATA: path.join(root, 'data'),
  };
  return new Side('core', path.join(process.env.SU_BUILD ?? path.join(native, '.build'), 'core_ask.exe'), [], env, (id, call, args) => JSON.stringify({ id, call, args }), (l) => JSON.parse(l));
}

// ---- comparing
const normal = (side, value) => {
  const from = path.join(work, side.name === 'core' ? 'core' : 'ts');
  const esc = (s) => JSON.stringify(s).slice(1, -1);
  const text = JSON.stringify(value) ?? 'null';
  return JSON.parse(text.replaceAll(esc(path.join(from, 'install', 'repo')), 'REPO').replaceAll(esc(path.join(from, 'repo')), 'REPO').replaceAll(esc(from), 'HOME').replaceAll('Super Ultra Native', 'Super Ultra'));
};
const sorted = (v) => {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, sorted(v[k])]));
};
const differences = (a, b, at, out) => {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[k], b[k], `${at}.${k}`, out);
  } else if (at.endsWith('.freeDiskGB') && Math.abs(a - b) < 1) {  // asked a moment apart, on a disk that is in use
  } else if (a !== b) out.push([at, a, b]);
};

const list = cases({ port, ids, engineDir, work, repo }).filter((c) => !only || c.call.includes(only) || c.setup);
const sides = [await electronSide(), coreSide()];
let good = 0;
let bad = 0;
for (const c of list) {
  const answers = await Promise.all(sides.map(async (s) => {
    const root = path.join(work, s.name === 'core' ? 'core' : 'ts');
    await c.before?.(root, s.name === 'core' ? path.join(root, 'repo') : root);
    const args = typeof c.args === 'function' ? c.args(root) : c.args ?? [];
    const a = normal(s, await s.ask(c.call, args));
    return sorted(c.look ? c.look(a, root, s) : a);
  }));
  const diff = [];
  differences(answers[0], answers[1], c.call, diff);
  const real = diff.filter(([at]) => !(c.meant ?? []).some((m) => at.startsWith(`${c.call}.${m}`)));
  if (real.length) {
    bad++;
    console.log(`DIFFERENT ${c.name ?? c.call} ${JSON.stringify(typeof c.args === 'function' ? '(folder)' : c.args ?? []).slice(0, 160)}`);
    for (const [at, a, b] of real.slice(0, 8)) console.log(`   ${at}\n      electron ${JSON.stringify(a)?.slice(0, 300)}\n      core     ${JSON.stringify(b)?.slice(0, 300)}`);
  } else good++;
}
for (const s of sides) {
  s.child.stdin.end();
  if (s.errors.trim() && process.argv.includes('--errors')) console.log(`${s.name}: ${s.errors.slice(-1500)}`);
}
server.close();
console.log(`parity: ${good} the same, ${bad} different`);
setTimeout(() => {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  process.exit(bad ? 1 : 0);
}, 500);
