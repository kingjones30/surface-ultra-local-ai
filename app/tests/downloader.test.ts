import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { Downloader, DownloadHttpError, fileGoneStatus, hfUrl, etaSec, retryableDownloadError, sha256File } from '../electron/downloader';

const DATA = Buffer.from('super-ultra-downloader-test-'.repeat(4000));
const SHA = createHash('sha256').update(DATA).digest('hex');
let server: http.Server; let base = '';
// Per-path faults: drop = send 1000 bytes then cut the connection; busy = HTTP 503; stall = send nothing.
const faults: Record<string, { kind: 'drop' | 'busy' | 'stall' | 'gone'; left: number }> = {};
const FAST = { stallMs: 300, maxStuckTries: 3, backoffMs: () => 10 };
const hits: Record<string, number> = {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits[req.url ?? ''] = (hits[req.url ?? ''] ?? 0) + 1;
    const fault = faults[req.url ?? ''];
    if (fault?.kind === 'gone') { res.writeHead(404); res.end('missing'); return; }
    const faulty = !!fault && fault.left > 0;
    if (faulty) fault.left -= 1;
    if (faulty && fault.kind === 'busy') { res.writeHead(503); res.end(); return; }
    if (faulty && fault.kind === 'stall') return; // never answers; the stall timer must drop it
    const range = req.headers.range;
    const start = range ? Number(range.replace('bytes=', '').split('-')[0]) : 0;
    if (range) res.writeHead(206, { 'Content-Range': `bytes ${start}-${DATA.length - 1}/${DATA.length}`, 'Content-Length': DATA.length - start });
    else res.writeHead(200, { 'Content-Length': DATA.length });
    if (faulty && fault.kind === 'drop') { res.write(DATA.subarray(start, start + 1000)); setTimeout(() => res.socket?.destroy(), 20); return; }
    res.end(DATA.subarray(start));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}/file`;
});
afterAll(() => server.close());

describe('downloader helpers', () => {
  it('builds Hugging Face URLs with escaped segments', () => {
    expect(hfUrl({ role: 'model', repo: 'a/b', path: 'Sub Dir/file name.gguf', saveAs: 'f.gguf', size: 1, sha256: '' })).toBe('https://huggingface.co/a/b/resolve/main/Sub%20Dir/file%20name.gguf');
  });
  it('computes ETA only when speed is known', () => { expect(etaSec(0, 100, 0)).toBeNull(); expect(etaSec(50, 100, 10)).toBe(5); });
});

describe('resumable download', () => {
  it('resumes from a .part file, verifies SHA-256 and renames', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: DATA.length, sha256: SHA };
    fs.writeFileSync(path.join(dir, 'f.bin.part'), DATA.subarray(0, 5000));
    const states: string[] = [];
    const dl = new Downloader((p) => states.push(p.state));
    await dl.downloadFile('test', file, dir, base);
    expect(fs.readFileSync(path.join(dir, 'f.bin')).equals(DATA)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'f.bin.part'))).toBe(false);
    expect(states).toContain('done');
    expect(await sha256File(path.join(dir, 'f.bin'))).toBe(SHA);
  });
  it('rejects on SHA-256 mismatch and deletes the full-size .part so the next try downloads again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: DATA.length, sha256: '0'.repeat(64) };
    const dl = new Downloader(() => undefined);
    await expect(dl.downloadFile('test', file, dir, base)).rejects.toThrow(/SHA-256 mismatch/);
    expect(fs.existsSync(path.join(dir, 'f.bin.part'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'f.bin'))).toBe(false);
  });
  it('re-checks a complete file on disk, and downloads it again when the bytes differ', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: DATA.length, sha256: SHA };
    fs.writeFileSync(path.join(dir, 'f.bin'), Buffer.alloc(DATA.length, 0x58));
    const states: string[] = [];
    const dl = new Downloader((p) => states.push(p.state));
    await dl.downloadFile('test', file, dir, base);
    expect(fs.readFileSync(path.join(dir, 'f.bin')).equals(DATA)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'f.bin.part'))).toBe(false);
    expect(states).toContain('done');
  });
  it('refuses a catalog entry with no size instead of treating nothing as done', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: 0, sha256: SHA };
    const dl = new Downloader(() => undefined);
    await expect(dl.downloadFile('test', file, dir, base)).rejects.toThrow(/no size/);
    expect(fs.existsSync(path.join(dir, 'f.bin'))).toBe(false);
  });
});

describe('download faults', () => {
  const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: DATA.length, sha256: SHA };
  const run = async (name: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    await new Downloader(() => undefined, FAST).downloadFile('test', file, dir, `${base.replace(/\/file$/, '')}/${name}`);
    return fs.readFileSync(path.join(dir, 'f.bin'));
  };
  it('resumes after the connection drops mid-file', async () => {
    faults['/drop'] = { kind: 'drop', left: 2 };
    expect((await run('drop')).equals(DATA)).toBe(true);
    expect(faults['/drop'].left).toBe(0);
  });
  it('waits out a busy server (HTTP 503)', async () => {
    faults['/busy'] = { kind: 'busy', left: 2 };
    expect((await run('busy')).equals(DATA)).toBe(true);
  });
  it('drops a stalled connection and resumes on a new one', async () => {
    faults['/stall'] = { kind: 'stall', left: 1 };
    expect((await run('stall')).equals(DATA)).toBe(true);
  });
  it('stops at once, with a clear message, when the publisher removed the file', async () => {
    faults['/gone'] = { kind: 'gone', left: 0 };
    await expect(run('gone')).rejects.toThrow(/HTTP 404 .*moved or removed this file/);
  });
  it('gives up after the set number of tries with no progress', async () => {
    faults['/dead'] = { kind: 'busy', left: 100 };
    await expect(run('dead')).rejects.toThrow(/no data arrived in 3 tries in a row \(last error: HTTP 503\)/);
  });
  it('sorts errors into retry and stop', () => {
    expect(fileGoneStatus(404)).toBe(true);
    expect(fileGoneStatus(503)).toBe(false);
    expect(retryableDownloadError(new DownloadHttpError(429, 'x'))).toBe(true);
    expect(retryableDownloadError(new DownloadHttpError(404, 'x'))).toBe(false);
    expect(retryableDownloadError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe(true);
    expect(retryableDownloadError(Object.assign(new Error('full'), { code: 'ENOSPC' }))).toBe(false);
  });
});

describe('pause, cancel and shared files', () => {
  const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: DATA.length, sha256: SHA };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };

  it('resolves paused, not done, so a recipe with more files stops', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    faults['/hold-pause'] = { kind: 'stall', left: 1 };
    const states: string[] = [];
    const dl = new Downloader((p) => states.push(p.state), { ...FAST, stallMs: 10_000 });
    const end = dl.downloadFile('a', file, dir, `${base.replace(/\/file$/, '')}/hold-pause`);
    await until(() => (hits['/hold-pause'] ?? 0) > 0);
    dl.pause('a', 'f.bin');
    expect(await end).toBe('paused');
    expect(states.at(-1)).toBe('paused');
    expect(fs.existsSync(path.join(dir, 'f.bin'))).toBe(false);
  });

  it('resolves cancelled when cancelled', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    faults['/hold-cancel'] = { kind: 'stall', left: 1 };
    const dl = new Downloader(() => undefined, { ...FAST, stallMs: 10_000 });
    const end = dl.downloadFile('a', file, dir, `${base.replace(/\/file$/, '')}/hold-cancel`);
    await until(() => (hits['/hold-cancel'] ?? 0) > 0);
    dl.cancel('a', 'f.bin');
    expect(await end).toBe('cancelled');
  });

  it('two recipes sharing a file download it once, and both see it finish', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const seen: string[] = [];
    const dl = new Downloader((p) => { if (p.state === 'done') seen.push(p.recipeId); });
    const url = `${base.replace(/\/file$/, '')}/shared`;
    const [a, b] = await Promise.all([dl.downloadFile('fast', file, dir, url), dl.downloadFile('thinking', file, dir, url)]);
    expect([a, b]).toEqual(['done', 'done']);
    expect(hits['/shared']).toBe(1);
    expect(fs.readFileSync(path.join(dir, 'f.bin')).equals(DATA)).toBe(true);
    expect(seen.sort()).toEqual(['fast', 'thinking']);
  });

  it('pausing from a recipe that does not use the file changes nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const dl = new Downloader(() => undefined);
    const end = dl.downloadFile('a', file, dir, base);
    dl.pause('other', 'f.bin');
    expect(await end).toBe('done');
  });
});
