import type { ReactElement } from 'react';
import type { IconName } from '../components/Icon';
import type { Page } from '../types';

export type FeatureGroup = 'setup' | 'workspace' | 'build' | 'system';

export interface FeatureModule {
  id: Page;
  title: string;
  icon: IconName;
  group: FeatureGroup;
  component: () => ReactElement;
  order: number;
  /** When false, the feature is not a sidebar page. Overlay-only features set this. */
  nav?: boolean;
  /** Drawn on every page. The shell had no overlay slot; this is that hook. */
  overlay?: () => ReactElement | null;
}
