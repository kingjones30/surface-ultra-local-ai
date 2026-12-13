import { describe, expect, it } from 'vitest';
import {
  analyticsFromMetrics, analyticsFromModelMetrics, buildTrayMenu, checkAlwaysFit, gpuBudgetFrom, lastRouterLogError, modeOf, modelsMaxFor, needGB,
  parsePrometheus, parseRouterModelStates, planLoad, servicesShouldUnload, togetherCombo, tokensPerSecFromSlots,
  type FitRecipeLike,
} from '../electron/features/dashboard/logic';
import { sanitizeSettings } from '../electron/settingsSanitize';
import { scriptInvocation } from '../electron/scriptArgs';

const small: FitRecipeLike = { id: 'small', memoryGB: 5, preset: { 'ctx-size': 32768 }, fitGB: { '32768': 5 } };
const mid: FitRecipeLike = { id: 'mid', memoryGB: 20, preset: { 'ctx-size': 131072 }, fitGB: { '32768': 14, '131072': 20 } };
const big: FitRecipeLike = { id: 'big', memoryGB: 34, preset: { 'ctx-size': 131072 }, fitGB: { '32768': 27, '131072': 34 } };

describe('model modes', () => {
  it('defaults to swap and counts router slots as always plus one swap', () => {
    expect(modeOf({}, 'small')).toBe('swap');
    expect(modeOf({ small: 'iced' }, 'small')).toBe('iced');
    expect(modelsMaxFor({}, ['small', 'mid'])).toBe(1);
    expect(modelsMaxFor({ small: 'always', mid: 'always' }, ['small', 'mid', 'big'])).toBe(3);
    expect(modelsMaxFor({ big: 'always', ghost: 'always' }, ['small'])).toBe(1);
  });

  it('reads settings modes, defaults an old file, and drops only a bad entry', () => {
    const base = {
      modelsDir: 'D:\\models', engineDir: 'D:\\engine', routerPort: 9931, theme: 'dark' as const,
      updateChannel: 'stable' as const, lastUpdateCheckAt: null, copilotConnected: false,
    };
    const old = sanitizeSettings(base);
    expect(old.ok && old.settings.modelModes).toEqual({});
    expect(old.ok && old.settings.keepInTray).toBe(true);
    const withModes = sanitizeSettings({ ...base, modelModes: { small: 'always' }, keepInTray: false });
    expect(withModes.ok && withModes.settings.modelModes).toEqual({ small: 'always' });
    expect(withModes.ok && withModes.settings.keepInTray).toBe(false);
    // One bad entry must not reset the folders and the port: the rest of the file stays as saved.
    const bad = sanitizeSettings({ ...base, modelModes: { small: 'parked', 'Bad Id': 'iced', mid: 'iced' } });
    expect(bad.ok && bad.settings.modelModes).toEqual({ mid: 'iced' });
    expect(bad.ok && bad.settings.routerPort).toBe(9931);
    expect(bad.ok && bad.settings.modelsDir).toBe('D:\\models');
    const notObject = sanitizeSettings({ ...base, modelModes: ['always'] });
    expect(notObject.ok && notObject.settings.modelModes).toEqual({});
  });

  it('allows the Copilot remove switch and the presets-only start, and nothing else new', () => {
    expect(scriptInvocation('Add-Copilot-Provider.ps1', ['-Recipe', 'small', '-Remove']))
      .toEqual({ name: 'Add-Copilot-Provider.ps1', args: ['-Recipe', 'small', '-Remove'] });
    expect('error' in scriptInvocation('Add-Copilot-Provider.ps1', ['-Recipe', 'small', '-Force'])).toBe(true);
    expect(scriptInvocation('Start-Local-Models.ps1', ['-PresetsOnly'])).toEqual({ name: 'Start-Local-Models.ps1', args: ['-PresetsOnly'] });
    expect('error' in scriptInvocation('Start-Local-Models.ps1', ['-Model', 'small'])).toBe(true);
  });
});

describe('gpu budget and fit', () => {
  it('matches the shared fit formula for this PC size', () => {
    const budget = gpuBudgetFrom(40960, 24.4);
    expect(budget?.budgetGB).toBe(52.1);
    expect(gpuBudgetFrom(null, 24.4)).toBeNull();
    expect(gpuBudgetFrom(40960, null)).toBeNull();
  });

  it('needs the catalog memory at the catalog context and steps down to fit', () => {
    expect(needGB(mid, 52)).toEqual({ need: 20, status: 'full' });
    expect(needGB(mid, 15)).toEqual({ need: 14, status: 'reduced' });
    expect(needGB(big, 10).status).toBe('too-big');
  });
});

