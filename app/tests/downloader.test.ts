import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { Downloader, hfUrl, etaSec, sha256File } from '../electron/downloader';

const DATA = Buffer.from('super-ultra-downloader-test-'.repeat(4000));
const SHA = createHash('sha256').update(DATA).digest('hex');
let server: http.Server; let base = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const range = req.headers.range;
    if (range) { const start = Number(range.replace('bytes=', '').split('-')[0]); res.writeHead(206, { 'Content-Range': `bytes ${start}-${DATA.length - 1}/${DATA.length}`, 'Content-Length': DATA.length - start }); res.end(DATA.subarray(start)); }
    else { res.writeHead(200, { 'Content-Length': DATA.length }); res.end(DATA); }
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
  it('rejects on SHA-256 mismatch and keeps the .part file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-dl-'));
    const file = { role: 'model', repo: 'x/y', path: 'f.bin', saveAs: 'f.bin', size: DATA.length, sha256: '0'.repeat(64) };
    const dl = new Downloader(() => undefined);
    await expect(dl.downloadFile('test', file, dir, base)).rejects.toThrow(/SHA-256 mismatch/);
    expect(fs.existsSync(path.join(dir, 'f.bin.part'))).toBe(true);
  });
});
