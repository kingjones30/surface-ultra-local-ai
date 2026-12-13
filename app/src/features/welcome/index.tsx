import { navCopy } from '../../copy/nav';
import { Welcome } from './Welcome';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function WelcomeFeature() {
  const shell = useShell();
  return (
    <Welcome
      brand={shell.brand} go={shell.go} guide={shell.openGuide} done={shell.stepDone}
      local={{
        recipes: shell.recipes, downloaded: shell.downloaded, progress: shell.progress, fileState: shell.fileState,
        refreshFiles: shell.refreshFiles, refreshSetup: shell.refreshSetup, run: shell.run,
      }}
    />
  );
}

export const feature: FeatureModule = {
  id: 'welcome',
  title: navCopy.welcome,
  icon: 'welcome',
  group: 'setup',
  component: WelcomeFeature,
  order: 10,
};