describe('always-on fit check', () => {
  it('passes when always plus the largest swap fits', () => {
    const check = checkAlwaysFit([small, mid, big], { small: 'always', mid: 'always' }, 60);
    expect(check.ok).toBe(true);
    expect(check.alwaysGB).toBe(25);
    expect(check.largestSwapGB).toBe(34);
    expect(check.totalGB).toBe(59);
  });

  it('refuses with a clear message when it does not fit', () => {
    const check = checkAlwaysFit([small, mid, big], { mid: 'always', big: 'always' }, 52);
    expect(check.ok).toBe(false);
    expect(check.problem).toMatch(/Always-on models plus the largest swap model need about 59 GB/);
    expect(check.problem).toMatch(/budget is 52 GB/);
  });

  it('refuses when the budget or a need is unknown, and ignores iced models', () => {
    expect(checkAlwaysFit([small], { small: 'always' }, null).ok).toBe(false);
    const noFigures: FitRecipeLike = { id: 'mystery', memoryGB: 0, preset: {} };
    expect(checkAlwaysFit([noFigures], { mystery: 'always' }, 52).problem).toMatch(/not known/);
    const iced = checkAlwaysFit([small, big], { small: 'always', big: 'iced' }, 52);
    expect(iced.ok).toBe(true);
    expect(iced.largestSwapGB).toBe(0);
  });

  it('does not count swap models the presets leave out or cannot size', () => {
    // big needs 27 GB even at 32K: on a 21 GB budget the presets leave it out, so it is no swap model here.
    const leftOut = checkAlwaysFit([small, big], { small: 'always' }, 21);
    expect(leftOut.ok).toBe(true);
    expect(leftOut.largestSwapGB).toBe(0);
    const custom: FitRecipeLike = { id: 'custom', memoryGB: 0, preset: {} };
    const unknownSwap = checkAlwaysFit([small, custom], { small: 'always' }, 52);
    expect(unknownSwap.ok).toBe(true);
  });

  it('names the models this PC can keep loaded together, smallest first', () => {
    const combo = togetherCombo([big, mid, small], 40);
    expect(combo.ids).toEqual(['small', 'mid']);
    expect(combo.totalGB).toBe(25);
    expect(togetherCombo([small], null)).toEqual({ ids: [], totalGB: null });
  });
});

describe('load plan (GPU swap)', () => {
  it('goes straight ahead when nothing else is loaded', () => {
    expect(planLoad({ targetId: 'mid', targetMode: 'swap', loaded: [], modelsMax: 1 })).toEqual({ unloadFirst: [], reason: '' });
  });

  it('gives a swap model the one swap slot, whatever the free memory', () => {
    const plan = planLoad({
      targetId: 'big', targetMode: 'swap', modelsMax: 2,
      loaded: [{ id: 'mid', mode: 'swap' }, { id: 'small', mode: 'always' }],
    });
    expect(plan.unloadFirst).toEqual(['mid']);
    expect(plan.reason).toMatch(/mid is unloaded first, so big takes the swap slot/);
  });

  it('never unloads an always-on model or the target itself', () => {
    const plan = planLoad({
      targetId: 'big', targetMode: 'swap', modelsMax: 2,
      loaded: [{ id: 'small', mode: 'always' }, { id: 'big', mode: 'swap' }],
    });
    expect(plan.unloadFirst).toEqual([]);
  });

  it('frees the swap slot for an always-on reload only when every slot is taken', () => {
    const loaded = [{ id: 'other', mode: 'always' as const }, { id: 'mid', mode: 'swap' as const }];
    expect(planLoad({ targetId: 'small', targetMode: 'always', loaded, modelsMax: 3 }).unloadFirst).toEqual([]);
    expect(planLoad({ targetId: 'small', targetMode: 'always', loaded, modelsMax: 2 }).unloadFirst).toEqual(['mid']);
  });

  it('asks the services to unload only when the model needs more than is free and they hold models', () => {
    expect(servicesShouldUnload(34, 10, ['qwen3-embedding-0.6b'])).toBe(true);
    expect(servicesShouldUnload(34, 10, [])).toBe(false);
    expect(servicesShouldUnload(20, 30, ['emb'])).toBe(false);
    expect(servicesShouldUnload(null, 10, ['emb'])).toBe(false);
  });
});

