// Model-library files. Dialogs and process starts stay in index.ts.
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  assembleCustomRecipe, chatRecipes, describeLibrary, normalizePath, parseCustomDocument,
  planFileDelete, planRecipeDelete, removeCustomRecipe, samePath, saveAsFor, upsertCustomRecipe,
  validateCustomRecipe,
  type CustomRecipeInput, type DeletePlan, type DirEntry, type KnownRecipeFile, type LibrarySnapshot,
  type ShellRecipe, type StoredCustomRecipe, type VerifyRecord,
} from './logic';
import { backupStamp } from '../copilot-center/logic';

export interface CatalogRecipeLike {
  id: string;
  title: string;
  files?: { role?: string; saveAs?: string; size?: number; sha256?: string; repo?: string; path?: string }[];
}

export function customRecipesPath(repoRoot: string): string {
  return path.join(repoRoot, 'config', 'custom-recipes.json');
}

export function readCustomRecipes(file: string): { recipes: StoredCustomRecipe[]; error: string | null } {
  if (!fs.existsSync(file)) return { recipes: [], error: null };
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return parseCustomDocument(JSON.parse(text) as unknown);
  } catch (e) {
    return { recipes: [], error: e instanceof Error ? e.message : String(e) };
  }
}

export function datedBackup(file: string, now = new Date()): string | null {
  if (!fs.existsSync(file)) return null;
  const stamp = backupStamp(now);
  let dest = `${file}.backup-${stamp}`;
  if (fs.existsSync(dest)) dest = `${file}.backup-${stamp}-${process.pid}`;
  fs.copyFileSync(file, dest);
  return dest;
}

export function writeCustomRecipes(file: string, recipes: StoredCustomRecipe[]): { backup: string | null } {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = datedBackup(file);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ recipes }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return { backup };
}

export function knownFiles(catalog: CatalogRecipeLike[], custom: StoredCustomRecipe[], modelsDir: string): KnownRecipeFile[] {
  const out: KnownRecipeFile[] = [];
  for (const recipe of catalog) {
    for (const file of recipe.files ?? []) {
      if (!file.saveAs) continue;
      out.push({
        recipeId: String(recipe.id),
        recipeTitle: String(recipe.title ?? recipe.id),
        custom: false,
        role: String(file.role ?? 'model'),
        absolutePath: path.join(modelsDir, file.saveAs),
        saveAs: file.saveAs,
        size: Number(file.size) || 0,
        sha256: String(file.sha256 ?? ''),
        repo: String(file.repo ?? ''),
      });
    }
  }
  for (const recipe of custom) {
    for (const file of recipe.files) {
      out.push({
        recipeId: recipe.id,
        recipeTitle: recipe.title,
        custom: true,
        role: file.role,
        absolutePath: file.absolutePath,
        saveAs: file.saveAs,
        size: file.size,
        sha256: file.sha256,
        repo: '',
      });
    }
  }
  return out;
}

export function readModelsFolder(modelsDir: string): { missing: boolean; entries: DirEntry[]; error: string | null } {
  if (!fs.existsSync(modelsDir)) return { missing: true, entries: [], error: null };
  try {
    const entries: DirEntry[] = [];
    for (const name of fs.readdirSync(modelsDir)) {
      const absolutePath = path.join(modelsDir, name);
      let st: fs.Stats;
      try { st = fs.statSync(absolutePath); } catch { continue; }
      if (!st.isFile()) continue;
      entries.push({ name, absolutePath, size: st.size });
    }
    return { missing: false, entries, error: null };
  } catch (e) {
    return { missing: false, entries: [], error: e instanceof Error ? e.message : String(e) };
  }
}

export function outsideFiles(custom: StoredCustomRecipe[], modelsDir: string): { absolutePath: string; size: number }[] {
  const root = normalizePath(modelsDir);
  const out: { absolutePath: string; size: number }[] = [];
  const seen = new Set<string>();
  for (const recipe of custom) {
    for (const file of recipe.files) {
      const key = normalizePath(file.absolutePath);
      if (seen.has(key)) continue;
      seen.add(key);
      const parent = normalizePath(path.dirname(file.absolutePath));
      if (parent === root) continue;
      let size = 0;
      try { size = fs.statSync(file.absolutePath).size; } catch { size = 0; }
      out.push({ absolutePath: file.absolutePath, size });
    }
  }
  return out;
}

export function freeBytesOf(modelsDir: string): number | null {
  try {
    const root = path.parse(modelsDir).root || modelsDir;
    const st = fs.statfsSync(root);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

export function verifyStorePath(userData: string): string {
  return path.join(userData, 'library-verify.json');
}

export function readVerifyStore(file: string): Record<string, VerifyRecord> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const files = (parsed as { files?: unknown }).files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) return {};
    const out: Record<string, VerifyRecord> = {};
    for (const [key, value] of Object.entries(files)) {
      if (!value || typeof value !== 'object') continue;
      const row = value as Partial<VerifyRecord>;
      if (typeof row.at !== 'string' || typeof row.ok !== 'boolean') continue;
      out[normalizePath(key)] = { at: row.at, ok: row.ok, size: Number(row.size) || 0, sha256: String(row.sha256 ?? '') };
    }
    return out;
  } catch {
    return {};
  }
}

export function writeVerifyStore(file: string, records: Record<string, VerifyRecord>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ files: records }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function snapshotLibrary(input: {
  modelsDir: string;
  catalog: CatalogRecipeLike[];
  custom: StoredCustomRecipe[];
  verified: Record<string, VerifyRecord>;
}): { snapshot: LibrarySnapshot; known: KnownRecipeFile[]; error: string | null } {
  const folder = readModelsFolder(input.modelsDir);
  const known = knownFiles(input.catalog, input.custom, input.modelsDir);
  const snapshot = describeLibrary({
    modelsDir: input.modelsDir,
    folderMissing: folder.missing,
    entries: folder.entries,
    outside: outsideFiles(input.custom, input.modelsDir),
    known,
    verified: input.verified,
    freeBytes: freeBytesOf(input.modelsDir),
  });
  return { snapshot, known, error: folder.error };
}

