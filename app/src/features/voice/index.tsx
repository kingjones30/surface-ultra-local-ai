import { voiceCopy } from './copy';
import { VoiceSearch } from './VoiceSearch';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function VoiceFeature() {
  const shell = useShell();
  return <VoiceSearch run={shell.run} busy={shell.busy} settings={shell.settings} downloaded={shell.downloaded} go={shell.go} />;
}

export const feature: FeatureModule = {
  id: 'voice',
  title: voiceCopy.title,
  icon: 'voice',
  group: 'workspace',
  component: VoiceFeature,
  order: 40,
};
