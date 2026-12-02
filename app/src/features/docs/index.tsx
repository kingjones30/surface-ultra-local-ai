import { docsCopy } from './copy';
import { Docs } from './Docs';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function DocsFeature() {
  const shell = useShell();
  return <Docs run={shell.run} settings={shell.settings} downloaded={shell.downloaded} go={shell.go} />;
}

export const feature: FeatureModule = {
  id: 'docs',
  title: docsCopy.title,
  icon: 'fileSearch',
  group: 'workspace',
  component: DocsFeature,
  order: 42,
};
