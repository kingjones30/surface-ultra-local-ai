// Installs the AI engine (llama-server.exe and its DLLs) from the engine release this copy of the app was built with.
// Everything that starts llama-server goes through ensureEngine first: on a PC where the Engine step was skipped, the
// engine is installed instead of the router failing with "missing file ... llama-server.exe".
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { createHash } from 'crypto';
import { allowedRedirect, downloadUrlAllowed } from './netAllow';
import { extractZipFile } from './zipSafe';

export const ENGINE_EXE = 'llama-server.exe';

export interface EngineSource { url: string; sha256: string }
export interface EngineResult { ok: boolean; error?: string; installed?: boolean }
/** What the engine install is doing, for a progress bar. percent is of the download; null when the size is unknown. */
export interface EngineProgress { phase: 'download' | 'check' | 'unpack' | 'done' | 'failed'; percent: number | null; totalMB: number | null }
type Progress = (p: EngineProgress) => void;
const noProgress: Progress = () => undefined;

export function engineExe(dir: string): string {
  return path.join(dir, ENGINE_EXE);
}

export function enginePresent(dir: string): boolean {
  try { return fs.statSync(engineExe(dir)).isFile(); } catch { return false; }
}

/** App scripts that start llama-server (now, or at sign-in), so they need the engine first. */
export function scriptNeedsEngine(name: string, args: readonly string[]): boolean {
  if (name === 'Start-Local-Models.ps1') return true;
  if (name === 'Install-Startup.ps1') return !args.includes('-Remove');
  return false;
}

export function engineNotPublishedMessage(dir: string): string {
  return `The AI engine (${ENGINE_EXE}) is not in ${dir}, and this copy of the app has no engine download. Open Engine and choose a folder that has ${ENGINE_EXE}, or build it there.`;
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk as Buffer));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function fetchTo(url: string, part: string, log: (line: string) => void, redirects = 0, progress: Progress = noProgress, stallMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!downloadUrlAllowed(url)) { reject(new Error('That engine address is not allowed.')); return; }
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: have ? { Range: `bytes=${have}-` } : {} }, (res) => {
      if (res.statusCode === 416 && have > 0) {
        // The server will not resume this partial (the file behind the link changed): start it again.
        res.resume();
        try { fs.rmSync(part, { force: true }); } catch { /* already gone */ }
        resolve(fetchTo(url, part, log, redirects, progress, stallMs));
        return;
      }
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 5) { reject(new Error('Too many redirects')); return; }
        const next = allowedRedirect(url, String(res.headers.location));
        if (!next) { reject(new Error('That engine address is not allowed.')); return; }
        resolve(fetchTo(next, part, log, redirects + 1, progress));
        return;
      }
      if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); reject(new Error(`Engine download failed (HTTP ${res.statusCode}).`)); return; }
      const append = have > 0 && res.statusCode === 206;
      const length = Number(res.headers['content-length']);
      const total = Number.isFinite(length) && length > 0 ? length + (append ? have : 0) : 0;
      let received = append ? have : 0;
      let nextTenth = total ? Math.floor((received / total) * 10) + 1 : 11;
      const totalMB = total ? Math.round(total / 1e6) : null;
      let shown = -1;
      const tell = () => {
        const percent = total ? Math.min(100, Math.floor((received / total) * 100)) : null;
        if (percent === shown && percent !== null) return;
        shown = percent ?? shown;
        progress({ phase: 'download', percent, totalMB });
      };
      tell();
      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        tell();
        while (total && nextTenth <= 10 && received >= (total * nextTenth) / 10) {
          log(`Downloading the AI engine: ${nextTenth * 10}% of ${totalMB} MB`);
          nextTenth += 1;
        }
      });
      const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
      res.on('error', reject);
    });
    // A dropped connection delivers nothing: stop it so the install fails with a resume message instead of hanging.
    // The .part file stays, so trying again resumes from where it stopped.
    req.setTimeout(stallMs, () => req.destroy(new Error(`The engine download stalled for ${Math.round(stallMs / 1000)} s with no data. Check the internet connection, then try again; it resumes.`)));
    req.on('error', reject);
  });
}

async function install(dir: string, source: EngineSource, log: (line: string) => void, progress: Progress, stallMs: number): Promise<EngineResult> {
  const failed = (error: string): EngineResult => { progress({ phase: 'failed', percent: null, totalMB: null }); return { ok: false, error }; };
  if (!downloadUrlAllowed(source.url)) return failed('That engine address is not allowed.');
  if (!/^[0-9a-f]{64}$/i.test(source.sha256 || '')) return failed('The engine download has no SHA-256, so it was not used.');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, 'engine.zip');
    const part = `${zip}.part`;
    log(`Installing the AI engine in ${dir}.`);
    await fetchTo(source.url, part, log, 0, progress, stallMs);
    log('Checking the engine download (SHA-256).');
    progress({ phase: 'check', percent: 100, totalMB: null });
    const got = await sha256File(part);
    if (got.toLowerCase() !== source.sha256.toLowerCase()) {
      fs.rmSync(part, { force: true });
      return failed('The engine download did not match its SHA-256, so it was not used. Try again.');
    }
    fs.renameSync(part, zip);
    progress({ phase: 'unpack', percent: 100, totalMB: null });
    extractZipFile(zip, dir);
  } catch (e) {
    return failed(`The AI engine could not be installed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!enginePresent(dir)) return failed(`The engine download did not contain ${ENGINE_EXE}.`);
  log('The AI engine is installed.');
  progress({ phase: 'done', percent: 100, totalMB: null });
  return { ok: true, installed: true };
}

const inFlight = new Map<string, Promise<EngineResult>>();
const listeners = new Map<string, Set<Progress>>();

/** Downloads, checks and unpacks the engine. Calls for the same folder while one runs share it (and its progress). */
export function installEngine(dir: string, source: EngineSource, log: (line: string) => void, progress: Progress = noProgress, opts: { stallMs?: number } = {}): Promise<EngineResult> {
  const key = path.resolve(dir).toLowerCase();
  const watchers = listeners.get(key) ?? new Set<Progress>();
  watchers.add(progress);
  listeners.set(key, watchers);
  const running = inFlight.get(key);
  if (running) return running;
  const fanOut: Progress = (p) => { for (const watcher of listeners.get(key) ?? []) watcher(p); };
  const job = install(dir, source, log, fanOut, opts.stallMs ?? 60_000).finally(() => { inFlight.delete(key); listeners.delete(key); });
  inFlight.set(key, job);
  return job;
}

/** The engine is there, or it is installed now from `source`. Without a source the error says what to do. */
export async function ensureEngine(dir: string, source: EngineSource | null, log: (line: string) => void, progress: Progress = noProgress, opts: { stallMs?: number } = {}): Promise<EngineResult> {
  if (enginePresent(dir)) return { ok: true, installed: false };
  if (!source || !source.url) return { ok: false, error: engineNotPublishedMessage(dir) };
  log(`The AI engine is not installed yet, so it is being installed first. This happens once.`);
  return installEngine(dir, source, log, progress, opts);
}
