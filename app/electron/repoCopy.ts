import * as fs from 'fs';
import * as path from 'path';

export interface CopyResult { checked: number; copied: number; failed: { file: string; error: string }[] }

// Windows briefly locks a file another program is reading, an antivirus scan of a file just written included.
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES']);
const RETRY_MS = [100, 300, 1000];

/** True when dest already holds this file: same size and same modified time (copies take the source's time). */
function sameFile(src: fs.Stats, dest: fs.Stats | null): boolean {
  return dest !== null && dest.isFile() && dest.size === src.size && Math.floor(dest.mtimeMs) === Math.floor(src.mtimeMs);
}

function errorText(err: unknown): string {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  const message = err instanceof Error ? err.message : String(err);
  return code && !message.startsWith(code) ? `${code} ${message}` : message;
}

function sleepSync(ms: number) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function walkSync(root: string, rel: string, skip: (rel: string) => boolean, out: string[]): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const child = rel ? path.join(rel, entry.name) : entry.name;
    if (skip(child)) continue;
    if (entry.isDirectory()) walkSync(root, child, skip, out);
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

async function walk(root: string, rel: string, out: string[]): Promise<string[]> {
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const child = rel ? path.join(rel, entry.name) : entry.name;
    if (entry.isDirectory()) await walk(root, child, out);
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

function copyOneSync(from: string, to: string): boolean {
  const stat = fs.statSync(from);
  let existing: fs.Stats | null = null;
  try { existing = fs.statSync(to); } catch { /* not copied yet */ }
  if (sameFile(stat, existing)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.copyFileSync(from, to);
      fs.utimesSync(to, stat.atime, stat.mtime);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!BUSY.has(code) || attempt >= RETRY_MS.length) throw err;
      sleepSync(RETRY_MS[attempt]);
    }
  }
}

async function copyOne(from: string, to: string): Promise<boolean> {
  const stat = await fs.promises.stat(from);
  const existing = await fs.promises.stat(to).catch(() => null);
  if (sameFile(stat, existing)) return false;
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.promises.copyFile(from, to);
      await fs.promises.utimes(to, stat.atime, stat.mtime);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!BUSY.has(code) || attempt >= RETRY_MS.length) throw err;
      await sleep(RETRY_MS[attempt]);
    }
  }
}

/**
 * Brings dest up to date with src: copies each file dest does not already have with the same size and time, and
 * gives the copy the source's time so the next run skips it. Files only dest has are kept. `skip` leaves out a
 * relative path and everything under it. A file that cannot be copied (after retries while Windows has it locked)
 * is listed in `failed`; the other files are still copied.
 */
export function copyChangedSync(src: string, dest: string, skip: (rel: string) => boolean = () => false): CopyResult {
  const files = walkSync(src, '', skip, []);
  const result: CopyResult = { checked: files.length, copied: 0, failed: [] };
  for (const rel of files) {
    try { if (copyOneSync(path.join(src, rel), path.join(dest, rel))) result.copied += 1; }
    catch (err) { result.failed.push({ file: rel, error: errorText(err) }); }
  }
  return result;
}

/**
 * copyChangedSync without blocking the main process: a few files at a time on Node's file threads.
 * `progress` is called with the files done so far and the total, after each file.
 */
export async function copyChanged(src: string, dest: string, parallel = 8, progress?: (done: number, total: number) => void): Promise<CopyResult> {
  const files = await walk(src, '', []);
  const result: CopyResult = { checked: files.length, copied: 0, failed: [] };
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < files.length) {
      const rel = files[next];
      next += 1;
      try { if (await copyOne(path.join(src, rel), path.join(dest, rel))) result.copied += 1; }
      catch (err) { result.failed.push({ file: rel, error: errorText(err) }); }
      done += 1;
      progress?.(done, files.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, () => worker()));
  return result;
}

/** One line for the log: how many files were checked and copied, and the first few that failed. */
export function copySummary(what: string, result: CopyResult, ms: number): string {
  const head = `${what}: ${result.copied} of ${result.checked} files copied in ${ms} ms`;
  if (!result.failed.length) return head;
  const shown = result.failed.slice(0, 3).map((f) => `${f.file} (${f.error})`).join('; ');
  return `${head}; ${result.failed.length} could not be copied: ${shown}${result.failed.length > 3 ? '; ...' : ''}`;
}
