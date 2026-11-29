import { TourOverlay, TourPage } from './Tour';
import { tourCopy } from './copy';
import type { FeatureModule } from '../types';

export const feature: FeatureModule = {
  id: 'tour',
  title: tourCopy.title,
  icon: 'guide',
  group: 'start',
  component: TourPage,
  order: 90,
  nav: false,
  overlay: TourOverlay,
};
