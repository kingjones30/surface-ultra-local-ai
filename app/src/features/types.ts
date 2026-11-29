import type { ReactElement } from 'react';
import type { IconName } from '../components/Icon';
import type { Page } from '../types';

export type FeatureGroup = 'start' | 'use' | 'build' | 'manage';

export interface FeatureModule {
  id: Page;
  title: string;
  icon: IconName;
  group: FeatureGroup;
  component: () => ReactElement;
  order: number;
}
