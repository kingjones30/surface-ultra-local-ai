import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Settings } from '../src/bridge';
import { ChatScreen } from '../src/features/chat/Chat';

const settings: Settings = {
  modelsDir: '',
  routerPort: 9930,
  engineDir: '',
  theme: 'dark',
  updateChannel: 'stable',
  lastUpdateCheckAt: null,
  copilotConnected: false,
  modelModes: {},
  keepInTray: true,
};

describe('chat screen', () => {
  it('says the studio is unavailable in preview and shows no sample speeds', () => {
    expect(typeof window).toBe('undefined');
    const html = renderToStaticMarkup(
      <ChatScreen live={false} settings={settings} downloaded={[]} go={() => undefined} />,
    );
    expect(html).toContain('Available in the installed app');
    expect(html).toContain('This preview cannot reach the router or the chats saved on this PC.');
    expect(html).toContain('Saved chats are available in the installed app.');
    expect(html).toContain('Speed shows here after the model reports timings.');
    expect(html).not.toMatch(/\d+(?:\.\d+)?\s*tok\/s/);
    expect(html).not.toContain('qwen');
    expect(html).not.toContain('muse');
  });

  it('shows an honest empty installed screen before any router answer', () => {
    const html = renderToStaticMarkup(
      <ChatScreen live settings={settings} downloaded={[]} go={() => undefined} />,
    );
    expect(html).toContain('Loading saved chats');
    expect(html).toContain('No chat open');
    expect(html).toContain('Checking the router');
    expect(html).not.toContain('Open Models');
    expect(html).not.toContain('Download one on the Models page');
    expect(html).not.toContain('Available in the installed app');
    expect(html).not.toMatch(/\d+(?:\.\d+)?\s*tok\/s/);
  });
});
