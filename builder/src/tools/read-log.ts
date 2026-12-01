import fs from 'node:fs';
import path from 'node:path';
import { loadSettings, type Settings } from '../settings.js';

export type LogSource = 'router' | 'services' | 'builder';

export function logFile(source: LogSource, settings: Settings = loadSettings()): string {
  if (source === 'router') return path.join(settings.repoRoot, 'logs', 'local-models.log');
  if (source === 'services') return path.join(settings.servicesDir, 'logs', 'ai-services.log');
  return path.join(settings.stateDir, 'builder.log');
}

export function tailLines(text: string, lines: number): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = normalized.split('\n');
  if (normalized.endsWith('\n')) parts.pop();
  return parts.slice(-lines).join('\n');
}

/** Read at most the last 1 MB. A hostile log must not force the tool to load the whole file. */
const MAX_LOG_BYTES = 1_000_000;

function isReparsePoint(file: string): boolean {
  try {
    fs.readlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

export function readLog(source: LogSource, lines = 200): { text: string } {
  if (source !== 'router' && source !== 'services' && source !== 'builder') {
    throw new Error("source must be 'router', 'services', or 'builder'.");
  }
  if (!Number.isInteger(lines) || lines < 1 || lines > 200) throw new Error('lines must be an integer from 1 to 200.');
  const file = logFile(source);
  const notFound = { text: `Log file not found (${source}).` };
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return notFound;
  }
  try {
    // Open first, then check: open follows a symlink or junction and lstat does not, so the path must be a plain
    // file now and the very file that was opened (same volume and file id). Swapping the path for a link at any
    // moment is refused.
    const opened = fs.fstatSync(fd, { bigint: true });
    let entry: fs.BigIntStats;
    try {
      entry = fs.lstatSync(file, { bigint: true });
    } catch {
      return notFound;
    }
    // A second hard link would make another file readable under the log's name, so a log has exactly one name.
    if (!opened.isFile() || !entry.isFile() || entry.isSymbolicLink() || isReparsePoint(file)
      || entry.ino !== opened.ino || entry.dev !== opened.dev || opened.nlink !== 1n) {
      return notFound;
    }
    const size = Number(opened.size);
    const start = Math.max(0, size - MAX_LOG_BYTES);
    const length = Math.min(size, MAX_LOG_BYTES);
    const buf = Buffer.alloc(length);
    if (length > 0) fs.readSync(fd, buf, 0, length, start);
    return { text: tailLines(buf.toString('utf8'), lines) };
  } finally {
    fs.closeSync(fd);
  }
}
