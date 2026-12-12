import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getPreset, userSettingsNote } from '../src/tools/preset.js';
import { loadSettings } from '../src/settings.js';
import { makeTempRepo, pushEnv, removeTemp } from './helpers.js';

// The card's user keys ride in config/overrides.json next to the agent's preset keys:
// get_preset shows them, the agent's ALLOWED_PRESET_KEYS stay closed, and the gate
// hint names what differs so a failure reads as the user's tuning.
describe('user settings tolerance and gate hint', () => {
  it('shows user keys and names the change', () => {
    const root = makeTempRepo();
    const restore = pushEnv({ SURFACE_ULTRA_REPO: root });
    try {
      const id = 'gemma-4-26b-a4b-fast';
      expect(userSettingsNote(id)).toBeNull();
      const file = path.join(root, 'config', 'overrides.json');
      fs.writeFileSync(file, JSON.stringify({ [id]: { temp: 1.4 } }));
      expect(getPreset(id).overrides).toEqual({ temp: 1.4 });
      expect(userSettingsNote(id)).toBe('your settings differ: temp 1.4');
      const catalogTemp = getPreset(id).catalog.temp;
      fs.writeFileSync(file, JSON.stringify({ [id]: { temp: catalogTemp } }));
      expect(userSettingsNote(id)).toBeNull();
      expect(userSettingsNote('no-such-recipe')).toBeNull();
      fs.writeFileSync(file, '{broken');
      expect(userSettingsNote(id)).toBeNull();
    } finally {
      restore();
      removeTemp(root);
    }
  });
  it('bad settings.json values fall back with a warning naming them', () => {
    const root = makeTempRepo();
    const restore = pushEnv({
      SURFACE_ULTRA_REPO: root,
      SURFACE_ULTRA_ROUTERPORT: undefined,
      SURFACE_ULTRA_LISTENADDRESS: undefined,
    });
    const warnings: string[] = [];
    const orig = console.warn;
    console.warn = (message: unknown) => { warnings.push(String(message)); };
    try {
      fs.writeFileSync(path.join(root, 'config', 'settings.json'), JSON.stringify({ RouterPort: 'abc', ListenAddress: '   ' }));
      const settings = loadSettings();
      expect(settings.routerPort).toBe(9930);
      expect(settings.listenAddress).toBe('127.0.0.1');
    } finally {
      console.warn = orig;
      restore();
      removeTemp(root);
    }
    expect(warnings.join('\n')).toMatch(/RouterPort 'abc'/);
    expect(warnings.join('\n')).toMatch(/ListenAddress/);
  });
});
