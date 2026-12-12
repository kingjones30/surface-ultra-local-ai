// Registers one recipe in the GitHub Copilot app. The script writes a dated data.db.backup-*
// next to the database; that path is stored on the journal entry so rollback can copy it back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEntry, markResult, noteUndo } from '../journal.js';
import { getRecipe, loadSettings } from '../settings.js';
import { copilotAppControl, withCopilotAppClosedAsync, type CopilotAppControl } from './copilot-app.js';
import { runRepoScript, scriptDetail } from './run-script.js';

export function copilotDbPath(): string {
  return path.join(os.homedir(), '.copilot', 'data.db');
}

export function backupFileFromOutput(dbPath: string, output: string): string | null {
  const match = /backup\s+(data\.db\.backup-\d{8}-\d{6})\b/.exec(output);
  if (!match?.[1]) return null;
  return path.join(path.dirname(dbPath), match[1]);
}

export function newestBackupSince(dir: string, notBeforeMs: number): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  let best: { file: string; mtime: number } | null = null;
  for (const name of names) {
    if (!/^data\.db\.backup-\d{8}-\d{6}$/i.test(name)) continue;
    const full = path.join(dir, name);
    let mtime = 0;
    try {
      mtime = fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    if (mtime < notBeforeMs) continue;
    if (!best || mtime >= best.mtime) best = { file: full, mtime };
  }
  return best?.file ?? null;
}

export async function registerCopilot(recipe: string, control: CopilotAppControl = copilotAppControl): Promise<{ ok: boolean; detail: string }> {
  const settings = loadSettings();
  getRecipe(recipe, settings);
  const dbPath = copilotDbPath();
  if (!fs.existsSync(dbPath)) {
    return { ok: false, detail: 'Copilot database not found, so nothing was changed. Open the GitHub Copilot app once and sign in, then run this again.' };
  }
  // The database can only change while the app is closed. When it is open (often in the background, in the tray),
  // close it, register, and open it again: asking the user to quit it ended every build at the copilot gate.
  const done = await withCopilotAppClosedAsync(async () => {
    const started = Date.now();
    const entry = appendEntry('register_copilot', { recipe }, [{ file: path.resolve(dbPath), previous: null }]);
    try {
      const result = await runRepoScript('Add-Copilot-Provider.ps1', ['-Recipe', recipe]);
      const output = `${result.stdout}\n${result.stderr}`;
      const backup = backupFileFromOutput(dbPath, output) ?? newestBackupSince(path.dirname(dbPath), started - 2000);
      if (backup) noteUndo(entry.n, [{ file: path.resolve(dbPath), previous: path.resolve(backup) }]);
      const ok = result.code === 0 && !result.timedOut;
      markResult(entry.n, ok ? 'ok' : 'error');
      let detail = scriptDetail(result, ok ? 'Registered the recipe.' : 'Add-Copilot-Provider.ps1 failed.');
      if (ok && !backup) detail += '\nThe backup file name was not found, so rollback cannot restore the Copilot database.';
      return { ok, detail };
    } catch (err) {
      markResult(entry.n, 'error');
      throw err;
    }
  }, control);
  if (!done.ok) return { ok: false, detail: done.problem };
  if (!done.closed) return done.value;
  const reopened = done.reopened
    ? 'The GitHub Copilot app was closed for this and has been opened again.'
    : 'The GitHub Copilot app was closed for this and could not be opened again: open it from the Start menu.';
  return { ok: done.value.ok, detail: `${done.value.detail}\n${reopened}` };
}
