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
/** Written next to the engine when this app installs it: which release it is, so a newer one can be offered. */
export const ENGINE_SOURCE_FILE = 'engine-source.json';
/** The update downloads and unpacks here, inside the engine folder, while the running engine keeps serving. */
export const ENGINE_STAGING_DIR = '.engine-update';
/** An engine file the update replaced. Removed after the update, or on the next one when it was still in use. */
const OLD_SUFFIX = '.old-update';
const SHA256_RE = /^[0-9a-f]{64}$/i;

export interface EngineSource { url: string; sha256: string }
export interface EngineResult { ok: boolean; error?: string; installed?: boolean }
/**
 * What the engine install is doing, for a progress bar. percent is of the download; null when the size is unknown.
 * switch: an update stops the engine, swaps in the new files and starts it again.
 */
export interface EngineProgress { phase: 'download' | 'check' | 'unpack' | 'switch' | 'done' | 'failed'; percent: number | null; totalMB: number | null }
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
  writeEngineSource(dir, source);
  log('The AI engine is installed.');
  progress({ phase: 'done', percent: 100, totalMB: null });
  return { ok: true, installed: true };
}

/** "engine-12974-4" from a GitHub release download address. Null for any other address. */
export function engineTag(url: string | null | undefined): string | null {
  const m = /\/releases\/download\/(engine-\d+(?:-\d+)?)\//.exec(url ?? '');
  return m ? m[1] : null;
}

function writeEngineSource(dir: string, source: EngineSource): void {
  const record = { url: source.url, sha256: source.sha256.toLowerCase(), tag: engineTag(source.url), installedAt: new Date().toISOString() };
  try { fs.writeFileSync(path.join(dir, ENGINE_SOURCE_FILE), `${JSON.stringify(record, null, 2)}\n`); } catch { /* the zip check below still identifies it */ }
}

/**
 * Which engine release is in the folder. `marker`: this app wrote engine-source.json when it installed it. `zip`: an
 * install from before that file existed, identified by the engine.zip it left. `unknown`: an engine the user built or
 * brought, which an update never replaces.
 */
export interface InstalledEngine { sha256: string | null; tag: string | null; how: 'marker' | 'zip' | 'unknown' }
export interface EngineUpdateState { installed: InstalledEngine; available: { tag: string | null; sha256: string } | null }

const zipHashes = new Map<string, string>();

async function zipSha(zip: string): Promise<string | null> {
  let key: string;
  try {
    const st = fs.statSync(zip);
    if (!st.isFile()) return null;
    key = `${path.resolve(zip).toLowerCase()}|${st.size}|${st.mtimeMs}`;
  } catch { return null; }
  const known = zipHashes.get(key);
  if (known) return known;
  try {
    const sha = (await sha256File(zip)).toLowerCase();
    zipHashes.set(key, sha);
    return sha;
  } catch { return null; }
}

export async function readInstalledEngine(dir: string): Promise<InstalledEngine> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, ENGINE_SOURCE_FILE), 'utf8')) as { sha256?: unknown; tag?: unknown; url?: unknown };
    if (typeof raw.sha256 === 'string' && SHA256_RE.test(raw.sha256)) {
      const tag = typeof raw.tag === 'string' && raw.tag ? raw.tag : engineTag(typeof raw.url === 'string' ? raw.url : null);
      return { sha256: raw.sha256.toLowerCase(), tag, how: 'marker' };
    }
  } catch { /* no marker: try the zip */ }
  const sha = await zipSha(path.join(dir, 'engine.zip'));
  return sha ? { sha256: sha, tag: null, how: 'zip' } : { sha256: null, tag: null, how: 'unknown' };
}

/** The installed engine, and the release this app ships with when it differs from an engine this app installed. */
export async function engineUpdateState(dir: string, source: EngineSource | null): Promise<EngineUpdateState> {
  const installed = await readInstalledEngine(dir);
  const offered = source?.url && SHA256_RE.test(source.sha256 || '') ? source : null;
  const tag = offered ? engineTag(offered.url) : null;
  if (offered && installed.how === 'zip' && installed.sha256 === offered.sha256.toLowerCase()) installed.tag = tag;
  const available = offered && installed.how !== 'unknown' && installed.sha256 !== offered.sha256.toLowerCase()
    ? { tag, sha256: offered.sha256.toLowerCase() }
    : null;
  return { installed, available };
}

export interface EngineUpdateDeps {
  log: (line: string) => void;
  progress?: Progress;
  /**
   * Stops the router so its files can be replaced. ok false: it still runs (Super Ultra did not start it), and
   * nothing is replaced. wasRunning: start it again afterwards.
   */
  stopRouter: () => Promise<{ ok: boolean; wasRunning: boolean; detail?: string }>;
  /** Starts the router again. False when it did not start. */
  startRouter: () => Promise<boolean>;
  /** `llama-server --version` from a folder. Null when it does not start. */
  version: (dir: string) => Promise<string | null>;
  stallMs?: number;
}
/**
 * current: the engine already was the one this app ships with. restartFailed: the update worked, but the engine that
 * was running did not start again.
 */
export interface EngineUpdateResult { ok: boolean; error?: string; version?: string | null; tag?: string | null; routerRestarted?: boolean; restartFailed?: boolean; current?: boolean }

