// Fuzzy ranking for the command palette. No I/O.

export interface PaletteItem {
  id: string;
  title: string;
  hint: string;
  kind: 'feature' | 'action';
}

export interface PaletteFeature {
  id: string;
  title: string;
  group: string;
  nav?: boolean;
}

export interface PaletteAction {
  id: string;
  title: string;
  hint: string;
}

const GROUP_HINT: Record<string, string> = {
  start: 'Get started',
  use: 'Use',
  build: 'Build',
  manage: 'Manage',
};

export function buildPaletteItems(features: PaletteFeature[], actions: PaletteAction[]): PaletteItem[] {
  const pages = features.filter((feature) => feature.nav !== false).map((feature) => ({
    id: feature.id,
    title: feature.title,
    hint: GROUP_HINT[feature.group] ?? feature.group,
    kind: 'feature' as const,
  }));
  const extras = actions.map((action) => ({ ...action, kind: 'action' as const }));
  return [...pages, ...extras];
}

function fieldScore(token: string, text: string): number | null {
  const q = token.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 800;
  const at = t.indexOf(q);
  if (at >= 0) return 600 - Math.min(at, 200);
  let qi = 0;
  let gaps = 0;
  let first = -1;
  for (let i = 0; i < t.length && qi < q.length; i += 1) {
    if (t[i] === q[qi]) {
      if (first < 0) first = i;
      qi += 1;
    } else if (qi > 0) gaps += 1;
  }
  if (qi < q.length) return null;
  return 200 - Math.min(first, 100) - Math.min(gaps, 80);
}

function itemScore(tokens: string[], item: PaletteItem): number | null {
  let total = 0;
  for (const token of tokens) {
    const title = fieldScore(token, item.title);
    const hint = fieldScore(token, item.hint);
    const best = title === null ? hint : hint === null ? title : Math.max(title + 50, hint);
    if (best === null) return null;
    total += title !== null ? title + 50 : best;
  }
  return total;
}

/** Empty query keeps the registry order, then actions. Otherwise higher scores come first, ties keep that order. */
export function rankPalette(query: string, items: PaletteItem[]): PaletteItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return items.slice();
  const ranked: { item: PaletteItem; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const score = itemScore(tokens, item);
    if (score !== null) ranked.push({ item, score, index });
  });
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked.map((row) => row.item);
}
