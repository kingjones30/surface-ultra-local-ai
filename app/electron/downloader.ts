import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import { createHash } from 'crypto';
import { pipeline } from 'stream/promises';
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

/** An HTTP answer other than 200/206. */
export class DownloadHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'DownloadHttpError'; }
}
/** A refusal that trying again cannot fix (an address that is not allowed, a redirect loop). */
class DownloadRefused extends Error {}
/** No bytes arrived for the stall window. */
class DownloadStalled extends Error {}

/** The publisher removed, renamed or locked the file: retrying will not help. */
export function fileGoneStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404 || status === 410;
}

/** Network failures worth resuming after: dropped, reset, stalled or throttled connections and server errors. */
export function retryableDownloadError(err: unknown): boolean {
  if (err instanceof DownloadRefused) return false;
  if (err instanceof DownloadStalled) return true;
  if (err instanceof DownloadHttpError) return err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
  const code = (err as NodeJS.ErrnoException | null)?.code;
  // Disk problems (full, read-only, no permission) are not the network's fault.
  if (code === 'ENOSPC' || code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EISDIR') return false;
  return true;
}

export interface DownloadTiming {
  /** Drop a connection that delivers nothing for this long, then resume on a new one. */
  stallMs: number;
  /** Give up after this many tries in a row that add no bytes. */
  maxStuckTries: number;
  /** Pause before the next try; stuck is the number of tries in a row without progress. */
  backoffMs: (stuck: number) => number;
}
export const DEFAULT_TIMING: DownloadTiming = {
  stallMs: 60_000,
  maxStuckTries: 10,
  backoffMs: (stuck) => (stuck === 0 ? 2_000 : Math.min(60_000, 5_000 * 2 ** (stuck - 1))),
};

function describe(err: unknown): string {
  if (err instanceof DownloadHttpError) return `HTTP ${err.status}`;
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code) return code;
  return err instanceof Error ? err.message : String(err);
}

// One job per file name: two recipes that share a file (a -fast and a -thinking edition) wait for the same download
// instead of streaming into the same .part. Progress goes to every recipe waiting on it.
interface Job { req?: http.ClientRequest; res?: http.IncomingMessage; out?: fs.WriteStream; paused: boolean; cancelled: boolean; recipes: Set<string>; done: Promise<DownloadEnd> }
/** How a file download ended without an error: complete, or stopped by Pause or Cancel. */
export type DownloadEnd = 'done' | 'paused' | 'cancelled';

/** Resumable downloader matching scripts/Get-Model.ps1: .part file, HTTP Range resume, SHA-256 check, resume after drops. */
export class Downloader {
  private jobs = new Map<string, Job>();
  constructor(private listener: (p: Progress) => void, private timing: DownloadTiming = DEFAULT_TIMING) {}

  /** Downloads one file (resuming a .part) and checks its SHA-256. Resolves how it ended: a paused or cancelled file
   * resolves 'paused' / 'cancelled', so a caller downloading several files stops instead of moving to the next. */
  async downloadFile(recipeId: string, f: CatalogFile, modelsDir: string, urlOverride?: string): Promise<DownloadEnd> {
    const running = this.jobs.get(f.saveAs);
    if (running) {
      running.recipes.add(recipeId);
      try { return await running.done; } finally { running.recipes.delete(recipeId); }
    }
    let settle!: (end: DownloadEnd) => void; let fail!: (err: unknown) => void;
    const done = new Promise<DownloadEnd>((res, rej) => { settle = res; fail = rej; });
    done.catch(() => undefined); // waiters see the error through their own await
    const job: Job = { paused: false, cancelled: false, recipes: new Set([recipeId]), done };
    this.jobs.set(f.saveAs, job);
    try { const end = await this.run(job, f, modelsDir, urlOverride); settle(end); return end; }
    catch (err) { fail(err); throw err; }
    finally { this.jobs.delete(f.saveAs); }
  }

  private emit(job: Job, p: Omit<Progress, 'recipeId'>) { for (const recipeId of job.recipes) this.listener({ recipeId, ...p }); }

