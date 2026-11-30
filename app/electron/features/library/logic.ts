// Custom recipes and the model library. Keys and ranges match builder/src/types.ts ALLOWED_PRESET_KEYS.
// This file stays free of Node and Electron imports so the window and the tests can both use it.
import { pathRejected } from '../../pathSyntax';

export const ALLOWED_PRESET_KEYS = {
  'ctx-size': { kind: 'int' as const, min: 8192, max: 262144 },
  'ubatch-size': { kind: 'enum' as const, values: [256, 512, 1024, 2048] as const },
  'batch-size': { kind: 'enum' as const, values: [512, 1024, 2048, 4096] as const },
  'spec-draft-n-max': { kind: 'int' as const, min: 1, max: 16 },
  'spec-type': { kind: 'enum' as const, values: ['none', 'draft-mtp', 'draft-dspark', 'draft-dflash', 'draft-dflash2', 'ngram-simple', 'ngram-simple,draft-mtp'] as const },
  'cache-type-k': { kind: 'enum' as const, values: ['f16', 'q8_0'] as const },
  'cache-type-v': { kind: 'enum' as const, values: ['f16', 'q8_0'] as const },
  'flash-attn': { kind: 'enum' as const, values: ['on', 'off'] as const },
  'fit': { kind: 'enum' as const, values: ['on', 'off'] as const },
};

export type PresetKey = keyof typeof ALLOWED_PRESET_KEYS;
export type FileRole = 'model' | 'mmproj' | 'draft';

export interface CustomFileInput {
  role: FileRole;
  absolutePath: string;
}

export interface CustomRecipeInput {
  id: string;
  title: string;
  files: CustomFileInput[];
  preset: Record<string, unknown>;
}

export interface StoredCustomFile {
  role: FileRole;
  absolutePath: string;
  saveAs: string;
  size: number;
  sha256: string;
  repo: string;
  path: string;
}

export interface StoredCustomRecipe {
  id: string;
  title: string;
  summary: string;
  memoryGB: number;
  custom: true;
  files: StoredCustomFile[];
  preset: Record<string, string | number>;
  copilot: { name: string; vision: boolean; maxPromptTokens: number };
}

export const CUSTOM_SUMMARY = 'A model you added from your own files.';

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ROLES: FileRole[] = ['model', 'mmproj', 'draft'];

export function specTypeNeedsDraft(value: string): boolean {
  return value.split(',').some((part) => part.trim().startsWith('draft'));
}

export function normalizePath(value: string): string {
  return value.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function samePath(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

export function baseName(value: string): string {
  const parts = value.split(/[/\\]/);
  return parts[parts.length - 1] ?? value;
}

export function isAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/');
}

export function slugId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return slug || 'custom-model';
}

export function defaultPreset(): Record<PresetKey, string | number> {
  return {
    'ctx-size': 8192,
    'ubatch-size': 2048,
    'batch-size': 2048,
    'spec-draft-n-max': 1,
    'spec-type': 'none',
    'cache-type-k': 'f16',
    'cache-type-v': 'f16',
    'flash-attn': 'on',
    'fit': 'off',
  };
}

export function presetKeys(): PresetKey[] {
  return Object.keys(ALLOWED_PRESET_KEYS) as PresetKey[];
}

/** Returns the value to store, or an error sentence. Integers must be numbers. Enums must match exactly. */
export function checkPresetValue(key: string, value: unknown): { ok: true; value: string | number } | { ok: false; error: string } {
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_PRESET_KEYS, key)) {
    return { ok: false, error: `Unknown setting '${key}'. Allowed settings: ${presetKeys().join(', ')}.` };
  }
  const rule = ALLOWED_PRESET_KEYS[key as PresetKey];
  if (rule.kind === 'int') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < rule.min || value > rule.max) {
      return { ok: false, error: `${key} must be a whole number from ${rule.min} to ${rule.max}.` };
    }
    return { ok: true, value };
  }
  const allowed = rule.values as readonly (string | number)[];
  if ((typeof value !== 'string' && typeof value !== 'number') || !allowed.some((item) => item === value)) {
    return { ok: false, error: `${key} must be one of: ${allowed.join(', ')}.` };
  }
  return { ok: true, value };
}

