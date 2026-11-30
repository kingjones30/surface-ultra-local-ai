import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import { createHash } from 'crypto';
import { allowedRedirect, downloadUrlAllowed } from './netAllow';
import { safeSaveAs } from './pathGuard';

export interface CatalogFile { role: string; repo: string; path: string; saveAs: string; size: number; sha256: string }
export interface Progress { recipeId: string; saveAs: string; received: number; total: number; pct: number; bytesPerSec: number; etaSec: number | null; state: string }

export function hfUrl(f: CatalogFile): string {
  const segs = f.path.split('/').map(encodeURIComponent).join('/');
  return `https://huggingface.co/${f.repo}/resolve/main/${segs}`;
}
export function etaSec(received: number, total: number, bps: number): number | null {
  if (!bps || total <= received) return null;
  return Math.ceil((total - received) / bps);
}
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256'); const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c as Buffer)); s.on('end', () => resolve(h.digest('hex'))); s.on('error', reject);
  });
}

interface Job { req?: http.ClientRequest; res?: http.IncomingMessage; out?: fs.WriteStream; paused: boolean; cancelled: boolean }

/** Resumable downloader matching scripts/Get-Model.ps1: .part file, HTTP Range resume, SHA-256 check. */
export class Downloader {
  private jobs = new Map<string, Job>();
  constructor(private listener: (p: Progress) => void) {}

  async downloadFile(recipeId: string, f: CatalogFile, modelsDir: string, urlOverride?: string): Promise<void> {
    if (!safeSaveAs(f.saveAs)) throw new Error('That file name is not allowed.');
    if (!/^[0-9a-f]{64}$/i.test(f.sha256 || '')) throw new Error(`${f.saveAs}: the catalog has no SHA-256, so the file was not used.`);
    fs.mkdirSync(modelsDir, { recursive: true });
    const dst = path.join(modelsDir, f.saveAs); const part = dst + '.part';
    const key = `${recipeId}:${f.saveAs}`;
    if (fs.existsSync(dst) && fs.statSync(dst).size === f.size) {
      this.listener({ recipeId, saveAs: f.saveAs, received: f.size, total: f.size, pct: 100, bytesPerSec: 0, etaSec: 0, state: 'done' }); return;
    }
    if (fs.existsSync(part) && fs.statSync(part).size > f.size) fs.unlinkSync(part);
    const job: Job = { paused: false, cancelled: false };
    this.jobs.set(key, job);
    try {
      for (;;) {
        if (job.cancelled) { this.listener({ recipeId, saveAs: f.saveAs, received: this.size(part), total: f.size, pct: this.pct(part, f.size), bytesPerSec: 0, etaSec: null, state: 'cancelled' }); return; }
        if (job.paused) { this.listener({ recipeId, saveAs: f.saveAs, received: this.size(part), total: f.size, pct: this.pct(part, f.size), bytesPerSec: 0, etaSec: null, state: 'paused' }); return; }
        if (this.size(part) >= f.size && f.size > 0) break;
        const done = await this.streamOnce(recipeId, f, part, job, urlOverride ?? hfUrl(f));
        if (done === 'paused' || done === 'cancelled') {
          this.listener({ recipeId, saveAs: f.saveAs, received: this.size(part), total: f.size, pct: this.pct(part, f.size), bytesPerSec: 0, etaSec: null, state: done }); return;
        }
        if (this.size(part) >= f.size) break;
      }
      if (fs.statSync(part).size !== f.size) throw new Error(`${f.saveAs}: download incomplete (size does not match the catalog). Download again to resume.`);
      this.listener({ recipeId, saveAs: f.saveAs, received: f.size, total: f.size, pct: 100, bytesPerSec: 0, etaSec: null, state: 'verifying' });
      const got = await sha256File(part);
      if (got.toLowerCase() !== f.sha256.toLowerCase()) throw new Error(`${f.saveAs}: SHA-256 mismatch. The partial file is kept at ${part}`);
      fs.renameSync(part, dst);
      this.listener({ recipeId, saveAs: f.saveAs, received: f.size, total: f.size, pct: 100, bytesPerSec: 0, etaSec: 0, state: 'done' });
    } finally { this.jobs.delete(key); }
  }

  private size(p: string) { try { return fs.statSync(p).size; } catch { return 0; } }
  private pct(part: string, total: number) { return total ? Math.min(100, this.size(part) / total * 100) : 0; }

  private streamOnce(recipeId: string, f: CatalogFile, part: string, job: Job, url: string, redirects = 0): Promise<'ended' | 'paused' | 'cancelled'> {
    return new Promise((resolve, reject) => {
      if (!downloadUrlAllowed(url)) { reject(new Error('That download address is not allowed.')); return; }
      const have = this.size(part);
      const lib = url.startsWith('https') ? https : http;
      const req = lib.get(url, { headers: have ? { Range: `bytes=${have}-` } : {} }, (res) => {
        job.res = res;
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects > 5) { reject(new Error('Too many redirects')); return; }
          const next = allowedRedirect(url, String(res.headers.location));
          if (!next) { reject(new Error('That download address is not allowed.')); return; }
          resolve(this.streamOnce(recipeId, f, part, job, next, redirects + 1)); return;
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return reject(new Error(`Download failed (HTTP ${res.statusCode}) for ${f.saveAs}`)); }
        const append = have > 0 && res.statusCode === 206;
        const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' }); job.out = out;
        let received = append ? have : 0; let lastT = Date.now(); let lastBytes = received;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          const now = Date.now(); const dt = (now - lastT) / 1000;
          if (dt >= 0.3) { const bps = (received - lastBytes) / dt; lastT = now; lastBytes = received;
            this.listener({ recipeId, saveAs: f.saveAs, received, total: f.size, pct: f.size ? received / f.size * 100 : 0, bytesPerSec: Math.round(bps), etaSec: etaSec(received, f.size, bps), state: 'downloading' }); }
        });
        res.pipe(out);
        out.on('finish', () => resolve(job.cancelled ? 'cancelled' : job.paused ? 'paused' : 'ended'));
        res.on('error', (e) => { if (job.paused || job.cancelled) resolve(job.cancelled ? 'cancelled' : 'paused'); else reject(e); });
      });
      job.req = req;
      req.on('error', (e) => { if (job.paused || job.cancelled) resolve(job.cancelled ? 'cancelled' : 'paused'); else reject(e); });
    });
  }

  pause(recipeId: string, saveAs: string) { const j = this.jobs.get(`${recipeId}:${saveAs}`); if (j) { j.paused = true; j.res?.destroy(); j.req?.destroy(); } }
  cancel(recipeId: string, saveAs: string) { const j = this.jobs.get(`${recipeId}:${saveAs}`); if (j) { j.cancelled = true; j.res?.destroy(); j.req?.destroy(); } }
}
