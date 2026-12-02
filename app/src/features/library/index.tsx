import { Library } from './Library';
import { libraryCopy } from './copy';
import type { FeatureModule } from '../types';

export const feature: FeatureModule = {
  id: 'library',
  title: libraryCopy.title,
  icon: 'disk',
  group: 'system',
  component: Library,
  order: 20,
};
