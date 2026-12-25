import { navCopy } from '../../copy/nav';
import { Essentials } from './Essentials';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function EssentialsFeature() {
  const shell = useShell();
  return <Essentials run={shell.run} busy={shell.busy} go={() => shell.go('engine')} onInstalled={() => { void shell.refreshSetup(); }} />;
}

export const feature: FeatureModule = {
  id: 'essentials',
  title: navCopy.essentials,
  icon: 'essentials',
  group: 'setup',
  component: EssentialsFeature,
  order: 30,
};
