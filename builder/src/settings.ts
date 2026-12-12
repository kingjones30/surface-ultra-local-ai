// Settings shared by every builder lane: the same rules as scripts/common.ps1 (config/settings.example.json, then
// config/settings.json, then SURFACE_ULTRA_<NAME> environment variables), plus repo paths and the recipe catalog.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RecipeId } from './types.js';

export interface Settings {
  repoRoot: string;
  modelsDir: string;
  llamaServer: string;
  routerPort: number;
  listenAddress: string;
  servicesDir: string;
  servicesPort: number;
  configDir: string;
  catalogPath: string;
  overridesPath: string;   // config/overrides.json: per-recipe preset changes made through set_preset_value
  stateDir: string;        // builder/state: journal, hash cache, reports, logs
  routerBase: string;      // http://127.0.0.1:<port>
}

const expand = (p: string) => p.replace(/%([^%]+)%/g, (_, n) => process.env[n] ?? `%${n}%`);
const abs = (p: string, base: string) => (path.isAbsolute(expand(p)) ? expand(p) : path.join(base, expand(p)));

export function repoRoot(): string {
  if (process.env.SURFACE_ULTRA_REPO) return process.env.SURFACE_ULTRA_REPO;
  // builder/dist/settings.js or builder/src/settings.ts -> repo root is two levels up
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/**
 * The recipe list to use, the same rule as Get-CatalogPath in scripts/common.ps1: config/live-catalog.json when the app
 * has saved one (a newer catalog from the project's main branch, so a recipe whose files moved is fixed without a
 * reinstall), else recipes/catalog.json.
 */
/** The live copy wins only when it still has the shape every reader needs: recipes with ids, each with files
 * that name a download size and a SHA-256. A corrupt copy falls back to the bundled list instead of failing later
 * steps with a cryptic error (same rule as Get-CatalogPath in scripts/common.ps1). */
function catalogShapeOk(doc: unknown): boolean {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const recipes = (doc as { recipes?: unknown }).recipes;
  if (!Array.isArray(recipes) || recipes.length === 0) return false;
  return recipes.every((recipe) => {
    if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) return false;
    const entry = recipe as { id?: unknown; files?: unknown };
    if (typeof entry.id !== 'string' || !entry.id) return false;
    if (!Array.isArray(entry.files) || entry.files.length === 0) return false;
    return entry.files.every((file) => {
      if (!file || typeof file !== 'object' || Array.isArray(file)) return false;
      const item = file as { saveAs?: unknown; size?: unknown; sha256?: unknown };
      return typeof item.saveAs === 'string' && !!item.saveAs
        && typeof item.size === 'number' && item.size > 0
        && typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(item.sha256);
    });
  });
}

export function catalogPathFor(root: string): string {
  const live = path.join(root, 'config', 'live-catalog.json');
  try {
    const doc = JSON.parse(fs.readFileSync(live, 'utf8').replace(/^﻿/, '')) as unknown;
    if (catalogShapeOk(doc)) return live;
  } catch { /* none, unreadable, or broken: the bundled list */ }
  return path.join(root, 'recipes', 'catalog.json');
}

/** A bad value in config/settings.json (or its SURFACE_ULTRA_<NAME> override) falls back to the default with a warning naming it, instead of failing later with a confusing fetch error. */
function warnBad(name: string, value: unknown, fallback: unknown): void {
  console.warn(`[surface-ultra] ${name} '${String(value)}' is not valid, so ${String(fallback)} is used.`);
}

