import { describe, expect, it } from 'vitest';
import { buildPaletteItems, rankPalette, type PaletteItem } from '../electron/features/palette/rank';

const features = [
  { id: 'home', title: 'Home', group: 'use' },
  { id: 'models', title: 'Models', group: 'use' },
  { id: 'library', title: 'Library', group: 'manage' },
  { id: 'palette', title: 'Command palette', group: 'use', nav: false },
  { id: 'copilot-center', title: 'Copilot Center', group: 'build' },
];

const actions = [
  { id: 'start-router', title: 'Start the router', hint: 'Router' },
  { id: 'doctor', title: 'Run Doctor', hint: 'Check this PC' },
];

describe('palette ranking', () => {
  const items = buildPaletteItems(features, actions);

  it('hides overlay-only features and keeps the registry order for an empty query', () => {
    expect(items.map((item) => item.id)).toEqual(['home', 'models', 'library', 'copilot-center', 'start-router', 'doctor']);
    expect(items.find((item) => item.id === 'library')?.hint).toBe('Manage');
    expect(rankPalette('   ', items).map((item) => item.id)).toEqual(items.map((item) => item.id));
  });

  it('requires every word and ranks a title match ahead of a stronger hint-only match', () => {
    const ranked = rankPalette('library', items);
    expect(ranked[0].id).toBe('library');
    const extra: PaletteItem[] = [
      { id: 'title', title: 'Library', hint: 'notes', kind: 'feature' },
      { id: 'hint', title: 'Notes', hint: 'Library', kind: 'feature' },
      { id: 'weak', title: 'xlibrary', hint: 'other', kind: 'feature' },
    ];
    expect(rankPalette('library', extra).map((item) => item.id)).toEqual(['title', 'hint', 'weak']);
    expect(rankPalette('home router', items).map((item) => item.id)).toEqual([]);
    expect(rankPalette('start router', items).map((item) => item.id)).toEqual(['start-router']);
  });

  it('keeps the original order when scores tie', () => {
    const tied: PaletteItem[] = [
      { id: 'a', title: 'Models', hint: 'Use', kind: 'feature' },
      { id: 'b', title: 'Models', hint: 'Use', kind: 'feature' },
    ];
    expect(rankPalette('models', tied).map((item) => item.id)).toEqual(['a', 'b']);
  });
});
