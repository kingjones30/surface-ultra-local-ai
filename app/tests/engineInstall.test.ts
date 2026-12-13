import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import type { AddressInfo } from 'net';
import {
  ENGINE_SOURCE_FILE, ENGINE_STAGING_DIR, engineNotPublishedMessage, enginePresent, engineTag, engineUpdateState, ensureEngine, installEngine,
  readInstalledEngine, scriptNeedsEngine, updateEngine, type EngineProgress, type EngineUpdateDeps,
} from '../electron/engineInstall';
import { packStoredZip } from '../electron/zipSafe';

const exeBytes = Buffer.from('MZ engine test bytes');
const goodZip = packStoredZip([
  { name: 'llama-server.exe', data: exeBytes },
  { name: 'ggml-cuda.dll', data: Buffer.from('dll bytes') },
]);
const noExeZip = packStoredZip([{ name: 'ggml-cuda.dll', data: Buffer.from('dll bytes') }]);
const newExeBytes = Buffer.from('MZ engine revision 2');
const newZip = packStoredZip([
  { name: 'llama-server.exe', data: newExeBytes },
  { name: 'ggml-cuda.dll', data: Buffer.from('dll bytes 2') },
  { name: 'mtmd.dll', data: Buffer.from('new dll') },
]);
const OLD_URL_PATH = '/kingjones30/surface-ultra-local-ai/releases/download/engine-100-1/super-ultra-engine-win-arm64.zip';
const NEW_URL_PATH = '/kingjones30/surface-ultra-local-ai/releases/download/engine-100-2/super-ultra-engine-win-arm64.zip';
const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

