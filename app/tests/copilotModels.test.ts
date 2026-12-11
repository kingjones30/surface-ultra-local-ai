import { describe, expect, it } from 'vitest';
import { parseCopilotModels } from '../electron/copilotModels';
import { AUTO_MODEL, groupCopilotModels } from '../src/lib/copilotModels';

// Lines from `copilot help config` of GitHub Copilot CLI 1.0.119-3, as printed. The model list is shortened.
const HELP = [
  '  `banner`: frequency of showing animated banner; defaults to "once".',
  '    - "always" displays it every time',
  '    - "never" disables it',
  '    - "once" displays it the first time',
  '',
  '  `logLevel`: log level for CLI; defaults to "default". Set to "all" for debug logging.',
  '    - Change it in the /settings dialog or by editing settings.json; `copilot config` and `/settings logLevel <value>` do not accept it',
  '    - For one run, pass --log-level',
  '',
  '  `model`: AI model to use for Copilot CLI, including custom and local models; can be changed with /model command or --model flag option. Refer to `copilot help providers`.',
  '    - "claude-sonnet-5.5"',
  '    - "claude-opus-4.8-fast"',
  '    - "gpt-6.2-sol"',
  '    - "gpt-5.3-codex"',
  '    - "mai-code-1.1-flash"',
  '    - "gemini-3.8-flash"',
  '    - "grok-4.7"',
  '    - "kimi-k3"',
  '    - "claude-mythos-5.2"',
  '',
  '  `contextTier`: context window tier for tiered-pricing models (e.g., "default" or "long_context").',
  '    - When unset, a model starts on the tier its catalog entry prefers, else "default"',
  '',
  '    - Can also be set with --context flag (overrides persisted setting)',
].join('\r\n');

describe('Copilot models from the CLI', () => {
  it('reads only the ids listed under the model setting, in the CLI order', () => {
    expect(parseCopilotModels(HELP)).toEqual([
      'claude-sonnet-5.5', 'claude-opus-4.8-fast', 'gpt-6.2-sol', 'gpt-5.3-codex', 'mai-code-1.1-flash',
      'gemini-3.8-flash', 'grok-4.7', 'kimi-k3', 'claude-mythos-5.2',
    ]);
  });

  it('stops at the first line that is not a quoted id', () => {
    const text = '  `model`: AI model\n    - "gpt-6-sol"\n    - Can also be set with --model\n    - "not-this-one"\n';
    expect(parseCopilotModels(text)).toEqual(['gpt-6-sol']);
  });

  it('drops ids that are not one safe token and keeps each id once', () => {
    const text = ['  `model`: AI model', '    - "gpt-6-sol"', '    - "--help"', '    - "two words"', '    - ""', '    - "a;b"', '    - "gpt-6-sol"', '    - "claude-haiku-5.5"'].join('\n');
    expect(parseCopilotModels(text)).toEqual(['gpt-6-sol', 'claude-haiku-5.5']);
  });

  it('finds nothing when there is no model setting', () => {
    expect(parseCopilotModels('')).toEqual([]);
    expect(parseCopilotModels('  `bannerStyle`: which artwork the startup banner uses; defaults to "mona".\n    - "mona" is the two-Mona pixel-art hi-five\n')).toEqual([]);
    expect(parseCopilotModels('error: unknown command "help"')).toEqual([]);
  });

  it('groups the ids by family, with unnamed families last under Other', () => {
    expect(groupCopilotModels(parseCopilotModels(HELP))).toEqual([
      { label: 'Claude', models: ['claude-sonnet-5.5', 'claude-opus-4.8-fast', 'claude-mythos-5.2'] },
      { label: 'GPT', models: ['gpt-6.2-sol', 'gpt-5.3-codex'] },
      { label: 'MAI', models: ['mai-code-1.1-flash'] },
      { label: 'Gemini', models: ['gemini-3.8-flash'] },
      { label: 'Grok', models: ['grok-4.7'] },
      { label: 'Other', models: ['kimi-k3'] },
    ]);
  });

  it('leaves Auto out of the groups, because it is always the first choice', () => {
    expect(AUTO_MODEL).toBe('auto');
    expect(groupCopilotModels([AUTO_MODEL, 'gpt-6-sol', 'gpt-6-sol'])).toEqual([{ label: 'GPT', models: ['gpt-6-sol'] }]);
    expect(groupCopilotModels([])).toEqual([]);
  });
});
