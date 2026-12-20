// Append-only change journal at builder/state/journal.jsonl (or SURFACE_ULTRA_BUILDER_STATE).
// Mutating tools append an entry before they change anything. rollback restores those files
// newest first. Model files are never deleted. The only out-of-repo write is copying a
// Copilot data.db.backup-* back over data.db, and only while that app is closed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSettings } from './settings.js';
import type { JournalEntry, ToolName } from './types.js';
import { copilotAppControl } from './tools/copilot-app.js';
import { runRepoScriptSync } from './tools/run-script.js';

const MAX_UNDO_BYTES = 20_000_000;

function journalPath(): string {
  return path.join(loadSettings().stateDir, 'journal.jsonl');
}

function isInsideRepo(file: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isModelFile(file: string): boolean {
  return path.basename(file).toLowerCase().includes('.gguf');
}

/** Windows MAX_PATH is 260. The `\\?\` prefix is what PowerShell 5.1 and a long-path-off process can still open. */
function fsPath(file: string): string {
  const resolved = path.resolve(file);
  if (process.platform !== 'win32') return resolved;
  if (resolved.startsWith('\\\\?\\')) return resolved;
  if (resolved.length < 240) return resolved;
  if (resolved.startsWith('\\\\')) return `\\\\?\\UNC\\${resolved.slice(2)}`;
  return `\\\\?\\${resolved}`;
}

function stripExtended(file: string): string {
  if (file.startsWith('\\\\?\\UNC\\')) return `\\\\${file.slice(8)}`;
  if (file.startsWith('\\\\?\\')) return file.slice(4);
  return file;
}

function realInsideRepo(file: string, root: string): boolean {
  const resolved = path.resolve(file);
  if (!isInsideRepo(resolved, root)) return false;
  try {
    if (fs.existsSync(fsPath(resolved))) return isInsideRepo(stripExtended(fs.realpathSync(fsPath(resolved))), root);
    const parent = path.dirname(resolved);
    if (fs.existsSync(fsPath(parent))) return isInsideRepo(path.join(stripExtended(fs.realpathSync(fsPath(parent))), path.basename(resolved)), root);
  } catch {
    return false;
  }
  return true;
}

const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** The only Copilot database rollback may replace. */
export function copilotDatabasePath(): string {
  return path.join(os.homedir(), '.copilot', 'data.db');
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Alternate data streams, device names, and NT device paths. Checked before any filesystem call. */
export function unsafeFilePath(file: string): boolean {
  if (!file || file.includes('\0')) return true;
  if (file.startsWith('\\\\.\\') || file.startsWith('//./')) return true;
  let rest = file;
  if (rest.startsWith('\\\\?\\UNC\\') || rest.startsWith('\\\\?\\unc\\')) rest = `\\\\${rest.slice(8)}`;
  else if (rest.startsWith('\\\\?\\')) rest = rest.slice(4);
  if (/^[a-zA-Z]:/.test(rest)) rest = rest.slice(2);
  else if (rest.startsWith('\\\\')) rest = rest.slice(2);
  if (rest.includes(':')) return true;
  const base = path.win32.basename(file).replace(/[. ]+$/g, '');
  return DEVICE_NAME.test(base);
}

function isReparse(file: string): boolean {
  try {
    fs.readlinkSync(fsPath(file));
    return true;
  } catch {
    return false;
  }
}

function isRegularFile(file: string): boolean {
  try {
    const info = fs.lstatSync(fsPath(file));
    return info.isFile() && !info.isSymbolicLink() && !isReparse(file);
  } catch {
    return false;
  }
}

/** A Copilot undo stores the backup path, not the database bytes, in `previous`. */
export function isCopilotBackupPath(dbFile: string, previous: string | null): boolean {
  if (!previous || previous.length > 1024 || /[\r\n]/.test(previous)) return false;
  if (path.basename(dbFile).toLowerCase() !== 'data.db') return false;
  if (!/^data\.db\.backup-\d{8}-\d{6}$/i.test(path.basename(previous))) return false;
  return path.resolve(path.dirname(previous)) === path.resolve(path.dirname(dbFile));
}

function normalizeUndo(value: unknown, lineNo: number): { file: string; previous: string | null } {
  if (!value || typeof value !== 'object') throw new Error(`builder/state/journal.jsonl line ${lineNo} has a bad undo entry.`);
  const file = (value as { file?: unknown }).file;
  const previous = (value as { previous?: unknown }).previous;
  if (typeof file !== 'string' || !file) throw new Error(`builder/state/journal.jsonl line ${lineNo} has a bad undo path.`);
  if (previous !== null && typeof previous !== 'string') {
    throw new Error(`builder/state/journal.jsonl line ${lineNo} has a bad undo body.`);
  }
  return { file, previous };
}

function parseEntry(line: string, lineNo: number): JournalEntry {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error(`builder/state/journal.jsonl line ${lineNo} is not valid JSON.`);
  }
  if (!value || typeof value !== 'object') throw new Error(`builder/state/journal.jsonl line ${lineNo} is not a journal entry.`);
  const raw = value as Partial<JournalEntry>;
  if (typeof raw.n !== 'number' || !Number.isInteger(raw.n) || raw.n < 1) {
    throw new Error(`builder/state/journal.jsonl line ${lineNo} has no entry number.`);
  }
  if (typeof raw.at !== 'string' || typeof raw.tool !== 'string') {
    throw new Error(`builder/state/journal.jsonl line ${lineNo} is missing at or tool.`);
  }
  if (!Array.isArray(raw.undo)) throw new Error(`builder/state/journal.jsonl line ${lineNo} is missing undo.`);
  if (raw.result !== 'ok' && raw.result !== 'error') {
    throw new Error(`builder/state/journal.jsonl line ${lineNo} has no result.`);
  }
  const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args)
    ? raw.args as Record<string, unknown>
    : {};
  return {
    n: raw.n,
    at: raw.at,
    tool: raw.tool as ToolName,
    args,
    undo: raw.undo.map((item) => normalizeUndo(item, lineNo)),
    result: raw.result,
  };
}