function filesUnder(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const child = rel ? path.join(rel, entry.name) : entry.name;
    if (entry.isDirectory()) out.push(...filesUnder(root, child));
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

/** Removes engine files an earlier update replaced. One still in use (an engine started before it) stays for next time. */
function sweepOld(dir: string): void {
  let files: string[];
  try { files = filesUnder(dir).filter((rel) => !rel.startsWith(`${ENGINE_STAGING_DIR}${path.sep}`)); } catch { return; }
  for (const rel of files) {
    if (!rel.endsWith(OLD_SUFFIX)) continue;
    try { fs.rmSync(path.join(dir, rel), { force: true }); } catch { /* still in use */ }
  }
}

interface Move { target: string; staged: string; backup: string | null }

/** Puts the staged files in place, keeping each replaced file as <name>.old-update so the swap can be undone. */
function swapIn(dir: string, staging: string, files: string[]): Move[] {
  const moves: Move[] = [];
  try {
    for (const rel of files) {
      const target = path.join(dir, rel);
      const staged = path.join(staging, rel);
      let backup: string | null = null;
      if (fs.existsSync(target)) {
        backup = `${target}${OLD_SUFFIX}`;
        fs.rmSync(backup, { force: true });
        fs.renameSync(target, backup);
      }
      moves.push({ target, staged, backup });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(staged, target);
    }
  } catch (e) {
    swapBack(moves);
    throw e;
  }
  return moves;
}

function swapBack(moves: Move[]): void {
  for (const move of [...moves].reverse()) {
    try { if (fs.existsSync(move.target)) fs.renameSync(move.target, move.staged); } catch { /* leave it; the backup goes back next */ }
    try { if (move.backup) { fs.rmSync(move.target, { force: true }); fs.renameSync(move.backup, move.target); } } catch { /* reported by the version check */ }
  }
}

async function update(dir: string, source: EngineSource, deps: EngineUpdateDeps, progress: Progress): Promise<EngineUpdateResult> {
  const { log } = deps;
  const failed = (error: string): EngineUpdateResult => { progress({ phase: 'failed', percent: null, totalMB: null }); return { ok: false, error }; };
  if (!downloadUrlAllowed(source.url)) return failed('That engine address is not allowed.');
  if (!SHA256_RE.test(source.sha256 || '')) return failed('The engine download has no SHA-256, so it was not used.');
  if (!enginePresent(dir)) return failed('There is no engine to update in this folder. Download the AI engine instead.');
  const state = await engineUpdateState(dir, source);
  if (state.installed.how === 'unknown') return failed(`The engine in ${dir} was not installed by Super Ultra, so it is not replaced. Use the recommended folder to get updates.`);
  sweepOld(dir);
  if (!state.available) return { ok: true, current: true, tag: state.installed.tag };
  const tag = state.available.tag;
  const staging = path.join(dir, ENGINE_STAGING_DIR);
  try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* replaced below */ }

  // Download, check and unpack beside the running engine, so it keeps serving until the new one is ready.
  log(`Updating the AI engine${tag ? ` to ${tag}` : ''}. The engine keeps running while the new one downloads.`);
  const staged = await install(staging, source, log, (p) => { if (p.phase !== 'done') progress(p); }, deps.stallMs ?? 60_000);
  if (!staged.ok) { fs.rmSync(staging, { recursive: true, force: true }); return { ok: false, error: staged.error }; }
  const stagedVersion = await deps.version(staging);
  if (!stagedVersion) {
    fs.rmSync(staging, { recursive: true, force: true });
    return failed('The new engine did not start on this PC, so the engine was not changed. See Logs.');
  }

  progress({ phase: 'switch', percent: 100, totalMB: null });
  const router = await deps.stopRouter();
  if (!router.ok) {
    fs.rmSync(staging, { recursive: true, force: true });
    return failed(router.detail ?? 'The engine is running and Super Ultra did not start it, so it was not stopped. Stop it, then update.');
  }
  const restart = async (): Promise<boolean> => (router.wasRunning ? deps.startRouter() : false);

  let moves: Move[];
  try {
    moves = swapIn(dir, staging, filesUnder(staging));
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    const restarted = await restart();
    return { ...failed(`The engine files could not be replaced, so the engine was not changed: ${e instanceof Error ? e.message : String(e)}`), routerRestarted: restarted };
  }
  const version = await deps.version(dir);
  if (!version) {
    swapBack(moves);
    fs.rmSync(staging, { recursive: true, force: true });
    const restarted = await restart();
    return { ...failed('The new engine did not start after the swap, so the previous engine was put back. See Logs.'), routerRestarted: restarted };
  }
  fs.rmSync(staging, { recursive: true, force: true });
  sweepOld(dir);
  const restarted = await restart();
  if (router.wasRunning && !restarted) log('The engine was updated, but it did not start again. Start it from the Dashboard; Logs says why.');
  log(`The AI engine is updated${tag ? ` to ${tag}` : ''}: ${version}.`);
  progress({ phase: 'done', percent: 100, totalMB: null });
  return { ok: true, version, tag, routerRestarted: restarted, ...(router.wasRunning && !restarted ? { restartFailed: true } : {}) };
}

const updating = new Map<string, Promise<EngineUpdateResult>>();

/**
 * Replaces an engine this app installed with the release it ships with. Downloads and checks it beside the running
 * engine first, stops the router only for the swap, keeps the replaced files until the new engine starts, and puts
 * them back when it does not. Files in the folder that are not part of the engine are left alone.
 */
export function updateEngine(dir: string, source: EngineSource, deps: EngineUpdateDeps): Promise<EngineUpdateResult> {
  const key = path.resolve(dir).toLowerCase();
  const running = updating.get(key);
  if (running) return running;
  if (inFlight.has(key)) return Promise.resolve({ ok: false, error: 'The engine is being installed. Try again when that finishes.' });
  const job = update(dir, source, deps, deps.progress ?? noProgress).finally(() => { updating.delete(key); });
  updating.set(key, job);
  return job;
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
