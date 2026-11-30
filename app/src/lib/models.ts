import type { Recipe } from '../bridge';
import { externalOpenAllowed } from '../../electron/linkPolicy';
import { familyGradients, palette } from '../theme/tokens';

/** Colour per model family — derived from the recipe family only, no new data. */
export function familyGradient(recipe: Recipe): [string, string] {
  return familyGradients[(recipe as Recipe & { family?: string }).family ?? ''] ?? [palette.primary, palette.secondary];
}
export function recipePagePath(recipe: Recipe): string {
  const family = (recipe as Recipe & { family?: string }).family ?? recipe.id;
  return `docs/recipes/${family}.md`;
}
/** External recipe-page link, only when brand.json holds a real repo URL. */
export function recipePageUrl(recipe: Recipe, repoUrl: string): string | null {
  const base = (repoUrl || '').replace(/\/+$/, '');
  if (!base || base === 'https://github.com') return null;
  const url = `${base}/blob/main/${recipePagePath(recipe)}`;
  return externalOpenAllowed(url) ? url : null;
}