export function readJournal(): JournalEntry[] {
  const file = journalPath();
  if (!fs.existsSync(fsPath(file))) return [];
  const text = fs.readFileSync(fsPath(file), 'utf8').replace(/^\uFEFF/, '');
  const entries: JournalEntry[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.trim()) continue;
    entries.push(parseEntry(line, i + 1));
  }
  return entries;
}

function writeEntries(entries: JournalEntry[]): void {
  const file = journalPath();
  const body = entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : '');
  writeFileAtomic(file, body);
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_WAITS_MS = [20, 50, 100, 200];

/**
 * Overwrites a small state file so a crash never leaves a half-written copy: write aside, then rename over it.
 * Node's rename replaces an existing file on Windows too; it fails only while another program (antivirus, the
 * indexer, a reader) briefly holds the file, so it is retried. The old file is never removed first: a second
 * failure would then lose it. The temp name carries the pid so two processes never share one.
 */
export function writeFileAtomic(file: string, text: string): void {
  const dest = fsPath(file);
  fs.mkdirSync(fsPath(path.dirname(file)), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code ?? '';
      if (!RENAME_RETRY_CODES.has(code) || attempt >= RENAME_WAITS_MS.length) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      // A synchronous wait: callers are synchronous, and the wait is at most a few hundred milliseconds in all.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAITS_MS[attempt]);
    }
  }
}

function appendLine(entry: JournalEntry): void {
  const file = journalPath();
  fs.mkdirSync(fsPath(path.dirname(file)), { recursive: true });
  let prefix = '';
  if (fs.existsSync(fsPath(file)) && fs.statSync(fsPath(file)).size > 0) {
    const fd = fs.openSync(fsPath(file), 'r');
    try {
      const buf = Buffer.alloc(1);
      fs.readSync(fd, buf, 0, 1, fs.fstatSync(fd).size - 1);
      if (buf[0] !== 0x0a) prefix = '\n';
    } finally {
      fs.closeSync(fd);
    }
  }
  fs.appendFileSync(fsPath(file), prefix + JSON.stringify(entry) + '\n', 'utf8');
}

