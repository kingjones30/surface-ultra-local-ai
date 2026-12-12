import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'os';
import * as path from 'path';
import {
  parseEngineBuild,
  readRecipeOverrides,
  saveModelSetting,
  tryRecipeSettings,
  validateSettingInput,
  writeRecipeOverrides,
  type SettingsSaveDeps,
} from '../electron/features/models/settings';
import { validateUserSetting } from '../src/lib/modelSettings';

const BUILD = '1.1.0-dev (build 12974, commit 72a780e)';

function stubDeps(extra: Partial<SettingsSaveDeps & { repoRoot: string }> = {}): SettingsSaveDeps & { repoRoot: string; written: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-model-settings-'));
  const written: string[] = [];
  return {
    repoRoot: root,
    rewritePresets: async () => ({ ok: true, detail: '' }),
    routerModels: async () => [{ id: 'tiny', state: 'loaded' }],
    reloadModel: async (id) => { written.push(id); return true; },
    readEngineVersion: async () => BUILD,
    written,
    ...extra,
  };
}

describe('main-process setting validation', () => {
  it('matches the renderer rules on the same cases', () => {
    const cases: [string, unknown][] = [
      ['reasoning', 'on'], ['reasoning', 'maybe'],
      ['reasoning-effort', 'low'], ['reasoning-effort', ''],
      ['reasoning-budget', -1], ['reasoning-budget', 100], ['reasoning-budget', -2],
      ['reasoning-budget-message', 'Wrap up.'], ['reasoning-budget-message', 'a\nb'],
      ['temp', 0.6], ['temp', 3],
      ['top-p', 0.95], ['top-p', 2],
      ['top-k', 20], ['top-k', 1.5],
      ['min-p', 0], ['min-p', -0.1],
      ['repeat-penalty', 1.03], ['repeat-penalty', 9],
      ['ctx-size', 32768], ['ctx-size', 100],
      ['nope', 1],
    ];
    for (const [key, value] of cases) {
      expect(validateSettingInput(key, value), `${key}=${String(value)}`).toEqual(validateUserSetting(key, value));
    }
  });
  it('parses the engine build and refuses older engines', async () => {
    expect(parseEngineBuild(BUILD)).toBe(12974);
    expect(parseEngineBuild(null)).toBeNull();
    expect(parseEngineBuild('garbage')).toBeNull();
    const deps = stubDeps({ readEngineVersion: async () => '1.0.0 (build 12000, commit x)' });
    const result = await saveModelSetting(deps, 'tiny', {}, 'reasoning-budget', 512);
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('This engine is too old for Thinking limit; update the engine on the Engine page.');
    expect(fs.existsSync(path.join(deps.repoRoot, 'config', 'overrides.json'))).toBe(false);
  });
  it('saves, resets, and refuses a broken overrides file', async () => {
    const deps = stubDeps();
    const saved = await saveModelSetting(deps, 'tiny', { temp: 0.7 }, 'temp', 1.4);
    expect(saved.ok).toBe(true);
    expect(saved.applied).toBe('model');
    expect(saved.detail).toMatch(/Saved Temperature = 1.4 for tiny\. The model reloaded/);
    expect(deps.written).toEqual(['tiny']);
    expect(readRecipeOverrides(deps.repoRoot, 'tiny')).toEqual({ temp: 1.4 });
    const same = await saveModelSetting(deps, 'tiny', { temp: 0.7 }, 'temp', 1.4);
    expect(same.detail).toMatch(/already 1.4/);
    const reset = await saveModelSetting(deps, 'tiny', { temp: 0.7 }, 'temp', null);
    expect(reset.detail).toMatch(/Reset Temperature to recommended: 0.7 for tiny/);
    expect(readRecipeOverrides(deps.repoRoot, 'tiny')).toEqual({});
    const bad = await saveModelSetting(deps, 'tiny', {}, 'nope', 1);
    expect(bad).toMatchObject({ ok: false, detail: "Unknown setting 'nope'." });
    const missing = await saveModelSetting({ ...deps, readEngineVersion: async () => null }, 'tiny', {}, 'temp', 1);
    expect(missing.detail).toMatch(/engine is not installed/);
    expect(writeRecipeOverrides(deps.repoRoot, 'tiny', 'temp', 1)).toBe('set');
    fs.writeFileSync(path.join(deps.repoRoot, 'config', 'overrides.json'), '{broken');
    await expect(saveModelSetting(deps, 'tiny', {}, 'temp', 1)).resolves.toMatchObject({ ok: false });
    expect(() => readRecipeOverrides(deps.repoRoot, 'tiny')).toThrow(/not valid JSON/);
  });
  it('says what a budget-method off does', async () => {
    const deps = stubDeps();
    const result = await saveModelSetting(deps, 'tiny', { reasoning: 'on' }, 'reasoning', 'off', { toggle: true, off: 'budget' });
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/thinking ends at once/);
    expect(readRecipeOverrides(deps.repoRoot, 'tiny')).toEqual({ reasoning: 'off' });
  });
  it('refuses a thinking limit below 32 where a zero limit does nothing', async () => {
    const deps = stubDeps();
    const noZero = { toggle: true, off: 'switch', zeroLimit: false };
    for (const small of [0, 1, 31]) {
      const refused = await saveModelSetting(deps, 'tiny', { reasoning: 'on' }, 'reasoning-budget', small, noZero);
      expect(refused.ok, `budget ${small}`).toBe(false);
      expect(refused.detail).toMatch(/below 32 tokens/);
    }
    expect(readRecipeOverrides(deps.repoRoot, 'tiny')).toEqual({});
    const unlimited = await saveModelSetting(deps, 'tiny', {}, 'reasoning-budget', -1, noZero);
    expect(unlimited.ok).toBe(true);
    const floor = await saveModelSetting(deps, 'tiny', {}, 'reasoning-budget', 32, noZero);
    expect(floor.ok).toBe(true);
    expect(readRecipeOverrides(deps.repoRoot, 'tiny')).toEqual({ 'reasoning-budget': 32 });
    // A zero limit is fine where the recipe honors it.
    const allowed = await saveModelSetting(deps, 'other', {}, 'reasoning-budget', 0, { toggle: true, off: 'switch' });
    expect(allowed.ok).toBe(true);
    expect(readRecipeOverrides(deps.repoRoot, 'other')).toEqual({ 'reasoning-budget': 0 });
  });
  it('reloads presets without reloading a model that is not loaded', async () => {
    const deps = stubDeps({ routerModels: async () => [{ id: 'tiny', state: 'unloaded' }] });
    const result = await saveModelSetting(deps, 'tiny', {}, 'temp', 0.5);
    expect(result.applied).toBe('presets');
    expect(result.detail).toMatch(/applies when tiny loads/);
    expect(deps.written).toEqual([]);
  });
});