  private async run(job: Job, f: CatalogFile, modelsDir: string, urlOverride?: string): Promise<DownloadEnd> {
    if (!safeSaveAs(f.saveAs)) throw new Error('That file name is not allowed.');
    if (!/^[0-9a-f]{64}$/i.test(f.sha256 || '')) throw new Error(`${f.saveAs}: the catalog has no SHA-256, so the file was not used.`);
    if (!(f.size > 0)) throw new Error(`${f.saveAs}: the catalog has no size, so the file was not used.`);
    fs.mkdirSync(modelsDir, { recursive: true });
    const dst = path.join(modelsDir, f.saveAs); const part = dst + '.part';
    if (fs.existsSync(dst) && fs.statSync(dst).size === f.size) {
      // The name and size match, but the bytes may still be wrong (a copy the user placed, or a file the
      // publisher replaced under the same name). The hash decides, as scripts/Get-Model.ps1 does.
      let digest: string | null;
      try { digest = await sha256File(dst); } catch { digest = null; }
      if (digest !== null && digest.toLowerCase() === f.sha256.toLowerCase()) {
        this.emit(job, { saveAs: f.saveAs, received: f.size, total: f.size, pct: 100, bytesPerSec: 0, etaSec: 0, state: 'done' }); return 'done';
      }
      try { fs.unlinkSync(dst); } catch { /* already gone */ }
    }
    if (fs.existsSync(part) && fs.statSync(part).size > f.size) fs.unlinkSync(part);
    const url = urlOverride ?? hfUrl(f);
    try {
      let stuck = 0;
      for (;;) {
        if (job.cancelled || job.paused) {
          const state = job.cancelled ? 'cancelled' : 'paused';
          this.emit(job, { saveAs: f.saveAs, received: this.size(part), total: f.size, pct: this.pct(part, f.size), bytesPerSec: 0, etaSec: null, state }); return state;
        }
        if (this.size(part) >= f.size && f.size > 0) break;
        const before = this.size(part);
        let failure: unknown = null;
        try {
          const ended = await this.streamOnce(f, part, job, url);
          if (ended === 'paused' || ended === 'cancelled') continue;
        } catch (err) {
          if (job.cancelled || job.paused) continue;
          if (err instanceof DownloadHttpError && err.status === 416) {
            // The server will not resume from this partial (the file behind the link changed): start it again.
            try { fs.unlinkSync(part); } catch { /* already gone */ }
          } else if (err instanceof DownloadHttpError && fileGoneStatus(err.status)) {
            throw new Error(`${f.saveAs}: Hugging Face answered HTTP ${err.status} for ${f.repo}/${f.path}. The publisher moved or removed this file, so the recipe needs new files. Super Ultra downloads corrected recipes when it starts; try again after an update.`, { cause: err });
          } else if (!retryableDownloadError(err)) {
            throw err;
          }
          failure = err;
        }
        if (this.size(part) > f.size) { try { fs.unlinkSync(part); } catch { /* already gone */ } }
        if (this.size(part) >= f.size) break;
        stuck = this.size(part) > before ? 0 : stuck + 1;
        if (stuck >= this.timing.maxStuckTries) {
          throw new Error(`${f.saveAs}: no data arrived in ${stuck} tries in a row (last error: ${describe(failure)}). Check the internet connection, then download again to resume.`);
        }
        this.emit(job, { saveAs: f.saveAs, received: this.size(part), total: f.size, pct: this.pct(part, f.size), bytesPerSec: 0, etaSec: null, state: 'downloading' });
        await new Promise((r) => setTimeout(r, this.timing.backoffMs(stuck)));
      }
      if (fs.statSync(part).size !== f.size) throw new Error(`${f.saveAs}: download incomplete (size does not match the catalog). Download again to resume.`);
      this.emit(job, { saveAs: f.saveAs, received: f.size, total: f.size, pct: 100, bytesPerSec: 0, etaSec: null, state: 'verifying' });
      const got = await sha256File(part);
      if (got.toLowerCase() !== f.sha256.toLowerCase()) {
        // A full-size file that fails the check can never pass later, so it is removed rather than re-checked forever.
        try { fs.unlinkSync(part); } catch { /* already gone */ }
        throw new Error(`${f.saveAs}: SHA-256 mismatch. The downloaded file is not the one this recipe was tested with, so it was deleted. If this happens again, the publisher replaced the file; Super Ultra downloads corrected recipes when it starts.`);
      }
      fs.renameSync(part, dst);
      this.emit(job, { saveAs: f.saveAs, received: f.size, total: f.size, pct: 100, bytesPerSec: 0, etaSec: 0, state: 'done' });
      return 'done';
    } finally { job.req = undefined; job.res = undefined; }
  }