/** Snapshot a text file before changing it. previous is null when the file does not exist yet. */
export function fileSnapshot(file: string): { file: string; previous: string | null } {
  const abs = path.resolve(file);
  if (!fs.existsSync(fsPath(abs))) return { file: abs, previous: null };
  const info = fs.statSync(fsPath(abs));
  if (!info.isFile()) throw new Error(`Cannot journal ${path.basename(abs)} because it is not a file.`);
  if (info.size > MAX_UNDO_BYTES) throw new Error(`Cannot journal ${path.basename(abs)} because it is larger than 20 MB.`);
  return { file: abs, previous: fs.readFileSync(fsPath(abs), 'utf8') };
}

/** Appends one entry with result "error" until markResult. Call this before changing files. */
export function appendEntry(tool: ToolName, args: Record<string, unknown>, undo: JournalEntry['undo']): JournalEntry {
  const n = readJournal().reduce((max, entry) => Math.max(max, entry.n), 0) + 1;
  const entry: JournalEntry = {
    n,
    at: new Date().toISOString(),
    tool,
    args: { ...args },
    undo: undo.map((item) => ({ file: path.resolve(item.file), previous: item.previous })),
    result: 'error',
  };
  appendLine(entry);
  return entry;
}

function updateEntry(n: number, change: (entry: JournalEntry) => void): void {
  const entries = readJournal();
  const entry = entries.find((item) => item.n === n);
  if (!entry) throw new Error(`Journal entry ${n} does not exist.`);
  change(entry);
  writeEntries(entries);
}

export function markResult(n: number, result: JournalEntry['result']): void {
  updateEntry(n, (entry) => { entry.result = result; });
}

/** Records a Copilot backup path on an entry that was appended before the script ran. */
export function noteUndo(n: number, undo: JournalEntry['undo']): void {
  updateEntry(n, (entry) => {
    entry.undo = undo.map((item) => ({ file: path.resolve(item.file), previous: item.previous }));
  });
}

interface RestoreOutcome {
  ok: boolean;
  problem?: string;
  copilot?: boolean;
}

function writeRestored(file: string, text: string): void {
  const dest = fsPath(file);
  fs.mkdirSync(fsPath(path.dirname(file)), { recursive: true });
  const tmp = fsPath(`${file}.${process.pid}.restore.tmp`);
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.copyFileSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Makes sure the GitHub Copilot app is closed before its database is restored; returns the problem, or null. */
type CopilotCloser = () => string | null;

function restoreItem(item: { file: string; previous: string | null }, root: string, copilotClosed: CopilotCloser): RestoreOutcome {
  if (unsafeFilePath(item.file)) return { ok: false, problem: 'Skipped an unsafe path.' };
  const file = path.resolve(item.file);
  if (unsafeFilePath(file)) return { ok: false, problem: 'Skipped an unsafe path.' };
  try {
    if (isReparse(file) || isReparse(path.dirname(file))) {
      return { ok: false, problem: 'Skipped an unsafe path.' };
    }
    if (!realInsideRepo(file, root)) {
      if (!samePath(file, copilotDatabasePath())) {
        return { ok: false, problem: 'Skipped a file outside the repo.' };
      }
      if (!item.previous || unsafeFilePath(item.previous) || !isCopilotBackupPath(file, item.previous)) {
        return { ok: false, copilot: true, problem: 'Could not restore the Copilot database because the backup file is missing.' };
      }
      const blocked = copilotClosed();
      if (blocked) return { ok: false, copilot: true, problem: blocked };
      if (!isRegularFile(item.previous)) {
        return { ok: false, copilot: true, problem: 'Could not restore the Copilot database because the backup file is missing.' };
      }
      if (fs.lstatSync(fsPath(item.previous)).size > MAX_UNDO_BYTES) {
        return { ok: false, copilot: true, problem: 'Could not restore the Copilot database because the backup file is missing.' };
      }
      if (fs.existsSync(fsPath(file)) && !isRegularFile(file)) {
        return { ok: false, copilot: true, problem: 'Could not restore the Copilot database because the backup file is missing.' };
      }
      fs.copyFileSync(fsPath(item.previous), fsPath(file));
      // data.db-wal and data.db-shm belong to the database that was just replaced. SQLite would replay that WAL
      // onto the restored file the next time it opens, so they go too (the app is closed, checked above).
      for (const side of [`${file}-wal`, `${file}-shm`]) {
        if (fs.existsSync(fsPath(side)) && isRegularFile(side)) fs.rmSync(fsPath(side), { force: true });
      }
      return { ok: true };
    }

    if (isModelFile(file)) return { ok: false, problem: 'Skipped a model file.' };
    if (item.previous === null) {
      if (fs.existsSync(fsPath(file))) {
        if (!isRegularFile(file)) return { ok: false, problem: 'Skipped a path that is not a file.' };
        fs.rmSync(fsPath(file));
      }
      return { ok: true };
    }
    if (Buffer.byteLength(item.previous) > MAX_UNDO_BYTES) {
      return { ok: false, problem: 'Skipped an undo that is larger than 20 MB.' };
    }
    if (fs.existsSync(fsPath(file)) && !isRegularFile(file)) {
      return { ok: false, problem: 'Skipped an unsafe path.' };
    }
    writeRestored(file, item.previous);
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, problem: `Could not restore ${path.basename(file)} (${message}).` };
  }
}

