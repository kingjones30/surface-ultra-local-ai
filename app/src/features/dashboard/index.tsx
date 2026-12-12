import { Dashboard } from './Dashboard';
import { dashboardCopy } from '../../copy/dashboard';
import type { FeatureModule } from '../types';

export function DashboardFeature() {
  return <Dashboard />;
}

export const feature: FeatureModule = {
  id: 'dashboard',
  title: dashboardCopy.title,
  icon: 'gauge',
  group: 'system',
  component: DashboardFeature,
  order: 5,
};