export function loadSettings(): Settings {
  const root = repoRoot();
  const values: Record<string, string | number> = {
    ModelsDir: '%USERPROFILE%\\models\\surface-ultra',
    LlamaServer: 'bin\\llama.cpp\\llama-server.exe',
    RouterPort: 9930,
    ListenAddress: '127.0.0.1',
    ServicesDir: '%USERPROFILE%\\models\\surface-ultra\\services',
    ServicesPort: 9940,
  };
  for (const name of ['settings.example.json', 'settings.json']) {
    const f = path.join(root, 'config', name);
    if (fs.existsSync(f)) {
      const json = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
      for (const k of Object.keys(values)) if (json[k] !== undefined && json[k] !== '') values[k] = json[k];
    }
  }
  for (const k of Object.keys(values)) {
    const env = process.env[`SURFACE_ULTRA_${k.toUpperCase()}`];
    if (env && env.trim()) values[k] = env;
  }
  const listenRaw = String(values.ListenAddress);
  const listen = listenRaw.trim() ? listenRaw : '127.0.0.1';
  if (!listenRaw.trim()) warnBad('ListenAddress', values.ListenAddress, listen);
  let port = Number(values.RouterPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { warnBad('RouterPort', values.RouterPort, 9930); port = 9930; }
  let servicesPort = Number(values.ServicesPort);
  if (!Number.isInteger(servicesPort) || servicesPort < 1 || servicesPort > 65535) { warnBad('ServicesPort', values.ServicesPort, 9940); servicesPort = 9940; }
  return {
    repoRoot: root,
    modelsDir: abs(String(values.ModelsDir), root),
    llamaServer: abs(String(values.LlamaServer), root),
    routerPort: port,
    listenAddress: listen,
    servicesDir: abs(String(values.ServicesDir), root),
    servicesPort,
    configDir: path.join(root, 'config'),
    catalogPath: catalogPathFor(root),
    overridesPath: path.join(root, 'config', 'overrides.json'),
    stateDir: process.env.SURFACE_ULTRA_BUILDER_STATE || path.join(root, 'builder', 'state'),
    routerBase: `http://${listen === '0.0.0.0' ? '127.0.0.1' : listen}:${port}`,
  };
}

/** 'part' is a further file of a split model (name-00002-of-0000N.gguf): downloaded and checked, never passed to the
 * router, because llama.cpp opens the other parts itself from next to the first one. */
export interface CatalogFile { role: 'model' | 'mmproj' | 'draft' | 'part'; repo: string; path: string; saveAs: string; size: number; sha256: string }
/** Measured builder quality, filled from live `builder-eval` runs only. Never guessed. */
export interface BuilderScore { score: string; measuredAt?: string; engine?: string }
export interface BuilderRecord { guided?: BuilderScore; agent?: BuilderScore; minCtx?: number }
export interface CatalogRecipe {
  id: RecipeId; title: string; family: string; summary: string; highlight?: string; memoryGB: number;
  /** Optional thinking capability, measured per recipe: toggle false always thinks; off says how the card turns it off.
   * zeroLimit false = a zero thinking limit breaks or does nothing, so no zero limit is ever written (absent means true). */
  thinking?: { toggle: boolean; efforts?: string[]; off?: 'switch' | 'budget'; zeroLimit?: boolean };
  files: CatalogFile[]; preset: Record<string, string | number | boolean>;
  copilot: { name: string; vision: boolean; maxPromptTokens: number };
  builder?: BuilderRecord;
}
export interface Catalog { defaults: Record<string, string | number | boolean>; recipes: CatalogRecipe[] }

export function loadCatalog(s: Settings = loadSettings()): Catalog {
  return JSON.parse(fs.readFileSync(s.catalogPath, 'utf8').replace(/^﻿/, ''));
}

export function getRecipe(id: RecipeId, s: Settings = loadSettings()): CatalogRecipe {
  const r = loadCatalog(s).recipes.find((x) => x.id === id);
  // Name the list that was actually searched: with a live pin active it is config/live-catalog.json, not the bundled one.
  if (!r) throw new Error(`No recipe named '${id}' in ${s.catalogPath.endsWith('live-catalog.json') ? 'config/live-catalog.json' : 'recipes/catalog.json'}`);
  return r;
}

export function recipeFilePath(s: Settings, f: CatalogFile): string {
  return path.join(s.modelsDir, f.saveAs);
}