let server: http.Server;
let base = '';
const hits: Record<string, number> = {};
let root = '';

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-install-'));
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    hits[url] = (hits[url] ?? 0) + 1;
    if (url === '/engine.zip') { res.writeHead(200, { 'Content-Length': goodZip.length }); res.end(goodZip); return; }
    if (url === '/slow.zip' || url === '/slow-shared.zip') { setTimeout(() => { res.writeHead(200, { 'Content-Length': goodZip.length }); res.end(goodZip); }, 150); return; }
    if (url === '/moved.zip') { res.writeHead(302, { Location: '/engine.zip' }); res.end(); return; }
    if (url === '/range-gone.zip') {
      // The file behind the link changed: resume is refused, the whole file must be fetched again.
      if (req.headers.range) { res.writeHead(416); res.end(); return; }
      res.writeHead(200, { 'Content-Length': goodZip.length }); res.end(goodZip); return;
    }
    if (url === '/stall.zip') { return; } // never answers; the stall timer must drop it
    if (url === '/no-exe.zip') { res.writeHead(200, { 'Content-Length': noExeZip.length }); res.end(noExeZip); return; }
    if (url === OLD_URL_PATH) { res.writeHead(200, { 'Content-Length': goodZip.length }); res.end(goodZip); return; }
    if (url === NEW_URL_PATH) { res.writeHead(200, { 'Content-Length': newZip.length }); res.end(newZip); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

function freshDir(name: string): string {
  return path.join(root, name, 'engine');
}

describe('installing the AI engine before anything starts llama-server', () => {
  it('installs the engine on a PC that has none, then reuses it without downloading again', async () => {
    const dir = freshDir('clean');
    const lines: string[] = [];
    expect(enginePresent(dir)).toBe(false);
    const first = await ensureEngine(dir, { url: `${base}/engine.zip`, sha256: sha(goodZip) }, (line) => lines.push(line));
    expect(first).toEqual({ ok: true, installed: true });
    expect(fs.readFileSync(path.join(dir, 'llama-server.exe'))).toEqual(exeBytes);
    expect(fs.existsSync(path.join(dir, 'ggml-cuda.dll'))).toBe(true);
    expect(lines.some((line) => line.includes('100%'))).toBe(true);
    expect(lines.at(-1)).toBe('The AI engine is installed.');
    const before = hits['/engine.zip'];
    const second = await ensureEngine(dir, { url: `${base}/engine.zip`, sha256: sha(goodZip) }, () => undefined);
    expect(second).toEqual({ ok: true, installed: false });
    expect(hits['/engine.zip']).toBe(before);
  });

  it('reports progress for a progress bar: download percent, check, unpack, done', async () => {
    const dir = freshDir('progress');
    const seen: EngineProgress[] = [];
    const result = await installEngine(dir, { url: `${base}/engine.zip`, sha256: sha(goodZip) }, () => undefined, (p) => seen.push(p));
    expect(result.ok).toBe(true);
    const phases = seen.map((p) => p.phase);
    expect(phases[0]).toBe('download');
    expect(seen.filter((p) => p.phase === 'download').at(-1)?.percent).toBe(100);
    expect(phases.slice(-3)).toEqual(['check', 'unpack', 'done']);
    const failed: EngineProgress[] = [];
    await installEngine(freshDir('progress-bad'), { url: `${base}/engine.zip`, sha256: '0'.repeat(64) }, () => undefined, (p) => failed.push(p));
    expect(failed.at(-1)?.phase).toBe('failed');
  });

  it('gives a second caller the same progress while one install runs', async () => {
    const dir = freshDir('progress-shared');
    const source = { url: `${base}/slow-shared.zip`, sha256: sha(goodZip) };
    const a: string[] = [];
    const b: string[] = [];
    await Promise.all([
      installEngine(dir, source, () => undefined, (p) => a.push(p.phase)),
      installEngine(dir, source, () => undefined, (p) => b.push(p.phase)),
    ]);
    expect(a.at(-1)).toBe('done');
    expect(b.at(-1)).toBe('done');
  });

  it('downloads once when two starts ask for the engine at the same time', async () => {
    const dir = freshDir('together');
    const source = { url: `${base}/slow.zip`, sha256: sha(goodZip) };
    const [a, b] = await Promise.all([ensureEngine(dir, source, () => undefined), installEngine(dir, source, () => undefined)]);
    expect(a.ok && b.ok).toBe(true);
    expect(hits['/slow.zip']).toBe(1);
  });

  it('follows an allowed redirect, as GitHub release downloads do', async () => {
    const dir = freshDir('redirect');
    const result = await ensureEngine(dir, { url: `${base}/moved.zip`, sha256: sha(goodZip) }, () => undefined);
    expect(result.ok).toBe(true);
    expect(enginePresent(dir)).toBe(true);
  });

  it('refuses a download that does not match its SHA-256 and unpacks nothing', async () => {
    const dir = freshDir('bad-sha');
    const result = await ensureEngine(dir, { url: `${base}/engine.zip`, sha256: '0'.repeat(64) }, () => undefined);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/SHA-256/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('says so when the download has no llama-server.exe', async () => {
    const dir = freshDir('no-exe');
    const result = await ensureEngine(dir, { url: `${base}/no-exe.zip`, sha256: sha(noExeZip) }, () => undefined);
    expect(result).toEqual({ ok: false, error: 'The engine download did not contain llama-server.exe.' });
  });

  it('restarts the download when the server will not resume the partial file', async () => {
    const dir = freshDir('range-gone');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'engine.zip.part'), Buffer.from('stale-part'));
    const result = await installEngine(dir, { url: `${base}/range-gone.zip`, sha256: sha(goodZip) }, () => undefined);
    expect(result).toEqual({ ok: true, installed: true });
    expect(fs.readFileSync(path.join(dir, 'llama-server.exe'))).toEqual(exeBytes);
  });

  it('stops a stalled connection with a resume message instead of hanging', async () => {
    const dir = freshDir('stall');
    const result = await installEngine(dir, { url: `${base}/stall.zip`, sha256: sha(goodZip) }, () => undefined, undefined, { stallMs: 300 });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/stalled for 0 s with no data.*resumes/);
  }, 30_000);

  it('reports an HTTP error in plain words', async () => {
    const dir = freshDir('missing');
    const result = await ensureEngine(dir, { url: `${base}/gone.zip`, sha256: sha(goodZip) }, () => undefined);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/HTTP 404/);
  });

  it('refuses an address off GitHub and Hugging Face, and a missing SHA-256', async () => {
    const dir = freshDir('refused');
    expect((await ensureEngine(dir, { url: 'https://example.com/engine.zip', sha256: sha(goodZip) }, () => undefined)).error).toBe('That engine address is not allowed.');
    expect((await ensureEngine(dir, { url: `${base}/engine.zip`, sha256: '' }, () => undefined)).error).toMatch(/no SHA-256/);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('tells the user what to do when this build has no engine download', async () => {
    const dir = freshDir('unpublished');
    const result = await ensureEngine(dir, null, () => undefined);
    expect(result).toEqual({ ok: false, error: engineNotPublishedMessage(dir) });
    expect(result.error).toMatch(/Open Engine/);
  });

  it('knows which app scripts start llama-server', () => {
    expect(scriptNeedsEngine('Start-Local-Models.ps1', [])).toBe(true);
    expect(scriptNeedsEngine('Install-Startup.ps1', [])).toBe(true);
    expect(scriptNeedsEngine('Install-Startup.ps1', ['-Remove'])).toBe(false);
    expect(scriptNeedsEngine('Stop-Local-Models.ps1', [])).toBe(false);
    expect(scriptNeedsEngine('Start-AI-Services.ps1', [])).toBe(false);
    expect(scriptNeedsEngine('Add-Copilot-Provider.ps1', ['-Recipe', 'x'])).toBe(false);
  });

  it('checks the engine before a router script runs and before a real build spawns the builder', () => {
    const host = fs.readFileSync(path.resolve(__dirname, '../electron/host.ts'), 'utf8');
    const scriptRun = host.slice(host.indexOf('async function scriptRun('));
    expect(scriptRun.indexOf('scriptNeedsEngine(parsed.name, parsed.args)')).toBeGreaterThan(0);
    expect(scriptRun.indexOf('scriptNeedsEngine(parsed.name, parsed.args)')).toBeLessThan(scriptRun.indexOf('return runScript(parsed.name'));
    const build = fs.readFileSync(path.resolve(__dirname, '../electron/buildRun.ts'), 'utf8');
    expect(build.indexOf('await host.ensureEngine()')).toBeGreaterThan(0);
    expect(build.indexOf('await host.ensureEngine()')).toBeLessThan(build.indexOf('spawn(process.execPath'));
  });
});

describe('updating an engine this app installed', () => {
  const oldSource = () => ({ url: `${base}${OLD_URL_PATH}`, sha256: sha(goodZip) });
  const newSource = () => ({ url: `${base}${NEW_URL_PATH}`, sha256: sha(newZip) });
  const exe = (dir: string) => fs.readFileSync(path.join(dir, 'llama-server.exe'));

  /** A router that records what happened, in order, and an engine version that works unless told not to. */
  function fakeDeps(opts: { stopOk?: boolean; wasRunning?: boolean; badVersionCall?: number; startOk?: boolean } = {}) {
    const events: string[] = [];
    let versionCalls = 0;
    const deps: EngineUpdateDeps = {
      log: (line) => events.push(`log ${line}`),
      stopRouter: async () => { events.push('stop'); return { ok: opts.stopOk ?? true, wasRunning: opts.wasRunning ?? true }; },
      startRouter: async () => { events.push('start'); return opts.startOk ?? true; },
      version: async (dir) => {
        versionCalls += 1;
        events.push(`version ${path.basename(dir)}`);
        return versionCalls === opts.badVersionCall ? null : `version: 1.1.0-dev (${exe(dir).toString('utf8')})`;
      },
    };
    return { deps, events };
  }

  async function installedOld(name: string): Promise<string> {
    const dir = freshDir(name);
    expect((await ensureEngine(dir, oldSource(), () => undefined)).ok).toBe(true);
    return dir;
  }

  it('reads the release tag from an engine release address', () => {
    expect(engineTag('https://github.com/kingjones30/surface-ultra-local-ai/releases/download/engine-12974-4/super-ultra-engine-win-arm64.zip')).toBe('engine-12974-4');
    expect(engineTag('https://github.com/o/r/releases/download/engine-12613/x.zip')).toBe('engine-12613');
    expect(engineTag('https://github.com/o/r/releases/download/v1.0.7/x.zip')).toBeNull();
    expect(engineTag('')).toBeNull();
  });

  it('records which release it installed, and offers the newer one this app ships with', async () => {
    const dir = await installedOld('marker');
    const marker = JSON.parse(fs.readFileSync(path.join(dir, ENGINE_SOURCE_FILE), 'utf8'));
    expect(marker).toMatchObject({ sha256: sha(goodZip), tag: 'engine-100-1' });
    expect(await readInstalledEngine(dir)).toEqual({ sha256: sha(goodZip), tag: 'engine-100-1', how: 'marker' });
    expect((await engineUpdateState(dir, oldSource())).available).toBeNull();
    expect((await engineUpdateState(dir, newSource())).available).toEqual({ tag: 'engine-100-2', sha256: sha(newZip) });
    expect((await engineUpdateState(dir, null)).available).toBeNull();
  });

  it('identifies an install from before the marker by its engine.zip', async () => {
    const dir = await installedOld('zip-only');
    fs.rmSync(path.join(dir, ENGINE_SOURCE_FILE));
    expect(await readInstalledEngine(dir)).toEqual({ sha256: sha(goodZip), tag: null, how: 'zip' });
    expect((await engineUpdateState(dir, oldSource())).installed.tag).toBe('engine-100-1');
    expect((await engineUpdateState(dir, newSource())).available?.tag).toBe('engine-100-2');
  });

  it('never offers to replace an engine the user built or brought', async () => {
    const dir = freshDir('own-engine');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'llama-server.exe'), 'MZ my own build');
    expect((await engineUpdateState(dir, newSource())).available).toBeNull();
    const { deps, events } = fakeDeps();
    const r = await updateEngine(dir, newSource(), deps);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not installed by Super Ultra/);
    expect(events).toEqual([]);
    expect(exe(dir).toString()).toBe('MZ my own build');
  });

  it('downloads beside the running engine, stops it only for the swap, and starts it again', async () => {
    const dir = await installedOld('update');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not part of the engine');
    const phases: string[] = [];
    const { deps, events } = fakeDeps();
    const before = hits[NEW_URL_PATH] ?? 0;
    const r = await updateEngine(dir, newSource(), { ...deps, progress: (p) => phases.push(p.phase) });
    expect(r).toMatchObject({ ok: true, tag: 'engine-100-2', routerRestarted: true });
    expect(r.version).toContain('revision 2');
    expect(hits[NEW_URL_PATH]).toBe(before + 1);
    expect(exe(dir)).toEqual(newExeBytes);
    expect(fs.readFileSync(path.join(dir, 'mtmd.dll'), 'utf8')).toBe('new dll');
    expect(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8')).toBe('not part of the engine');
    expect(fs.existsSync(path.join(dir, ENGINE_STAGING_DIR))).toBe(false);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.old-update'))).toEqual([]);
    expect(await readInstalledEngine(dir)).toEqual({ sha256: sha(newZip), tag: 'engine-100-2', how: 'marker' });
    // The new engine is checked where it was unpacked before the router stops, and again after the swap.
    expect(events.filter((e) => !e.startsWith('log'))).toEqual([`version ${ENGINE_STAGING_DIR}`, 'stop', 'version engine', 'start']);
    expect(phases).toContain('download');
    expect(phases.indexOf('switch')).toBeGreaterThan(phases.indexOf('unpack'));
    expect(phases.at(-1)).toBe('done');
    expect(phases.filter((p) => p === 'done')).toHaveLength(1);
    const again = await updateEngine(dir, newSource(), fakeDeps().deps);
    expect(again).toMatchObject({ ok: true, current: true });
  });

  it('leaves a stopped engine stopped', async () => {
    const dir = await installedOld('stopped');
    const { deps, events } = fakeDeps({ wasRunning: false });
    const r = await updateEngine(dir, newSource(), deps);
    expect(r).toMatchObject({ ok: true, routerRestarted: false });
    expect(r.restartFailed).toBeUndefined();
    expect(events).not.toContain('start');
    expect(exe(dir)).toEqual(newExeBytes);
  });

  it('says so when the updated engine does not start again', async () => {
    const dir = await installedOld('no-restart');
    const { deps } = fakeDeps({ startOk: false });
    const r = await updateEngine(dir, newSource(), deps);
    expect(r).toMatchObject({ ok: true, routerRestarted: false, restartFailed: true });
    expect(exe(dir)).toEqual(newExeBytes);
  });

  it('changes nothing when the router cannot be stopped', async () => {
    const dir = await installedOld('not-ours');
    const { deps, events } = fakeDeps({ stopOk: false });
    const r = await updateEngine(dir, newSource(), deps);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/did not start it/);
    expect(exe(dir)).toEqual(exeBytes);
    expect(events).not.toContain('start');
    expect(fs.existsSync(path.join(dir, ENGINE_STAGING_DIR))).toBe(false);
    expect((await readInstalledEngine(dir)).sha256).toBe(sha(goodZip));
  });

  it('keeps the engine running when the new one does not start where it was unpacked', async () => {
    const dir = await installedOld('bad-staged');
    const { deps, events } = fakeDeps({ badVersionCall: 1 });
    const r = await updateEngine(dir, newSource(), deps);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/did not start on this PC/);
    expect(events).not.toContain('stop');
    expect(exe(dir)).toEqual(exeBytes);
    expect(fs.existsSync(path.join(dir, ENGINE_STAGING_DIR))).toBe(false);
  });

  it('puts the previous engine back and restarts it when the new one does not start after the swap', async () => {
    const dir = await installedOld('rollback');
    const { deps, events } = fakeDeps({ badVersionCall: 2 });
    const r = await updateEngine(dir, newSource(), deps);
    expect(r).toMatchObject({ ok: false, routerRestarted: true });
    expect(r.error).toMatch(/previous engine was put back/);
    expect(exe(dir)).toEqual(exeBytes);
    expect(fs.existsSync(path.join(dir, 'mtmd.dll'))).toBe(false);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.old-update'))).toEqual([]);
    expect((await readInstalledEngine(dir)).sha256).toBe(sha(goodZip));
    expect(events.filter((e) => !e.startsWith('log'))).toEqual([`version ${ENGINE_STAGING_DIR}`, 'stop', 'version engine', 'start']);
  });

  it('never stops the engine for a download that fails its SHA-256', async () => {
    const dir = await installedOld('bad-sha');
    const { deps, events } = fakeDeps();
    const r = await updateEngine(dir, { url: `${base}${NEW_URL_PATH}`, sha256: sha(Buffer.from('other')) }, deps);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/SHA-256/);
    expect(events.filter((e) => !e.startsWith('log'))).toEqual([]);
    expect(exe(dir)).toEqual(exeBytes);
  });

  it('runs one update at a time for a folder', async () => {
    const dir = await installedOld('twice');
    const { deps, events } = fakeDeps();
    const [a, b] = await Promise.all([updateEngine(dir, newSource(), deps), updateEngine(dir, newSource(), deps)]);
    expect(a).toEqual(b);
    expect(events.filter((e) => e === 'stop')).toHaveLength(1);
  });
});
