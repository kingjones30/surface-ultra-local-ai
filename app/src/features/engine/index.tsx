import { navCopy } from '../../copy/nav';
import { Engine } from './Engine';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function EngineFeature() {
  const shell = useShell();
  return <Engine brand={shell.brand} run={shell.run} go={() => shell.go('models')} />;
}

export const feature: FeatureModule = {
  id: 'engine',
  title: navCopy.engine,
  icon: 'engine',
  group: 'start',
  component: EngineFeature,
  order: 40,
};
