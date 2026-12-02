import { chatCopy } from './copy';
import { ChatScreen } from './Chat';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function ChatFeature() {
  const shell = useShell();
  return (
    <ChatScreen
      settings={shell.settings}
      downloaded={shell.downloaded}
      go={shell.go}
    />
  );
}

export const feature: FeatureModule = {
  id: 'chat',
  title: chatCopy.title,
  icon: 'chat',
  group: 'workspace',
  component: ChatFeature,
  order: 15,
};
