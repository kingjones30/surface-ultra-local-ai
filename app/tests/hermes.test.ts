import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import {
  findHermes, hermesKeyNotSet, parseHermesDefault, parseHermesProvider, providerMatchesRouter,
} from '../electron/features/hermes/logic';
import { channelAllowed } from '../electron/features/ids';
import { scriptInvocation } from '../electron/scriptArgs';
import {
  downloadedKey, hermesDefaultIsOurs, hermesModelPlan, hermesNeedsRepublish, hermesPublishArgs, type HermesStatus,
} from '../src/lib/hermes';
import { Hermes, suggestedHermesDefault } from '../src/features/hermes/Hermes';
import { features } from '../src/features/registry';
import type { GpuBudget } from '../src/lib/fit';

// What Hermes Agent 1.0.2 printed for `hermes config get providers.super-ultra` after the script published two models.
const PROVIDER_OUT = [
  'base_url: http://127.0.0.1:9956/v1',
  'name: Super Ultra',
  'api_mode: chat_completions',
  'default_model: gemma-4-e4b-fast',
  'models:',
  '  gemma-4-e4b-fast:',
  '    context_length: 131072',
  '  lfm3-1.7b-fast:',
  '    context_length: 262144',
  '',
].join('\r\n');

const status = (over: Partial<HermesStatus> = {}): HermesStatus => ({
  installed: true, provider: null, hermesDefault: { provider: null, model: null }, matchesRouter: false, error: null, ...over,
});

