import { navCopy } from '../../copy/nav';
import { Copilot } from './Copilot';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function CopilotFeature() {
  const shell = useShell();
  return <Copilot recipes={shell.downloaded} run={shell.run} onConnected={shell.markCopilotConnected} />;
}

export const feature: FeatureModule = {
  id: 'copilot',
  title: navCopy.copilot,
  icon: 'copilot',
  group: 'setup',
  component: CopilotFeature,
  order: 50,
};