/** Collapse `.` and `..` on a drive path. Returns null when the path is not a drive path or climbs above it. */
function collapseDrivePath(value: string): string | null {
  const trimmed = value.trim().replace(/\//g, '\\');
  const match = /^([A-Za-z]:)(.*)$/.exec(trimmed);
  if (!match) return null;
  const stack: string[] = [];
  for (const part of match[2].split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!stack.length) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return `${match[1]}\\${stack.join('\\')}`;
}

/** String-level refusal for a custom model file. The import handler still resolves the real file. */
export function recipePathForbidden(absolutePath: string): boolean {
  if (pathRejected(absolutePath)) return true;
  const collapsed = collapseDrivePath(absolutePath);
  if (!collapsed) return true;
  const lower = collapsed.toLowerCase();
  return lower === 'c:\\windows' || lower.startsWith('c:\\windows\\');
}

export function validateCustomRecipe(input: CustomRecipeInput, catalogIds: readonly string[]): { ok: true; preset: Record<string, string | number>; id: string; title: string; files: CustomFileInput[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const id = input.id.trim();
  const title = input.title.trim();
  if (!ID_RE.test(id)) errors.push('The name id must start with a letter or number and use only lowercase letters, numbers, dots, underscores, and hyphens.');
  if (catalogIds.some((existing) => existing === id)) errors.push(`A built-in recipe already uses '${id}'.`);
  if (!title) errors.push('Give the model a name.');
  if (title.length > 80) errors.push('The name must be 80 characters or fewer.');

  const files = Array.isArray(input.files) ? input.files : [];
  const counts: Record<FileRole, number> = { model: 0, mmproj: 0, draft: 0 };
  const cleaned: CustomFileInput[] = [];
  for (const file of files) {
    if (!ROLES.includes(file.role)) {
      errors.push(`Unknown file role '${String(file.role)}'.`);
      continue;
    }
    counts[file.role] += 1;
    const absolutePath = String(file.absolutePath ?? '').trim();
    if (!absolutePath || !isAbsolutePath(absolutePath)) errors.push(`Choose a full path for the ${file.role} file.`);
    else if (!absolutePath.toLowerCase().endsWith('.gguf')) errors.push(`The ${file.role} file must be a .gguf file.`);
    else if (recipePathForbidden(absolutePath)) errors.push(`The ${file.role} file path is not allowed.`);
    cleaned.push({ role: file.role, absolutePath });
  }
  if (counts.model !== 1) errors.push('Choose one model file.');
  if (counts.mmproj > 1) errors.push('Choose at most one projector file.');
  if (counts.draft > 1) errors.push('Choose at most one draft file.');

  const preset: Record<string, string | number> = {};
  const source = input.preset ?? {};
  for (const key of Object.keys(source)) {
    const checked = checkPresetValue(key, source[key]);
    if (!checked.ok) errors.push(checked.error);
    else preset[key] = checked.value;
  }
  for (const key of presetKeys()) {
    if (preset[key] === undefined) errors.push(`Missing setting ${key}.`);
  }
  const spec = preset['spec-type'];
  if (typeof spec === 'string' && specTypeNeedsDraft(spec) && counts.draft !== 1) {
    errors.push(`Drafting '${spec}' needs a draft file.`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, preset, id, title, files: cleaned };
}

export function saveAsFor(id: string, absolutePath: string, taken: ReadonlySet<string>): string {
  const base = baseName(absolutePath);
  if (!taken.has(base.toLowerCase())) return base;
  let name = `${id}--${base}`;
  let n = 2;
  while (taken.has(name.toLowerCase())) {
    name = `${id}--${n}--${base}`;
    n += 1;
  }
  return name;
}

export function assembleCustomRecipe(input: {
  id: string;
  title: string;
  preset: Record<string, string | number>;
  files: { role: FileRole; absolutePath: string; size: number; sha256: string; saveAs: string }[];
}): StoredCustomRecipe {
  const ctx = Number(input.preset['ctx-size']);
  const vision = input.files.some((file) => file.role === 'mmproj');
  return {
    id: input.id,
    title: input.title,
    summary: CUSTOM_SUMMARY,
    memoryGB: 0,
    custom: true,
    files: input.files.map((file) => ({
      role: file.role,
      absolutePath: file.absolutePath,
      saveAs: file.saveAs,
      size: file.size,
      sha256: file.sha256.toLowerCase(),
      repo: '',
      path: '',
    })),
    preset: input.preset,
    copilot: { name: input.title, vision, maxPromptTokens: Number.isFinite(ctx) ? ctx : 8192 },
  };
}

export function parseCustomDocument(raw: unknown): { recipes: StoredCustomRecipe[]; error: string | null } {
  if (raw === null || raw === undefined || raw === '') return { recipes: [], error: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { recipes: [], error: 'config/custom-recipes.json must be a JSON object.' };
  const recipes = (raw as { recipes?: unknown }).recipes;
  if (recipes === undefined) return { recipes: [], error: null };
  if (!Array.isArray(recipes)) return { recipes: [], error: 'config/custom-recipes.json recipes must be a list.' };
  const out: StoredCustomRecipe[] = [];
  for (const entry of recipes) {
    if (!entry || typeof entry !== 'object') continue;
    const recipe = entry as Partial<StoredCustomRecipe>;
    if (typeof recipe.id !== 'string' || typeof recipe.title !== 'string' || !Array.isArray(recipe.files)) continue;
    out.push(recipe as StoredCustomRecipe);
  }
  return { recipes: out, error: null };
}

export function upsertCustomRecipe(recipes: StoredCustomRecipe[], next: StoredCustomRecipe): StoredCustomRecipe[] {
  const rest = recipes.filter((recipe) => recipe.id !== next.id);
  return [...rest, next];
}

export function removeCustomRecipe(recipes: StoredCustomRecipe[], id: string): StoredCustomRecipe[] {
  return recipes.filter((recipe) => recipe.id !== id);
}

export interface KnownRecipeFile {
  recipeId: string;
  recipeTitle: string;
  custom: boolean;
  role: string;
  absolutePath: string;
  saveAs: string;
  size: number;
  sha256: string;
  repo: string;
}

export interface DeletePath {
  absolutePath: string;
  kind: 'file' | 'part';
}

export interface DeletePlan {
  remove: DeletePath[];
  keep: { absolutePath: string; reason: string }[];
  recipesStopped: { id: string; title: string }[];
}

function uniqueRecipes(files: KnownRecipeFile[]): { id: string; title: string }[] {
  const seen = new Set<string>();
  const out: { id: string; title: string }[] = [];
  for (const file of files) {
    if (seen.has(file.recipeId)) continue;
    seen.add(file.recipeId);
    out.push({ id: file.recipeId, title: file.recipeTitle });
  }
  return out;
}

export function planFileDelete(targetPath: string, known: KnownRecipeFile[], partExists: boolean): DeletePlan | { error: string } {
  const hits = known.filter((file) => samePath(file.absolutePath, targetPath));
  if (!hits.length) return { error: 'That file is not in the library.' };
  const remove: DeletePath[] = [{ absolutePath: hits[0].absolutePath, kind: 'file' }];
  if (partExists) remove.push({ absolutePath: `${hits[0].absolutePath}.part`, kind: 'part' });
  return { remove, keep: [], recipesStopped: uniqueRecipes(hits) };
}

export function planRecipeDelete(recipeId: string, known: KnownRecipeFile[], partPaths: readonly string[]): DeletePlan | { error: string } {
  const mine = known.filter((file) => file.recipeId === recipeId);
  if (!mine.length) return { error: 'That custom recipe is not in the library.' };
  const remove: DeletePath[] = [];
  const keep: { absolutePath: string; reason: string }[] = [];
  const stopped = uniqueRecipes(mine);
  for (const file of mine) {
    const others = known.filter((item) => item.recipeId !== recipeId && samePath(item.absolutePath, file.absolutePath));
    if (others.length) {
      const names = others.map((item) => item.recipeTitle).join(', ');
      keep.push({ absolutePath: file.absolutePath, reason: `Still used by ${names}.` });
      continue;
    }
    remove.push({ absolutePath: file.absolutePath, kind: 'file' });
    if (partPaths.some((part) => samePath(part, `${file.absolutePath}.part`))) {
      remove.push({ absolutePath: `${file.absolutePath}.part`, kind: 'part' });
    }
  }
  return { remove, keep, recipesStopped: stopped };
}

export interface DirEntry { name: string; absolutePath: string; size: number }

export interface VerifyRecord { at: string; ok: boolean; size: number; sha256: string }

export interface LibraryFileRow {
  name: string;
  absolutePath: string;
  size: number;
  inModelsFolder: boolean;
  recipes: { id: string; title: string; role: string }[];
  lastVerifiedAt: string | null;
  lastVerifiedOk: boolean | null;
  repairRecipeId: string | null;
  expected: { size: number; sha256: string } | { conflict: true } | null;
}

export interface LibrarySnapshot {
  modelsDir: string;
  folderMissing: boolean;
  files: LibraryFileRow[];
  totalBytes: number;
  outsideBytes: number;
  freeBytes: number | null;
}

function expectedOf(matches: KnownRecipeFile[]): LibraryFileRow['expected'] {
  const withHash = matches.filter((file) => file.sha256 && file.size > 0);
  if (!withHash.length) return null;
  const first = withHash[0];
  const conflict = withHash.some((file) => file.size !== first.size || file.sha256.toLowerCase() !== first.sha256.toLowerCase());
  if (conflict) return { conflict: true };
  return { size: first.size, sha256: first.sha256.toLowerCase() };
}

export function describeLibrary(input: {
  modelsDir: string;
  folderMissing: boolean;
  entries: DirEntry[];
  /** Imported files that live outside the models folder. `size` is the size on disk, or 0 when the file is gone. */
  outside: { absolutePath: string; size: number }[];
  known: KnownRecipeFile[];
  verified: Record<string, VerifyRecord>;
  freeBytes: number | null;
}): LibrarySnapshot {
  const rows = new Map<string, LibraryFileRow>();
  const add = (absolutePath: string, size: number, inModelsFolder: boolean) => {
    const key = normalizePath(absolutePath);
    if (rows.has(key)) return;
    const matches = input.known.filter((file) => samePath(file.absolutePath, absolutePath));
    const verify = input.verified[key] ?? null;
    const repair = matches.find((file) => !file.custom && file.repo);
    rows.set(key, {
      name: baseName(absolutePath),
      absolutePath,
      size,
      inModelsFolder,
      recipes: matches.map((file) => ({ id: file.recipeId, title: file.recipeTitle, role: file.role })),
      lastVerifiedAt: verify?.at ?? null,
      lastVerifiedOk: verify ? verify.ok : null,
      repairRecipeId: repair?.recipeId ?? null,
      expected: expectedOf(matches),
    });
  };
  for (const entry of input.entries) add(entry.absolutePath, entry.size, true);
  for (const file of input.outside) add(file.absolutePath, file.size, false);
  // A partial download sits beside the real name. Offer repair when a catalog recipe owns that name.
  for (const row of rows.values()) {
    if (row.repairRecipeId || !row.name.toLowerCase().endsWith('.part')) continue;
    const stem = row.name.slice(0, -'.part'.length);
    const owner = input.known.find((file) => !file.custom && file.repo && file.saveAs.toLowerCase() === stem.toLowerCase());
    if (owner) row.repairRecipeId = owner.recipeId;
  }
  const files = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
  const totalBytes = input.entries.reduce((sum, entry) => sum + entry.size, 0);
  const outsideBytes = files.filter((file) => !file.inModelsFolder).reduce((sum, file) => sum + file.size, 0);
  return {
    modelsDir: input.modelsDir,
    folderMissing: input.folderMissing,
    files,
    totalBytes,
    outsideBytes,
    freeBytes: input.freeBytes,
  };
}

export interface ShellRecipe {
  id: string;
  title: string;
  summary: string;
  memoryGB: number;
  files: { role: string; repo: string; path: string; saveAs: string; size: number; sha256: string }[];
  copilot: { name: string; vision: boolean; maxPromptTokens: number };
}

/** Ready custom recipes for Chat. A recipe is ready only when every file exists and matches its stored size. */
export function chatRecipes(recipes: StoredCustomRecipe[], present: { absolutePath: string; size: number }[]): ShellRecipe[] {
  return recipes.filter((recipe) => recipe.files.every((file) => present.some((item) => samePath(item.absolutePath, file.absolutePath) && item.size === file.size))).map((recipe) => ({
    id: recipe.id,
    title: recipe.title,
    summary: recipe.summary,
    memoryGB: recipe.memoryGB,
    files: recipe.files.map((file) => ({ role: file.role, repo: file.repo, path: file.absolutePath, saveAs: file.saveAs, size: file.size, sha256: file.sha256 })),
    copilot: recipe.copilot,
  }));
}

/** The builder CLI can limit `gates` to the files check only when its help says so. Otherwise return null. */
export function filesOnlyGateArgs(help: string, recipeId: string): string[] | null {
  const text = help.toLowerCase();
  if (!text.includes('files') || !recipeId) return null;
  if (/--only\b/.test(text)) return ['gates', '--recipe', recipeId, '--only', 'files'];
  if (/--gates\b/.test(text)) return ['gates', '--recipe', recipeId, '--gates', 'files'];
  return null;
}

export function formatBytes(n: number | null): string {
  if (n === null || !Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return `${Math.round(n)} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(1)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}
