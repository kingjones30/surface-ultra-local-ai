import { BenchLab } from './Bench';
import { benchCopy } from './copy';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function BenchFeature() {
  const shell = useShell();
  return <BenchLab recipes={shell.recipes} />;
}

export const feature: FeatureModule = {
  id: 'bench',
  title: benchCopy.title,
  icon: 'flask',
  group: 'build',
  component: BenchFeature,
  order: 20,
};
