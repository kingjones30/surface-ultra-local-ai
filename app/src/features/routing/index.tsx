import { Router } from './Router';
import { routingCopy } from './copy';
import type { FeatureModule } from '../types';

export const feature: FeatureModule = {
  id: 'routing',
  title: routingCopy.title,
  icon: 'route',
  group: 'workspace',
  component: Router,
  order: 25,
};
