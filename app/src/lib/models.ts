import type { Recipe } from '../bridge';
import { externalOpenAllowed } from '../../electron/linkPolicy';
import { familyGradients, palette } from '../theme/tokens';

/** Colour per model family — derived from the recipe family only, no new data. */
export function familyGradient(recipe: Recipe): [string, string] {
  return familyGradients[(recipe as Recipe & { family?: string }).family ?? ''] ?? [palette.primary, palette.secondary];
}
/**
 * Splits a recipe's measured highlight ("code edit 153.4 tok/s", "short chat 46-52 tok/s") into the number and what
 * it measures, for the card's headline metric. Anything else comes back whole as the label.
 */
export function speedOf(recipe: Recipe): { value: string | null; label: string } {
  const text = (recipe.highlight ?? '').trim();
  const m = /^(.*?)\s*([\d.]+(?:\s*[-–]\s*[\d.]+)?)\s*tok\/s$/i.exec(text);
  if (!m) return { value: null, label: text };
  return { value: m[2].replace(/\s+/g, ''), label: m[1].trim() };
}

/** Short tags a card shows: vision, and the reasoning mode its id names. */
export function tagsOf(recipe: Recipe): string[] {
  const tags: string[] = [];
  if (recipe.copilot.vision) tags.push('Vision');
  if (/-thinking$/.test(recipe.id)) tags.push('Thinking');
  else if (/-lossless$/.test(recipe.id)) tags.push('Lossless');
  else if (/-fast$/.test(recipe.id)) tags.push('Fast');
  return tags;
}

/** Two-letter monogram for the model tile. */
export function monogramOf(recipe: Recipe): string {
  const words = recipe.title.replace(/[^A-Za-z0-9 .-]/g, ' ').split(/[\s-]+/).filter(Boolean);
  const first = words[0]?.[0] ?? '?';
  const second = words.find((w, i) => i > 0 && /[A-Za-z0-9]/.test(w[0]))?.[0] ?? '';
  return (first + second).toUpperCase();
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