describe('try these settings', () => {
  async function withRouter(status: number, text: string) {
    const requests: string[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        requests.push(`${req.method} ${req.url} ${body}`);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(text);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    return {
      base: `http://127.0.0.1:${port}`,
      requests,
      close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    };
  }

  it('reports the answer, the thinking length, the tokens and the seconds', async () => {
    const router = await withRouter(200, JSON.stringify({
      choices: [{ message: { content: ' 51 ', reasoning_content: 'x'.repeat(40) } }],
      usage: { completion_tokens: 7 },
    }));
    try {
      const result = await tryRecipeSettings(router.base, 'tiny');
      expect(result.ok).toBe(true);
      expect(result.answer).toBe('51');
      expect(result.thinkingChars).toBe(40);
      expect(result.completionTokens).toBe(7);
      expect(result.status).toBe(200);
      expect(router.requests).toHaveLength(1);
      const [line] = router.requests;
      expect(line).toMatch(/^POST \/v1\/chat\/completions /);
      const body = JSON.parse(line.slice(line.indexOf(' {')));
      expect(body).toMatchObject({ model: 'tiny', max_tokens: 2048, stream: false });
      expect(body.messages).toEqual([{ role: 'user', content: 'What is 17 times 3? Answer with the number only.' }]);
    } finally {
      await router.close();
    }
  });

  it('says no answer when the model says nothing', async () => {
    const router = await withRouter(200, JSON.stringify({ choices: [{ message: {} }] }));
    try {
      const result = await tryRecipeSettings(router.base, 'tiny');
      expect(result.ok).toBe(true);
      expect(result.answer).toBe('');
      expect(result.thinkingChars).toBe(0);
      expect(result.completionTokens).toBeNull();
    } finally {
      await router.close();
    }
  });

  it('shows the router error text with its HTTP status', async () => {
    const router = await withRouter(500, 'Conflicting thinking settings');
    try {
      const result = await tryRecipeSettings(router.base, 'tiny');
      expect(result).toMatchObject({ ok: false, status: 500, error: 'Conflicting thinking settings' });
    } finally {
      await router.close();
    }
  });

  it('says when the router never answers', async () => {
    const router = await withRouter(200, '{}');
    const base = router.base;
    await router.close();
    const result = await tryRecipeSettings(base, 'tiny');
    expect(result.ok).toBe(false);
    expect(result.status).toBeNull();
    expect(result.error).toMatch(/Could not reach the router/);
  });
});
