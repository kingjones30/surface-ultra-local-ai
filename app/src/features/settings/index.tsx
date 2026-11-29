import { navCopy } from '../../copy/nav';
import { SettingsPage } from './SettingsPage';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function SettingsFeature() {
  const shell = useShell();
  return <SettingsPage settings={shell.settings} setSettings={shell.setSettings} brand={shell.brand} />;
}

export const feature: FeatureModule = {
  id: 'settings',
  title: navCopy.settings,
  icon: 'settings',
  group: 'manage',
  component: SettingsFeature,
  order: 10,
};
