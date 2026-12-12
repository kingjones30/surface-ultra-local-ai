import { describe, expect, it } from 'vitest';
import { buildCliArgs, builderChildEnv, taskkillArgs, validModelId, validRecipeId, wholeNumber } from '../electron/buildLaunch';

describe('builder launch', () => {
  it('builds the documented CLI args and never names a process to kill', () => {
    expect(buildCliArgs({ recipe: 'gemma-4-26b-a4b-fast', model: 'gpt-5.6-sol', maxAttempts: 5, timeBudgetMin: 90, dryRun: false })).toEqual([
      'run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'gpt-5.6-sol', '--max-attempts', '5', '--time-budget', '90',
    ]);
    expect(buildCliArgs({ recipe: 'gemma-4-26b-a4b-fast', model: 'gpt-5.6-sol', maxAttempts: 0, timeBudgetMin: 90, dryRun: true })).toContain('--dry-run');
    const kill = taskkillArgs(4321);
    expect(kill).toEqual(['/PID', '4321', '/T', '/F']);
    expect(kill.join(' ')).not.toMatch(/\/IM|\/FI/i);
  });

  it('passes the app settings through and rejects a model id that is not a single token', () => {
    const env = builderChildEnv({ KEEP: 'yes', SURFACE_ULTRA_ROUTERPORT: '1' }, {
      repoRoot: 'D:\\repo', modelsDir: 'D:\\models', llamaServer: 'D:\\engine\\llama-server.exe', routerPort: 9930,
    });
    expect(env.KEEP).toBe('yes');
    expect(env.SURFACE_ULTRA_REPO).toBe('D:\\repo');
    expect(env.SURFACE_ULTRA_MODELSDIR).toBe('D:\\models');
    expect(env.SURFACE_ULTRA_LLAMASERVER).toBe('D:\\engine\\llama-server.exe');
    expect(env.SURFACE_ULTRA_ROUTERPORT).toBe('9930');
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(validModelId(' gpt-5.6-sol ')).toBe('gpt-5.6-sol');
    expect(validModelId('--help')).toBeNull();
    expect(validModelId('model with spaces')).toBeNull();
    expect(validRecipeId('gemma-4-26b-a4b-fast', ['gemma-4-26b-a4b-fast'])).toBe('gemma-4-26b-a4b-fast');
    expect(validRecipeId('../gemma', ['../gemma'])).toBeNull();
    expect(wholeNumber('5')).toBe(5);
    expect(wholeNumber('5.5')).toBeNull();
    expect(wholeNumber(-1)).toBeNull();
  });

  it('passes the builder model and mode for a local build', () => {
    expect(buildCliArgs({ recipe: 'gemma-4-26b-a4b-fast', model: 'lfm2.5-24b-a2b-thinking', builderModel: 'lfm2.5-24b-a2b-thinking', builderMode: 'agent', maxAttempts: 5, timeBudgetMin: 90, dryRun: false })).toEqual([
      'run', '--recipe', 'gemma-4-26b-a4b-fast', '--builder-model', 'lfm2.5-24b-a2b-thinking', '--max-attempts', '5', '--time-budget', '90', '--builder-mode', 'agent',
    ]);
    expect(buildCliArgs({ recipe: 'r', model: 'b', builderModel: 'b', maxAttempts: 5, timeBudgetMin: 90, dryRun: true })).toContain('--dry-run');
  });

  it('runs a script deploy with no model, attempts or tuning', () => {
    expect(buildCliArgs({ recipe: 'gemma-4-26b-a4b-fast', model: '', maxAttempts: 0, timeBudgetMin: 90, dryRun: false, script: true })).toEqual([
      'run', '--recipe', 'gemma-4-26b-a4b-fast', '--script', '--time-budget', '90',
    ]);
    const dry = buildCliArgs({ recipe: 'r', model: '', maxAttempts: 0, timeBudgetMin: 30, dryRun: true, script: true, tuneSpeed: true });
    expect(dry).toEqual(['run', '--recipe', 'r', '--script', '--time-budget', '30', '--dry-run']);
  });
});
