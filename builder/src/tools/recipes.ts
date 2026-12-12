import fs from 'node:fs';
import { getRecipe, loadCatalog, loadSettings, recipeFilePath } from '../settings.js';
import { runRepoScript, scriptDetail } from './run-script.js';

export function listRecipes(): { id: string; title: string; memoryGB: number; filesPresent: boolean }[] {
  const settings = loadSettings();
  return loadCatalog(settings).recipes.map((recipe) => ({
    id: recipe.id,
    title: recipe.title,
    memoryGB: recipe.memoryGB,
    filesPresent: recipe.files.every((file) => {
      // A merely-existing file is not ready: a partial copy or a replaced file has a different size.
      try {
        return fs.statSync(recipeFilePath(settings, file)).size === file.size;
      } catch {
        return false;
      }
    }),
  }));
}

export async function downloadRecipe(recipe: string): Promise<{ ok: boolean; detail: string }> {
  getRecipe(recipe, loadSettings());
  const result = await runRepoScript('Get-Model.ps1', ['-Recipe', recipe]);
  const ok = result.code === 0 && !result.timedOut;
  return { ok, detail: scriptDetail(result, ok ? 'Download finished.' : 'Get-Model.ps1 failed.') };
}