export function readyChatRecipes(custom: StoredCustomRecipe[]): ShellRecipe[] {
  const present = custom.flatMap((recipe) => recipe.files.map((file) => {
    try {
      const size = fs.statSync(file.absolutePath).size;
      return { absolutePath: file.absolutePath, size };
    } catch {
      return { absolutePath: file.absolutePath, size: -1 };
    }
  }));
  return chatRecipes(custom, present);
}

export function hashFile(file: string, onProgress: (received: number, total: number) => void): Promise<string> {
  const total = fs.statSync(file).size;
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    let received = 0;
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      hash.update(buf);
      received += buf.length;
      onProgress(received, total);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function downloadedRecipeIds(catalog: CatalogRecipeLike[], custom: StoredCustomRecipe[], modelsDir: string): string[] {
  const ids: string[] = [];
  for (const recipe of catalog) {
    const files = recipe.files ?? [];
    if (!files.length) continue;
    const ready = files.every((file) => {
      if (!file.saveAs || !file.size) return false;
      try { return fs.statSync(path.join(modelsDir, file.saveAs)).size === file.size; } catch { return false; }
    });
    if (ready) ids.push(String(recipe.id));
  }
  for (const recipe of readyChatRecipes(custom)) ids.push(recipe.id);
  return ids;
}

export interface PreparedImport {
  ok: true;
  recipe: StoredCustomRecipe;
}

export function prepareImport(input: CustomRecipeInput, catalogIds: readonly string[], takenSaveAs: ReadonlySet<string>, measured: { role: StoredCustomRecipe['files'][number]['role']; absolutePath: string; size: number; sha256: string }[]): PreparedImport | { ok: false; errors: string[] } {
  const checked = validateCustomRecipe(input, catalogIds);
  if (!checked.ok) return checked;
  const taken = new Set(takenSaveAs);
  const files = checked.files.map((file) => {
    const found = measured.find((item) => item.role === file.role && samePath(item.absolutePath, file.absolutePath));
    if (!found) return null;
    const saveAs = saveAsFor(checked.id, file.absolutePath, taken);
    taken.add(saveAs.toLowerCase());
    return { role: file.role, absolutePath: file.absolutePath, size: found.size, sha256: found.sha256, saveAs };
  });
  if (files.some((file) => file === null)) return { ok: false, errors: ['A chosen file could not be measured.'] };
  return { ok: true, recipe: assembleCustomRecipe({ id: checked.id, title: checked.title, preset: checked.preset, files: files as NonNullable<(typeof files)[number]>[] }) };
}

function allowedTarget(target: string, modelsDir: string, known: KnownRecipeFile[]): boolean {
  const norm = normalizePath(target);
  const root = normalizePath(modelsDir);
  if (norm.startsWith(`${root}\\`)) return true;
  return known.some((file) => samePath(file.absolutePath, target) || samePath(`${file.absolutePath}.part`, target));
}

export function applyDelete(modelsDir: string, known: KnownRecipeFile[], plan: DeletePlan): { removed: string[] } | { error: string } {
  for (const item of plan.remove) {
    if (!allowedTarget(item.absolutePath, modelsDir, known)) return { error: 'That path is outside the library, so nothing was removed.' };
  }
  const removed: string[] = [];
  for (const item of plan.remove) {
    if (!fs.existsSync(item.absolutePath)) continue;
    const st = fs.statSync(item.absolutePath);
    if (!st.isFile()) return { error: `${item.absolutePath} is not a file, so nothing further was removed.` };
    fs.unlinkSync(item.absolutePath);
    removed.push(item.absolutePath);
  }
  return { removed };
}

export function fileDeletePlan(targetPath: string, known: KnownRecipeFile[]): DeletePlan | { error: string } {
  const hit = known.find((file) => samePath(file.absolutePath, targetPath));
  const real = hit?.absolutePath ?? targetPath;
  return planFileDelete(real, known, fs.existsSync(`${real}.part`));
}

export function recipeDeletePlan(recipeId: string, known: KnownRecipeFile[]): DeletePlan | { error: string } {
  const mine = known.filter((file) => file.recipeId === recipeId && file.custom);
  if (!mine.length) return { error: 'That custom recipe is not in the library.' };
  const parts = mine.filter((file) => fs.existsSync(`${file.absolutePath}.part`)).map((file) => `${file.absolutePath}.part`);
  return planRecipeDelete(recipeId, known, parts);
}

export function dropCustomRecipe(file: string, id: string): { backup: string | null; recipes: StoredCustomRecipe[] } | { error: string } {
  const current = readCustomRecipes(file);
  if (current.error) return { error: current.error };
  if (!current.recipes.some((recipe) => recipe.id === id)) return { error: 'That custom recipe is not saved.' };
  const recipes = removeCustomRecipe(current.recipes, id);
  const written = writeCustomRecipes(file, recipes);
  return { backup: written.backup, recipes };
}

export function storeCustomRecipe(file: string, recipe: StoredCustomRecipe): { backup: string | null; recipes: StoredCustomRecipe[] } | { error: string } {
  const current = readCustomRecipes(file);
  if (current.error) return { error: current.error };
  const recipes = upsertCustomRecipe(current.recipes, recipe);
  const written = writeCustomRecipes(file, recipes);
  return { backup: written.backup, recipes };
}
