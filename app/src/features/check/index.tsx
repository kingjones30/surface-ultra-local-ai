import { navCopy } from '../../copy/nav';
import { Check } from './Check';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function CheckFeature() {
  const shell = useShell();
  return <Check go={() => shell.go('essentials')} onChecked={shell.onChecked} />;
}

export const feature: FeatureModule = {
  id: 'check',
  title: navCopy.check,
  icon: 'check',
  group: 'setup',
  component: CheckFeature,
  order: 20,
};
