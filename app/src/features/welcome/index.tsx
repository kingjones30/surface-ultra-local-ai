import { navCopy } from '../../copy/nav';
import { Welcome } from './Welcome';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function WelcomeFeature() {
  const shell = useShell();
  return <Welcome brand={shell.brand} go={() => shell.go('check')} guide={shell.openGuide} />;
}

export const feature: FeatureModule = {
  id: 'welcome',
  title: navCopy.welcome,
  icon: 'welcome',
  group: 'start',
  component: WelcomeFeature,
  order: 10,
};
