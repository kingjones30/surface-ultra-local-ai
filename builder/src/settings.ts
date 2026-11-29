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
  const listen = String(values.ListenAddress);
  const port = Number(values.RouterPort);
  return {
    repoRoot: root,
    modelsDir: abs(String(values.ModelsDir), root),
    llamaServer: abs(String(values.LlamaServer), root),
    routerPort: port,
    listenAddress: listen,
    servicesDir: abs(String(values.ServicesDir), root),
    servicesPort: Number(values.ServicesPort),
    configDir: path.join(root, 'config'),
    catalogPath: path.join(root, 'recipes', 'catalog.json'),
    overridesPath: path.join(root, 'config', 'overrides.json'),
    stateDir: process.env.SURFACE_ULTRA_BUILDER_STATE || path.join(root, 'builder', 'state'),
    routerBase: `http://${listen === '0.0.0.0' ? '127.0.0.1' : listen}:${port}`,
  };
}

export interface CatalogFile { role: 'model' | 'mmproj' | 'draft'; repo: string; path: string; saveAs: string; size: number; sha256: string }
export interface CatalogRecipe {
  id: RecipeId; title: string; family: string; summary: string; highlight?: string; memoryGB: number;
  files: CatalogFile[]; preset: Record<string, string | number | boolean>;
  copilot: { name: string; vision: boolean; maxPromptTokens: number };
}
export interface Catalog { defaults: Record<string, string | number | boolean>; recipes: CatalogRecipe[] }

export function loadCatalog(s: Settings = loadSettings()): Catalog {
  return JSON.parse(fs.readFileSync(s.catalogPath, 'utf8').replace(/^﻿/, ''));
}

export function getRecipe(id: RecipeId, s: Settings = loadSettings()): CatalogRecipe {
  const r = loadCatalog(s).recipes.find((x) => x.id === id);
  if (!r) throw new Error(`No recipe named '${id}' in recipes/catalog.json`);
  return r;
}

export function recipeFilePath(s: Settings, f: CatalogFile): string {
  return path.join(s.modelsDir, f.saveAs);
}
