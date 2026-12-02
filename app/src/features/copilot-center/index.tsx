import { CopilotCenter } from './CopilotCenter';
import { copilotCenterCopy } from './copy';
import type { FeatureModule } from '../types';

export const feature: FeatureModule = {
  id: 'copilot-center',
  title: copilotCenterCopy.title,
  icon: 'copilot',
  group: 'build',
  component: CopilotCenter,
  order: 30,
};
