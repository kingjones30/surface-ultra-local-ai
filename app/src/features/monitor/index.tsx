import { Monitor } from './Monitor';
import { monitorCopy } from './copy';
import type { FeatureModule } from '../types';

export function MonitorFeature() {
  return <Monitor />;
}

export const feature: FeatureModule = {
  id: 'monitor',
  title: monitorCopy.title,
  icon: 'activity',
  group: 'system',
  component: MonitorFeature,
  order: 10,
};
