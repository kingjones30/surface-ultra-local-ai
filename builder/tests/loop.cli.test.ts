import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { runGates } = vi.hoisted(() => ({
  runGates: vi.fn(async () => {
    throw new Error('gate runner unavailable');
  }),
}));

vi.mock('../src/gates/index.js', () => ({ runGates }));

import { main, parseArgs } from '../src/cli.js';
import { loadSettings } from '../src/settings.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function capture() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  return { stdout, stderr };
}

describe('parseArgs', () => {
  it('applies the documented defaults', () => {
    const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'any-model']);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.request.kind !== 'run') throw new Error('expected a run request');
    expect(parsed.request.options).toEqual({
      recipe: 'gemma-4-26b-a4b-fast',
      model: 'any-model',
      maxAttempts: 5,
      timeBudgetMin: 90,
      registerCopilot: true,
      dryRun: false,
      localAgent: false,
    });
  });

  it('reads equals-form flags and the switches', () => {
    const parsed = parseArgs([
      'run',
      '--recipe=gemma-4-26b-a4b-fast',
      '--model=any-model',
      '--max-attempts=2',
      '--time-budget=30',
      '--no-register',
      '--dry-run',
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.request.kind !== 'run') throw new Error('expected a run request');
    expect(parsed.request.options.maxAttempts).toBe(2);
    expect(parsed.request.options.timeBudgetMin).toBe(30);
    expect(parsed.request.options.registerCopilot).toBe(false);
    expect(parsed.request.options.dryRun).toBe(true);
  });

  it('rejects a local agent that is not the recipe being tuned', () => {
    const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'other', '--local-agent']);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toContain('--local-agent requires --model gemma-4-26b-a4b-fast');
  });

  it('lets gates take only --recipe', () => {
    const ok = parseArgs(['gates', '--recipe', 'gemma-4-26b-a4b-fast']);
    expect(ok).toEqual({ ok: true, request: { kind: 'gates', recipe: 'gemma-4-26b-a4b-fast' } });
    for (const flag of ['--model', 'x', '--dry-run', '--max-attempts', '1', '--no-register', '--local-agent']) {
      const parsed = parseArgs(['gates', '--recipe', 'gemma-4-26b-a4b-fast', flag]);
      expect(parsed.ok).toBe(false);
    }
  });

  it('rejects a missing model and a non-numeric budget', () => {
    expect(parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast']).ok).toBe(false);
    const budget = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'any-model', '--time-budget', '90m']);
    expect(budget.ok).toBe(false);
  });

  it('takes a builder model instead of a Copilot model', () => {
    const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--builder-model', 'lfm3-1.7b-fast']);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.request.kind !== 'run') throw new Error('expected a run request');
    expect(parsed.request.options.builderModel).toBe('lfm3-1.7b-fast');
  });

  it('rejects a builder model that is the recipe being built', () => {
    const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--builder-model', 'gemma-4-26b-a4b-fast']);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toContain('cannot fix itself');
  });

  it('rejects --builder-model combined with --local-agent', () => {
    const parsed = parseArgs([
      'run', '--recipe', 'gemma-4-26b-a4b-fast', '--builder-model', 'lfm3-1.7b-fast', '--local-agent', '--model', 'gemma-4-26b-a4b-fast',
    ]);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toContain('cannot be combined');
  });

  it('parses builder-eval with the recipe defaulting to the model', () => {
    const parsed = parseArgs(['builder-eval', '--model', 'lfm3-1.7b-fast']);
    expect(parsed).toEqual({ ok: true, request: { kind: 'builder-eval', model: 'lfm3-1.7b-fast', recipe: 'lfm3-1.7b-fast', mode: 'both', json: false } });
    const withRecipe = parseArgs(['builder-eval', '--model', 'lfm3-1.7b-fast', '--recipe', 'gemma-4-26b-a4b-fast']);
    expect(withRecipe).toEqual({
      ok: true, request: { kind: 'builder-eval', model: 'lfm3-1.7b-fast', recipe: 'gemma-4-26b-a4b-fast', mode: 'both', json: false },
    });
    const guided = parseArgs(['builder-eval', '--model', 'lfm3-1.7b-fast', '--mode', 'guided', '--json']);
    expect(guided).toEqual({
      ok: true, request: { kind: 'builder-eval', model: 'lfm3-1.7b-fast', recipe: 'lfm3-1.7b-fast', mode: 'guided', json: true },
    });
    expect(parseArgs(['builder-eval']).ok).toBe(false);
    expect(parseArgs(['builder-eval', '--model', 'x', '--mode', 'wrong']).ok).toBe(false);
  });

  it('parses a script deploy: no model, no attempts', () => {
    const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--script']);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.request.kind !== 'run') throw new Error('expected a run request');
    expect(parsed.request.options).toEqual({
      recipe: 'gemma-4-26b-a4b-fast',
      model: '',
      maxAttempts: 0,
      timeBudgetMin: 90,
      registerCopilot: true,
      dryRun: false,
      localAgent: false,
      script: true,
    });
    const timed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--script', '--time-budget', '30', '--dry-run']);
    expect(timed.ok && timed.request.kind === 'run' && timed.request.options.timeBudgetMin === 30 && timed.request.options.dryRun).toBe(true);
  });

  it('rejects a script deploy combined with a model or repair flags', () => {
    for (const extra of [['--model', 'm'], ['--builder-model', 'lfm3-1.7b-fast'], ['--local-agent'], ['--max-attempts', '2'], ['--tune-speed']]) {
      const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--script', ...extra]);
      expect(parsed.ok, extra.join(' ')).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.message).toContain('--script asks no model');
    }
    expect(parseArgs(['gates', '--recipe', 'gemma-4-26b-a4b-fast', '--script']).ok).toBe(false);
  });

  it('parses --builder-mode agent|guided|auto and rejects the rest', () => {
    for (const mode of ['agent', 'guided', 'auto']) {
      const parsed = parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--builder-model', 'lfm3-1.7b-fast', '--builder-mode', mode]);
      expect(parsed.ok, mode).toBe(true);
      if (!parsed.ok || parsed.request.kind !== 'run') continue;
      expect(parsed.request.options.builderMode).toBe(mode);
    }
    expect(parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'm', '--builder-mode', 'auto']).ok).toBe(true);
    expect(parseArgs(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--builder-model', 'lfm3-1.7b-fast', '--builder-mode', 'wrong']).ok).toBe(false);
  });
});

