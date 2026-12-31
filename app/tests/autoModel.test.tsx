import { readFileSync } from 'fs';
import path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AUTO_MODEL_ID, autoDecisions, autoEnabled, autoPort } from '../electron/features/copilot/auto';
import { decorateProviders } from '../electron/features/copilot-center/logic';
import { channelAllowed } from '../electron/features/ids';
import { scriptInvocation } from '../electron/scriptArgs';
import { AutoCard } from '../src/features/copilot-center/AutoCard';
import { copilotCenterCopy as copy } from '../src/features/copilot-center/copy';

const repo = path.resolve(__dirname, '..', '..');
const read = (...parts: string[]) => readFileSync(path.join(repo, ...parts), 'utf8');

describe('the Auto model', () => {
  it('is off until its file says on', () => {
    expect(autoEnabled(null)).toBe(false);
    expect(autoEnabled('{')).toBe(false);
    expect(autoEnabled('{"enabled":"true"}')).toBe(false);
    expect(autoEnabled('\uFEFF{"enabled":true,"prefer":{"coding":"x"}}')).toBe(true);
  });

  it('finds its port as the scripts do', () => {
    const example = read('config', 'settings.example.json');
    expect(autoPort(example, null)).toBe(9932);
    expect(autoPort(example, '{"AutoModelPort":"9955"}')).toBe(9955);
    expect(autoPort(example, '{"AutoModelPort":99999}')).toBe(9932);
    expect(autoPort(null, null)).toBe(9932);
  });

  it('reads the latest choices and nothing that is not one', () => {
    const row = { at: '2026-12-31T08:00:00Z', kind: 'coding', model: 'a', reason: 'loaded', loads: true, more: 'x' };
    expect(autoDecisions(JSON.stringify({ decisions: [row, null, 5, { model: 7 }] }), 4)).toEqual([
      { at: row.at, kind: 'coding', model: 'a', reason: 'loaded', loads: true }, { at: '', kind: '', model: '', reason: '', loads: false },
    ]);
    expect(autoDecisions('[]')).toEqual([]);
    expect(autoDecisions(JSON.stringify({ decisions: Array(20).fill(row) }))).toHaveLength(5);
  });

  it('has the same name in the scripts and the app, and the app may run them for it', () => {
    expect(read('scripts', 'auto_model.py')).toContain(`AUTO_ID = "${AUTO_MODEL_ID}"`);
    expect(read('scripts', 'common.ps1')).toContain(`$script:AutoModelId = '${AUTO_MODEL_ID}'`);
    expect(scriptInvocation('Add-Copilot-Provider.ps1', ['-Recipe', AUTO_MODEL_ID, '-Remove'])).toHaveProperty('args');
    expect(channelAllowed('copilot:auto-set') && channelAllowed('copilot:auto-status')).toBe(true);
  });

  it('counts as connected in Copilot, on this PC only', () => {
    const provider = (baseUrl: string) => ({ id: 'p', name: 'Super Ultra Auto', baseUrl, models: [{ modelId: AUTO_MODEL_ID, displayName: 'Auto', vision: true }] });
    const [here, there] = decorateProviders([provider('http://127.0.0.1:9932/v1'), provider('http://192.168.0.9:9932/v1')], 'http://127.0.0.1:9930/v1', new Set());
    expect(here).toMatchObject({ pointsAtRouter: true, knownRecipe: true, recipeDownloaded: true });
    expect(there.pointsAtRouter).toBe(false);
  });

  it('shows the switch, and choices only while it is on', () => {
    const row = { at: '2026-12-31T08:00:00Z', kind: 'coding', model: 'model-a', reason: 'already loaded', loads: true };
    const show = (on: boolean, running: boolean, decisions = [row]) => renderToStaticMarkup(
      <AutoCard auto={{ on, running, decisions }} on={on} disabled={false} onChange={() => undefined} />,
    );
    expect(show(false, false)).toContain('aria-checked="false"');
    expect(show(false, false)).not.toContain('model-a');
    expect(show(true, true)).toContain('model-a');
    expect(show(true, true)).toContain(copy.autoLoads);
    expect(show(true, true, [])).toContain(copy.autoNone);
    expect(show(true, false, [])).toContain(copy.autoStopped);
  });
});
