// check_recipe_files / use_recipe_file: when a download fails because the publisher moved, replaced or removed a file,
// the agent can see what Hugging Face has now and, for a trusted publisher's own change, pin the new file on this PC.
// Both use scripts/check-catalog.mjs, the same checker the Recipe files workflow runs on main every 6 hours.
// A pin is written to config/live-catalog.json, which Build Mode and the scripts already read; it is journaled, so a
// failed build's rollback removes it, and the app keeps it until main's recipe list is newer.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendEntry, fileSnapshot, markResult } from '../journal.js';
import { getRecipe, loadSettings, type Settings } from '../settings.js';

type FileState = 'ok' | 'changed' | 'moved' | 'gone' | 'unreadable';
interface CheckResult {
  recipe: string;
  index: number;
  role: string;
  repo: string;
  path: string;
  trusted: boolean;
  state: FileState;
  fix: { repo: string; path: string; size: number; sha256: string } | null;
  note: string;
}
interface CatalogText { recipes: { id: string; files: { saveAs: string }[] }[]; trustedPublishers?: string[] }
interface Checker {
  checkCatalog(catalog: CatalogText, opts?: { fetchImpl?: typeof fetch }): Promise<CheckResult[]>;
  applyFixes(text: string, catalog: CatalogText, results: CheckResult[], now?: Date): { text: string; changed: number };
}

export interface RecipeFileStatus {
  saveAs: string;
  role: string;
  publisher: string;
  trusted: boolean;
  state: FileState;
  note: string;
  replacement: { repo: string; path: string; size: number } | null;
  canPin: boolean;
}

async function loadChecker(settings: Settings): Promise<Checker> {
  const file = path.join(settings.repoRoot, 'scripts', 'check-catalog.mjs');
  if (!fs.existsSync(file)) throw new Error('scripts/check-catalog.mjs is missing from this install, so recipe files cannot be checked.');
  return await import(pathToFileURL(file).href) as Checker;
}

function readCatalog(settings: Settings): { text: string; catalog: CatalogText } {
  const text = fs.readFileSync(settings.catalogPath, 'utf8').replace(/^\uFEFF/, '');
  return { text, catalog: JSON.parse(text) as CatalogText };
}

async function check(recipeId: string, fetchImpl?: typeof fetch): Promise<{ settings: Settings; checker: Checker; text: string; catalog: CatalogText; files: { saveAs: string; result: CheckResult }[] }> {
  const settings = loadSettings();
  getRecipe(recipeId, settings);
  const checker = await loadChecker(settings);
  const { text, catalog } = readCatalog(settings);
  const recipe = catalog.recipes.find((r) => r.id === recipeId);
  if (!recipe) throw new Error(`Recipe '${recipeId}' is not in the recipe list.`);
  const results = await checker.checkCatalog({ ...catalog, recipes: [recipe] }, fetchImpl ? { fetchImpl } : {});
  return { settings, checker, text, catalog, files: results.map((result) => ({ saveAs: recipe.files[result.index].saveAs, result })) };
}

function status(saveAs: string, r: CheckResult): RecipeFileStatus {
  const canPin = r.trusted && !!r.fix && (r.state === 'changed' || r.state === 'moved');
  return {
    saveAs,
    role: r.role,
    publisher: r.repo.split('/')[0],
    trusted: r.trusted,
    state: r.state,
    note: r.note,
    replacement: r.fix ? { repo: r.fix.repo, path: r.fix.path, size: r.fix.size } : null,
    canPin,
  };
}

/** What Hugging Face has now for each file of one recipe. Changes nothing. */
export async function checkRecipeFiles(recipeId: string, fetchImpl?: typeof fetch): Promise<{ recipe: string; files: RecipeFileStatus[]; summary: string }> {
  const { files } = await check(recipeId, fetchImpl);
  const list = files.map(({ saveAs, result }) => status(saveAs, result));
  const bad = list.filter((f) => f.state !== 'ok');
  const summary = bad.length === 0
    ? `All ${list.length} files of ${recipeId} match Hugging Face. A download failure is not caused by the files: look at the network, the disk and the builder log.`
    : bad.map((f) => `${f.saveAs}: ${f.state} (${f.note})${f.canPin ? '. use_recipe_file can pin the replacement' : f.state === 'unreadable' ? '. Hugging Face did not answer; try again later' : '. No trusted replacement: the recipe needs an update'}.`).join(' ');
  return { recipe: recipeId, files: list, summary };
}

/**
 * Pins a trusted publisher's re-uploaded or moved file for this PC. The new repo, path, size and SHA-256 come from
 * Hugging Face's own listing, read again here, never from the caller.
 */
export async function useRecipeFile(recipeId: string, saveAs: string, fetchImpl?: typeof fetch): Promise<{ ok: boolean; detail: string }> {
  const { settings, checker, text, catalog, files } = await check(recipeId, fetchImpl);
  const hit = files.find((f) => f.saveAs === saveAs);
  if (!hit) return { ok: false, detail: `${recipeId} has no file saved as ${saveAs}. Call check_recipe_files for the file names.` };
  const r = hit.result;
  if (r.state === 'ok') return { ok: true, detail: `${saveAs} already matches Hugging Face; nothing to change.` };
  if (r.state === 'unreadable') return { ok: false, detail: `Hugging Face did not answer for ${r.repo} (${r.note}). Try again later; nothing was changed.` };
  if (!r.fix || (r.state !== 'changed' && r.state !== 'moved')) {
    return { ok: false, detail: `${saveAs}: ${r.note}. There is no replacement with the same file name, so the recipe needs an update from its maintainers. Nothing was changed.` };
  }
  if (!r.trusted) {
    return { ok: false, detail: `${saveAs} comes from ${r.repo.split('/')[0]}, which is not in the recipe list's trusted publishers, so its new file is not used without a person checking it. Nothing was changed.` };
  }
  const patched = checker.applyFixes(text, catalog, [r]);
  if (patched.changed === 0) return { ok: false, detail: `${saveAs}: the recipe list entry could not be updated in place. Nothing was changed.` };
  const live = path.join(settings.configDir, 'live-catalog.json');
  const entry = appendEntry('use_recipe_file', { recipe: recipeId, saveAs }, [fileSnapshot(live)]);
  try {
    fs.mkdirSync(path.dirname(live), { recursive: true });
    const tmp = `${live}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, patched.text, 'utf8');
    fs.renameSync(tmp, live);
    markResult(entry.n, 'ok');
  } catch (err) {
    markResult(entry.n, 'error');
    throw err;
  }
  const where = r.fix.repo === r.repo ? r.fix.path : `${r.fix.repo}/${r.fix.path}`;
  return {
    ok: true,
    detail: `Pinned ${saveAs} to ${where} (${r.fix.size} bytes; SHA-256 ${r.fix.sha256.slice(0, 12)}... from Hugging Face) for every recipe that uses it, on this PC only (config/live-catalog.json). Call download_recipe next, then run_gates.`,
  };
}