describe('main', () => {
  it('prints the dry-run plan and command and writes nothing', async () => {
    const agent = path.join(loadSettings().stateDir, 'agent', 'dry-run');
    const before = fs.existsSync(agent);
    const io = capture();
    const code = await main(['run', '--recipe', 'gemma-4-26b-a4b-fast', '--model', 'any-model', '--dry-run']);
    expect(code).toBe(0);
    const err = io.stderr.join('');
    const out = io.stdout.join('');
    expect(err).toContain('Plan for gemma-4-26b-a4b-fast');
    expect(err).toContain('copilot -C');
    expect(err).toContain('--model any-model');
    expect(err).toContain('--additional-mcp-config @mcp-config.json');
    expect(err).toContain('--disable-builtin-mcps');
    expect(err).toContain('mcp:super-ultra-builder-check_pc');
    expect(err).toContain('Dry run: nothing was changed.');
    expect(out).toContain('"type":"step"');
    expect(out).toContain('"step":"dry-run"');
    expect(out).toContain('"type":"done"');
    expect(out).toContain('Dry run: nothing was changed');
    expect(fs.existsSync(agent)).toBe(before);
    expect(fs.existsSync(path.join(agent, 'mcp-config.json'))).toBe(false);
  }, 30_000);

  it('returns 2 for an unknown recipe', async () => {
    const io = capture();
    const code = await main(['run', '--recipe', 'no-such-recipe', '--model', 'any-model', '--dry-run']);
    expect(code).toBe(2);
    expect(io.stderr.join('')).toContain("No recipe named 'no-such-recipe'");
  });

  it('returns 1 when gates throws', async () => {
    const io = capture();
    const code = await main(['gates', '--recipe', 'gemma-4-26b-a4b-fast']);
    expect(code).toBe(1);
    expect(runGates).toHaveBeenCalledWith('gemma-4-26b-a4b-fast');
    expect(io.stderr.join('')).toContain('gate runner unavailable');
  });
});
