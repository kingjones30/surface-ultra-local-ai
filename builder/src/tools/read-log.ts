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

export function readLog(source: LogSource, lines = 200): { text: string } {
  if (source !== 'router' && source !== 'services' && source !== 'builder') {
    throw new Error("source must be 'router', 'services', or 'builder'.");
  }
  if (!Number.isInteger(lines) || lines < 1 || lines > 200) throw new Error('lines must be an integer from 1 to 200.');
  const file = logFile(source);
  if (!fs.existsSync(file)) return { text: `Log file not found (${source}).` };
  return { text: tailLines(fs.readFileSync(file, 'utf8'), lines) };
}
