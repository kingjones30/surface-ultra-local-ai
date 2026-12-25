import { navCopy } from '../../copy/nav';
import { Home } from './Home';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function HomeFeature() {
  const shell = useShell();
  return <Home settings={shell.settings} downloaded={shell.downloaded} customRecipes={shell.customRecipes} run={shell.run} go={shell.go} busy={shell.busy} />;
}

export const feature: FeatureModule = {
  id: 'home',
  title: navCopy.home,
  icon: 'home',
  group: 'workspace',
  component: HomeFeature,
  order: 10,
};
