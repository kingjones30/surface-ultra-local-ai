// Read and merge Copilot's mcp-config.json. The Copilot-closed check happens before this writes.
import * as fs from 'fs';
import { datedBackup } from '../library/files';
import { mergeMcpConfig } from './logic';

export function readMcpText(file: string): { text: string | null; error: string | null } {
  if (!fs.existsSync(file)) return { text: null, error: null };
  try { return { text: fs.readFileSync(file, 'utf8'), error: null }; }
  catch (e) { return { text: null, error: e instanceof Error ? e.message : String(e) }; }
}

export function serverNames(text: string | null): string[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as { mcpServers?: unknown };
    if (!parsed?.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) return [];
    return Object.keys(parsed.mcpServers);
  } catch {
    return [];
  }
}

/** Merge recommended servers into the file. A dated backup is written only when the file changes. */
export function applyMcpMerge(file: string, recommended: Record<string, unknown>): { ok: true; changed: boolean; backup: string | null; added: string[]; keptUser: string[] } | { ok: false; error: string } {
  const current = readMcpText(file);
  if (current.error) return { ok: false, error: current.error };
  const merged = mergeMcpConfig(current.text, recommended);
  if (!merged.ok) return merged;
  if (!merged.changed) return { ok: true, changed: false, backup: null, added: [], keptUser: merged.keptUser };
  fs.mkdirSync(requireDir(file), { recursive: true });
  const backup = datedBackup(file);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, merged.next, 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, changed: true, backup, added: merged.added, keptUser: merged.keptUser };
}

function requireDir(file: string): string {
  const slash = Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/'));
  return slash >= 0 ? file.slice(0, slash) : '.';
}
