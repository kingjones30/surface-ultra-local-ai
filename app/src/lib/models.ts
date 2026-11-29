import type { Recipe } from '../bridge';

/** Colour per model family — derived from the recipe family only, no new data. */
const FAMILY_GRADIENTS: Record<string, [string, string]> = {
  'qwen3.8-27b': ['#7c5cff', '#00c2ff'],
  'nemotron-3.5-lightning': ['#00c2a8', '#7c5cff'],
  'muse-glimmer-30b': ['#ff5ca8', '#7c5cff'],
  'inkling-2-mini': ['#ff9f43', '#ff5ca8'],
  'minicpm-v-4.7': ['#00c2ff', '#3ddc97'],
};
export function familyGradient(recipe: Recipe): [string, string] {
  return FAMILY_GRADIENTS[(recipe as Recipe & { family?: string }).family ?? ''] ?? ['#7c5cff', '#00c2ff'];
}
export function recipePagePath(recipe: Recipe): string {
  const family = (recipe as Recipe & { family?: string }).family ?? recipe.id;
  return `docs/recipes/${family}.md`;
}
/** External recipe-page link, only when brand.json holds a real repo URL. */
export function recipePageUrl(recipe: Recipe, repoUrl: string): string | null {
  const base = (repoUrl || '').replace(/\/+$/, '');
  if (!base || base === 'https://github.com') return null;
  return `${base}/blob/main/${recipePagePath(recipe)}`;
}
