import { PaletteOverlay, PalettePage } from './Palette';
import { paletteCopy } from './copy';
import type { FeatureModule } from '../types';

export const feature: FeatureModule = {
  id: 'palette',
  title: paletteCopy.title,
  icon: 'search',
  group: 'system',
  component: PalettePage,
  order: 90,
  nav: false,
  overlay: PaletteOverlay,
};