describe('router parsers', () => {
  it('reads model states and the load error the router recorded', () => {
    const states = parseRouterModelStates({ data: [
      { id: 'a', status: { value: 'loaded' } },
      { id: 'b', status: { value: 'failed', error: 'CUDA out of memory' } },
      { id: 'c' },
      { nope: true },
    ] });
    expect(states).toEqual([
      { id: 'a', state: 'loaded', error: null },
      { id: 'b', state: 'failed', error: 'CUDA out of memory' },
      { id: 'c', state: 'listed', error: null },
    ]);
    expect(parseRouterModelStates(null)).toEqual([]);
  });

  it('parses Prometheus samples with labels', () => {
    const samples = parsePrometheus('# HELP x\nllamacpp:requests_total{model="a"} 12\nplain 1.5\nbroken line\n');
    expect(samples).toEqual([
      { name: 'llamacpp:requests_total', labels: { model: 'a' }, value: 12 },
      { name: 'plain', labels: {}, value: 1.5 },
    ]);
  });

  it('attributes metrics only to the model they name', () => {
    const text = 'llamacpp:requests_total{model="a"} 7\nllamacpp:requests_total 99\ntokens_per_second{model="b"} 42.5\n';
    const out = analyticsFromMetrics(text, ['a', 'b', 'c']);
    expect(out.a.requests).toBe(7);
    expect(out.b.tokensPerSec).toBe(42.5);
    expect(out.c).toEqual({ requests: null, tokensPerSec: null, lastUsedAt: null });
  });

  it('reads a failed load from the failed flag and the router log', () => {
    const states = parseRouterModelStates({ data: [{ id: 'x', status: { value: 'unloaded', failed: true, exit_code: 1 } }] });
    expect(states).toEqual([{ id: 'x', state: 'failed', error: 'The model process exited with code 1.' }]);
    const log = '1.0 I srv load: ok\n4.22 I srv run: instance name=x exited with status 1\n5.0 I srv load: x again';
    expect(lastRouterLogError(log, 'x')).toMatch(/exited with status 1/);
    expect(lastRouterLogError(log, 'y')).toBeNull();
    // A whole id only: x-fast's failure is not x's.
    expect(lastRouterLogError('2.0 I srv run: instance name=x-fast exited with status 1', 'x')).toBeNull();
    expect(lastRouterLogError('2.0 I srv run: instance name=x-fast exited with status 1', 'x-fast')).toMatch(/x-fast exited/);
  });

  it('derives speed from one model\'s own metrics counters', () => {
    const text = [
      'llamacpp:prompt_tokens_total 28',
      'llamacpp:tokens_predicted_total 16',
      'llamacpp:tokens_predicted_seconds_total 0.173635',
      'llamacpp:predicted_tokens_seconds 0',
      'llamacpp:requests_processing 0',
    ].join('\n');
    const out = analyticsFromModelMetrics(text);
    expect(out.tokensPerSec).toBe(92.1);
    expect(out.requests).toBeNull();
    expect(out.lastUsedAt).toBeNull();
    expect(analyticsFromModelMetrics('llamacpp:tokens_predicted_total 0').tokensPerSec).toBeNull();
  });

  it('reads the generating slot speed and nothing when idle', () => {
    expect(tokensPerSecFromSlots([{ timings: { predicted_per_second: 31.26 } }])).toBe(31.3);
    expect(tokensPerSecFromSlots([{ timings: {} }, {}])).toBeNull();
    expect(tokensPerSecFromSlots({ data: [] })).toBeNull();
  });
});

describe('tray menu model', () => {
  it('shows engine state, free GPU memory, model actions and quit', () => {
    const menu = buildTrayMenu({
      engineRunning: true, enginePort: 9930, freeGpuGB: 12.5,
      models: [
        { id: 'a', title: 'Model A', mode: 'swap', loaded: true },
        { id: 'b', title: 'Model B', mode: 'iced', loaded: false },
      ],
    });
    const labels = menu.map((item) => item.label);
    expect(labels).toContain('Engine running on port 9930');
    expect(labels).toContain('Stop engine');
    expect(labels).toContain('Free GPU memory: 12.5 GB');
    expect(labels).toContain('Open Super Ultra');
    expect(labels).toContain('Quit');
    const a = menu.find((item) => item.label.startsWith('Model A'));
    expect(a?.label).toBe('Model A — loaded');
    expect(a?.children?.map((c) => c.label)).toEqual(['Unload', 'Always on', 'On demand', 'Ice']);
    expect(a?.children?.find((c) => c.label === 'On demand')?.checked).toBe(true);
    const b = menu.find((item) => item.label.startsWith('Model B'));
    expect(b?.children?.map((c) => c.label)).toEqual(['Always on', 'On demand', 'Thaw']);
  });

  it('says when free GPU memory is not available and offers Start when stopped', () => {
    const menu = buildTrayMenu({ engineRunning: false, enginePort: 9930, freeGpuGB: null, models: [] });
    expect(menu.map((i) => i.label)).toContain('Free GPU memory: not available');
    expect(menu.map((i) => i.label)).toContain('Start engine');
  });
});
