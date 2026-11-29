import { navCopy } from '../../copy/nav';
import { VoiceSearch } from './VoiceSearch';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function VoiceFeature() {
  const shell = useShell();
  return <VoiceSearch run={shell.run} busy={shell.busy} />;
}

export const feature: FeatureModule = {
  id: 'voice',
  title: navCopy.voice,
  icon: 'voice',
  group: 'use',
  component: VoiceFeature,
  order: 40,
};