describe('reading Hermes Agent', () => {
  it('reads the provider Hermes prints', () => {
    expect(parseHermesProvider(PROVIDER_OUT)).toEqual({
      baseUrl: 'http://127.0.0.1:9956/v1', defaultModel: 'gemma-4-e4b-fast', models: ['gemma-4-e4b-fast', 'lfm3-1.7b-fast'],
    });
  });

  it('reads quoted ids and inline mappings, and nothing from other text', () => {
    const out = parseHermesProvider("base_url: 'http://127.0.0.1:9930/v1'\nmodels:\n  '1.5': {context_length: 65536}\n  ok-model:\n    context_length: 65536\n");
    expect(out?.models).toEqual(['1.5', 'ok-model']);
    expect(out?.baseUrl).toBe('http://127.0.0.1:9930/v1');
    expect(parseHermesProvider('')).toBeNull();
    expect(parseHermesProvider('Config key not set: providers.super-ultra')).toBeNull();
  });

  it('reads Hermes’ default model and the not-set answer', () => {
    expect(parseHermesDefault('provider: custom:super-ultra\r\ndefault: gemma-4-e4b-fast\r\n')).toEqual({ provider: 'custom:super-ultra', model: 'gemma-4-e4b-fast' });
    expect(parseHermesDefault('')).toEqual({ provider: null, model: null });
    expect(hermesKeyNotSet('Config key not set: model.provider')).toBe(true);
    expect(hermesKeyNotSet('Traceback (most recent call last)')).toBe(false);
  });

  it('checks the provider points at this router port', () => {
    const p = { baseUrl: 'http://127.0.0.1:9930/v1', defaultModel: null, models: [] };
    expect(providerMatchesRouter(p, 9930)).toBe(true);
    expect(providerMatchesRouter({ ...p, baseUrl: 'http://localhost:9930/v1/' }, 9930)).toBe(true);
    expect(providerMatchesRouter(p, 9956)).toBe(false);
    expect(providerMatchesRouter({ ...p, baseUrl: 'not a url' }, 9930)).toBe(false);
    expect(providerMatchesRouter(null, 9930)).toBe(false);
  });

  it('finds hermes.exe only in absolute PATH folders', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-hermes-'));
    try {
      fs.writeFileSync(path.join(dir, 'hermes.exe'), '');
      expect(findHermes({ PATH: `relative;${dir}` })?.toLowerCase()).toBe(path.join(dir, 'hermes.exe').toLowerCase());
      expect(findHermes({ PATH: 'relative' })).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('publishing to Hermes', () => {
  it('allows only the documented script flags and real recipe ids', () => {
    expect(scriptInvocation('Add-Hermes-Provider.ps1', [])).toEqual({ name: 'Add-Hermes-Provider.ps1', args: [] });
    expect(scriptInvocation('Add-Hermes-Provider.ps1', ['-Default', 'gemma-4-e4b-fast'])).toEqual({ name: 'Add-Hermes-Provider.ps1', args: ['-Default', 'gemma-4-e4b-fast'] });
    expect(scriptInvocation('Add-Hermes-Provider.ps1', ['-Remove'])).toEqual({ name: 'Add-Hermes-Provider.ps1', args: ['-Remove'] });
    expect(scriptInvocation('Add-Hermes-Provider.ps1', ['-Default', '-Remove'])).toHaveProperty('error');
    expect(scriptInvocation('Add-Hermes-Provider.ps1', ['-Default', 'a b'])).toHaveProperty('error');
    expect(scriptInvocation('Add-Hermes-Provider.ps1', ['-Recipe', 'x'])).toHaveProperty('error');
    expect(hermesPublishArgs('gemma-4-12b-fast')).toEqual(['-Default', 'gemma-4-12b-fast']);
    expect(hermesPublishArgs('bad id')).toEqual([]);
    expect(hermesPublishArgs(null)).toEqual([]);
  });

  it('opens only the two Hermes channels', () => {
    expect(channelAllowed('hermes:status')).toBe(true);
    expect(channelAllowed('hermes:open')).toBe(true);
    expect(channelAllowed('hermes:publish')).toBe(false);
  });

  it('leaves out models Hermes cannot use on this PC', () => {
    const budget: GpuBudget = { dedicatedGB: 0, sharedGB: 0, usableGB: 24, budgetGB: 21 };
    const plan = hermesModelPlan([
      { id: 'small', title: 'Small', memoryGB: 6, preset: { 'ctx-size': 131072 } },
      { id: 'huge', title: 'Huge', memoryGB: 60, preset: { 'ctx-size': 131072 } },
      { id: 'short', title: 'Short', memoryGB: 4, preset: { 'ctx-size': 32768 } },
    ], budget);
    expect(plan.usable.map((m) => m.id)).toEqual(['small']);
    expect(plan.leftOut).toEqual([
      { id: 'huge', title: 'Huge', reason: 'too-big', context: 0 },
      { id: 'short', title: 'Short', reason: 'too-short', context: 32768 },
    ]);
  });

  it('publishes again only after an opted-in publish and a real change', () => {
    expect(downloadedKey(['b', 'a', 'b'])).toBe('a,b');
    expect(hermesNeedsRepublish(true, 'a', 'a,b')).toBe(true);
    expect(hermesNeedsRepublish(true, 'a,b', 'a,b')).toBe(false);
    expect(hermesNeedsRepublish(false, 'a', 'a,b')).toBe(false);
    expect(hermesNeedsRepublish(true, null, 'a,b')).toBe(false);
    expect(hermesNeedsRepublish(true, 'a', '')).toBe(false);
  });

  it('starts the default-model list where Hermes is, and never takes over another provider', () => {
    const plan = { usable: [{ id: 'a', title: 'A', context: 131072 }, { id: 'b', title: 'B', context: 131072 }], leftOut: [] };
    expect(suggestedHermesDefault(null, plan, 'b')).toBe('');
    expect(suggestedHermesDefault(status(), plan, 'b')).toBe('b');
    expect(suggestedHermesDefault(status(), plan, 'missing')).toBe('a');
    expect(suggestedHermesDefault(status({ hermesDefault: { provider: 'custom:super-ultra', model: 'a' } }), plan, 'b')).toBe('a');
    expect(suggestedHermesDefault(status({ hermesDefault: { provider: 'openrouter', model: 'x/y' } }), plan, 'b')).toBe('');
    expect(hermesDefaultIsOurs(status({ hermesDefault: { provider: 'custom:super-ultra', model: 'a' } }))).toBe(true);
    expect(hermesDefaultIsOurs(status({ hermesDefault: { provider: 'openrouter', model: 'a' } }))).toBe(false);
  });

  it('is a Build page with a keep-up-to-date overlay, and says it needs the app in preview', () => {
    const feature = features.find((f) => f.id === 'hermes');
    expect(feature).toMatchObject({ title: 'Hermes Agent', icon: 'hermes', group: 'build' });
    expect(typeof feature?.overlay).toBe('function');
    const html = renderToStaticMarkup(createElement(Hermes, { recipes: [], downloaded: [], run: async () => undefined }));
    expect(html).toContain('Use your models in Hermes Agent');
    expect(html).toContain('Publishing needs the desktop app.');
    expect(html).not.toContain('Publish to Hermes</button>');
  });
});

describe('the publish script', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'Add-Hermes-Provider.ps1'), 'utf8');

  it('writes through Hermes’ own CLI, never its files', () => {
    expect(script).toContain("@('config', 'set', \"providers.$ProviderKey\", $entry)");
    expect(script).not.toMatch(/config\.yaml|Set-Content|Out-File|WriteAllText/);
  });

  it('keeps Hermes’ 64K floor and the router’s own model rules', () => {
    expect(script).toContain('$HermesMinContext = 64000');
    expect(script).toContain("if ($modes[$id] -eq 'iced') { continue }");
    expect(script).toContain('Test-RecipeFilesPresent $settings $recipe');
    expect(script).toContain('Get-RecipeRunContext $settings $recipe $overrides $budget');
  });

  it('sends no key and no double quotes in the value', () => {
    expect(script).not.toMatch(/api_key|key_env/);
    const entryLine = script.split(/\r?\n/).find((line) => line.startsWith('$entry = '));
    expect(entryLine).toBeDefined();
    expect(entryLine!.slice('$entry = "'.length, -1)).not.toContain('"');
  });
});