  private size(p: string) { try { return fs.statSync(p).size; } catch { return 0; } }
  private pct(part: string, total: number) { return total ? Math.min(100, this.size(part) / total * 100) : 0; }

  private streamOnce(f: CatalogFile, part: string, job: Job, url: string, redirects = 0): Promise<'ended' | 'paused' | 'cancelled'> {
    return new Promise((resolve, reject) => {
      if (!downloadUrlAllowed(url)) { reject(new DownloadRefused('That download address is not allowed.')); return; }
      const have = this.size(part);
      const lib = url.startsWith('https') ? https : http;
      const stopped = () => (job.cancelled ? 'cancelled' : 'paused') as 'cancelled' | 'paused';
      let writing = false;
      const req = lib.get(url, { headers: have ? { Range: `bytes=${have}-` } : {} }, (res) => {
        job.res = res;
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume(); req.setTimeout(0);
          if (redirects > 5) { reject(new DownloadRefused('Too many redirects')); return; }
          const next = allowedRedirect(url, String(res.headers.location));
          if (!next) { reject(new DownloadRefused('That download address is not allowed.')); return; }
          resolve(this.streamOnce(f, part, job, next, redirects + 1)); return;
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); reject(new DownloadHttpError(res.statusCode ?? 0, `Download failed (HTTP ${res.statusCode}) for ${f.saveAs}`)); return; }
        const append = have > 0 && res.statusCode === 206;
        const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' }); job.out = out;
        writing = true;
        let received = append ? have : 0; let lastT = Date.now(); let lastBytes = received;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          const now = Date.now(); const dt = (now - lastT) / 1000;
          if (dt >= 0.3) { const bps = (received - lastBytes) / dt; lastT = now; lastBytes = received;
            this.emit(job, { saveAs: f.saveAs, received, total: f.size, pct: f.size ? received / f.size * 100 : 0, bytesPerSec: Math.round(bps), etaSec: etaSec(received, f.size, bps), state: 'downloading' }); }
        });
        // pipeline closes the file on success and on failure, so the next try never shares it with this one.
        pipeline(res, out).then(
          () => resolve(job.cancelled || job.paused ? stopped() : 'ended'),
          (err) => { if (job.paused || job.cancelled) resolve(stopped()); else reject(err); },
        );
      });
      job.req = req;
      req.setTimeout(this.timing.stallMs, () => req.destroy(new DownloadStalled(`No data for ${Math.round(this.timing.stallMs / 1000)} s`)));
      req.on('error', (e) => {
        if (writing) return; // the pipeline above reports it once the file is closed
        if (job.paused || job.cancelled) resolve(stopped()); else reject(e);
      });
    });
  }

  // A shared file is paused or cancelled for every recipe waiting on it; each of them then stops.
  pause(recipeId: string, saveAs: string) { const j = this.jobs.get(saveAs); if (j?.recipes.has(recipeId)) { j.paused = true; j.res?.destroy(); j.req?.destroy(); } }
  cancel(recipeId: string, saveAs: string) { const j = this.jobs.get(saveAs); if (j?.recipes.has(recipeId)) { j.cancelled = true; j.res?.destroy(); j.req?.destroy(); } }
}
