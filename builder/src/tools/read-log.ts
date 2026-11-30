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
  let info: fs.Stats;
  try {
    info = fs.lstatSync(file);
  } catch {
    return { text: `Log file not found (${source}).` };
  }
  // lstat does not follow a symlink or junction. readFileSync would, so those are refused.
  if (!info.isFile() || info.isSymbolicLink() || isReparsePoint(file)) {
    return { text: `Log file not found (${source}).` };
  }
  const start = Math.max(0, info.size - MAX_LOG_BYTES);
  const length = Math.min(info.size, MAX_LOG_BYTES);
  const buf = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    if (length > 0) fs.readSync(fd, buf, 0, length, start);
  } finally {
    fs.closeSync(fd);
  }
  return { text: tailLines(buf.toString('utf8'), lines) };
}