function isRouterPid(file: string): boolean {
  return path.basename(file).toLowerCase() === 'router.pid';
}

function readRouterPid(file: string): number | null {
  try {
    const text = fs.readFileSync(fsPath(file), 'utf8').replace(/^\uFEFF/, '').trim();
    const line = text.split(/\r?\n/, 1)[0] ?? '';
    const pid = Number(line.trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return pid;
  } catch {
    return null;
  }
}

/** True when the process exists. Signal 0 does not stop it. EPERM still means it is there. */
function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function buildStartedRouter(targets: JournalEntry[]): boolean {
  return targets.some((entry) => entry.tool === 'start_router' && entry.undo.some((item) => isRouterPid(item.file)));
}

interface RouterPidPlan {
  /** Resolved router.pid paths whose current process must keep the file. */
  protect: Set<string>;
  notes: string[];
  problems: string[];
}

/**
 * A running router's PID file is never deleted out from under it.
 * When this rollback undoes a start_router that saved the PID, stop that process
 * through Stop-Local-Models.ps1 first. Any other running PID is left untouched.
 */
function planRouterPid(targets: JournalEntry[]): RouterPidPlan {
  const protect = new Set<string>();
  const notes: string[] = [];
  const problems: string[] = [];
  const pidFiles = new Set<string>();
  for (const entry of targets) {
    for (const item of entry.undo) {
      if (isRouterPid(item.file)) pidFiles.add(path.resolve(item.file));
    }
  }
  if (pidFiles.size === 0) return { protect, notes, problems };

  if (!buildStartedRouter(targets)) {
    for (const file of pidFiles) {
      const pid = readRouterPid(file);
      if (pid !== null && processIsRunning(pid)) {
        protect.add(file.toLowerCase());
        if (!notes.includes('Left router.pid in place because this build did not start the running router.')) {
          notes.push('Left router.pid in place because this build did not start the running router.');
        }
      }
    }
    return { protect, notes, problems };
  }

  const settingsPid = path.resolve(path.join(loadSettings().configDir, 'router.pid'));
  const before = readRouterPid(settingsPid);
  const aliveBefore = before !== null && processIsRunning(before);
  if (aliveBefore) {
    const stopped = runRepoScriptSync('Stop-Local-Models.ps1');
    if (before !== null && processIsRunning(before)) {
      if (readRouterPid(settingsPid) !== before) {
        fs.mkdirSync(fsPath(path.dirname(settingsPid)), { recursive: true });
        fs.writeFileSync(fsPath(settingsPid), `${before}\n`, 'utf8');
      }
      protect.add(settingsPid.toLowerCase());
      const detail = stopped.stderr.trim() || stopped.stdout.trim();
      problems.push(detail
        ? `Could not stop the router this build started, so router.pid was left in place. ${detail}`
        : 'Could not stop the router this build started, so router.pid was left in place.');
    } else {
      notes.push('Stopped the router this build started before restoring files.');
    }
  }
  return { protect, notes, problems };
}

let floor = 0;

/**
 * Entries at or below this number belong to earlier builds. A build sets it to the journal head when it starts, so
 * neither its failure rollback nor the agent's `rollback` tool can undo what earlier, successful builds did (or
 * restore the Copilot database from an old backup). The `rollback` CLI command leaves it at 0.
 */
export function setRollbackFloor(n: number): void {
  floor = Number.isInteger(n) && n > 0 ? n : 0;
}

export function rollbackFloor(): number {
  return floor;
}

/** The highest entry number in the journal (0 when it is empty). */
export function journalHead(): number {
  return readJournal().reduce((max, entry) => Math.max(max, entry.n), 0);
}

/** Entry numbers an earlier rollback already restored. Restoring them again would replay stale file contents. */
function alreadyReverted(entries: readonly JournalEntry[]): Set<number> {
  const done = new Set<number>();
  for (const entry of entries) {
    if (entry.tool !== 'rollback') continue;
    const list = entry.args.revertedEntries;
    if (!Array.isArray(list)) continue;
    for (const n of list) if (Number.isInteger(n)) done.add(n as number);
  }
  return done;
}

/**
 * Reverts entries after `toEntry` (default 0), but never at or below the current build's floor, and never an entry
 * an earlier rollback already restored. Returns how many were reverted.
 */
export function rollback(toEntry = 0): number {
  if (!Number.isInteger(toEntry) || toEntry < 0) throw new Error('toEntry must be an integer of 0 or more.');
  const requested = toEntry;
  toEntry = Math.max(toEntry, floor);
  const root = loadSettings().repoRoot;
  const journal = readJournal();
  const skip = alreadyReverted(journal);
  const targets = journal
    .filter((entry) => entry.n > toEntry && entry.tool !== 'rollback' && !skip.has(entry.n))
    .sort((a, b) => b.n - a.n);
  const revertedEntries: number[] = [];
  const routerPlan = planRouterPid(targets);
  let reverted = 0;
  const problems: string[] = [...routerPlan.problems];
  let copilotBlocked = false;
  // The Copilot database can only be restored while its app is closed. Close it once, when the first restore needs
  // it, and open it again after the rollback (it is often running in the tray).
  let copilotClosedHere = false;
  const copilotClosed: CopilotCloser = () => {
    const state = copilotAppControl.openState();
    if (state === false) return null;
    if (state === 'unknown') return 'Could not restore the Copilot database because the GitHub Copilot app state could not be checked.';
    const left = copilotAppControl.close();
    if (left !== 0 || copilotAppControl.openState() !== false) {
      return 'Could not restore the Copilot database because the GitHub Copilot app is open and did not close.';
    }
    copilotClosedHere = true;
    return null;
  };
  for (const entry of targets) {
    if (entry.undo.length === 0) continue;
    let entryOk = true;
    for (const item of [...entry.undo].reverse()) {
      const resolved = path.resolve(item.file);
      if (isRouterPid(resolved) && routerPlan.protect.has(resolved.toLowerCase())) {
        if (routerPlan.problems.length > 0) entryOk = false;
        continue;
      }
      const outcome = restoreItem(item, root, copilotClosed);
      if (!outcome.ok) {
        entryOk = false;
        if (outcome.copilot) copilotBlocked = true;
        if (outcome.problem && !problems.includes(outcome.problem)) problems.push(outcome.problem);
      }
    }
    if (entryOk) {
      reverted++;
      revertedEntries.push(entry.n);
    }
  }
  if (copilotClosedHere && !copilotAppControl.reopen()) {
    problems.push('The GitHub Copilot app was closed to restore its database and could not be opened again: open it from the Start menu.');
  }
  const noun = reverted === 1 ? 'entry' : 'entries';
  const limited = requested < toEntry ? [`Earlier builds' changes (entries 1 to ${toEntry}) were kept.`] : [];
  const note = [`Restored ${reverted} journal ${noun}.`, ...limited, ...routerPlan.notes, ...problems].join(' ');
  const recorded = appendEntry('rollback', {
    toEntry,
    requested,
    revertedEntries,
    reverted,
    ok: problems.length === 0,
    couldNotRestoreCopilot: copilotBlocked,
    note,
  }, []);
  markResult(recorded.n, problems.length === 0 ? 'ok' : 'error');
  return reverted;
}
