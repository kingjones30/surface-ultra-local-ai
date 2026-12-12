import { navCopy } from '../../copy/nav';
import { BuildWithCopilot } from './Build';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function BuildFeature() {
  const shell = useShell();
  return <BuildWithCopilot recipes={shell.recipes} downloaded={shell.downloaded} />;
}

export const feature: FeatureModule = {
  id: 'build',
  title: navCopy.build,
  icon: 'wand',
  group: 'build',
  component: BuildFeature,
  order: 10,
};
