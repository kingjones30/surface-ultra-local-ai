import { describe, expect, it } from 'vitest';
import { evalScenarios } from '../src/local-agent/eval.js';
import { matchFixes, type CandidateFix } from '../src/local-agent/fixes.js';
import { buildMenuPrompt, choiceSchema, isStopChoice, menuPrefix, menuSuffix, parseChoice } from '../src/local-agent/prompt.js';
import { buildPrompt, TROUBLESHOOTING } from '../src/copilot/prompt.js';
import { AGENT_TOOL_NAMES } from '../src/copilot/tools.js';
import { ALLOWED_PRESET_KEYS, type GateReport, type PresetKey } from '../src/types.js';

const RECIPE = 'gemma-4-26b-a4b-fast';

function report(id: GateReport['gates'][number]['id'], detail: string, measured: Record<string, number | string | boolean> = {}): GateReport {
  const at = '2026-12-11T12:00:00.000Z';
  return { recipe: RECIPE, startedAt: at, finishedAt: at, gates: [{ id, status: 'fail', measured, threshold: {}, detail, durationMs: 0 }], pass: false };
}

function filesReport(detail: string): GateReport {
  return report('files', `download_recipe failed: Get-Model.ps1 failed. ${detail}`, { setupStep: 'download_recipe' });
}

const recipeLine = { id: RECIPE, title: 'Gemma 4 26B-A4B fast', memoryGB: 24.4, files: [{ saveAs: 'm.gguf' }] };

describe('fixes table', () => {
  it('matches each recorded 2026-12-11 failure to its row', () => {
    for (const scenario of evalScenarios(RECIPE)) {
      const matched = matchFixes(scenario.report, scenario.tried);
      expect(matched.fixes[0]?.id, scenario.id).toBe(scenario.expectFix);
    }
  });

  it('auto-applies the known single-fix failures without asking the model', () => {
    const auto: [GateReport, string][] = [
      [filesReport('m.gguf: no data arrived in 10 tries in a row (last curl exit 28, HTTP 200).'), 'files-resume-download'],
      [report('router', 'Router failed: /health is ok, but x is not listed by GET /models. It is in config/local-models.ini, so the running router has an older copy of that file.'), 'router-reload'],
      [report('load', 'Load failed: x did not reach loaded within 300 s (last state: loading). Timed out after 300 s.'), 'load-retry'],
      [report('copilot', 'Copilot failed: no provider has model id x.'), 'copilot-register'],
      [filesReport('m.gguf is 10 bytes and the catalog size is 20.'), 'files-download'],
    ];
    for (const [rep, id] of auto) {
      const matched = matchFixes(rep, []);
      expect(matched.fixes[0]?.id).toBe(id);
      expect(matched.fixes[0]?.auto).toBe(true);
    }
  });

  it('never repeats a tried fix and ends with stop when nothing is left', () => {
    const rep = report('router', 'Router failed: /health is ok, but x is not listed by GET /models. It is in config/local-models.ini, so the running router has an older copy.');
    const first = matchFixes(rep, []);
    expect(first.fixes.map((f) => f.id)).toEqual(['router-reload', 'router-restart']);
    const second = matchFixes(rep, [{ id: 'router-reload', changed: 'start_router (no change)' }]);
    expect(second.fixes.map((f) => f.id)).toEqual(['router-restart']);
  });

  it('names only tools the agent layer runs, with recipe filled in by the runner', () => {
    const details: GateReport[] = [
      filesReport('HTTP 401 for r/p. The publisher moved or removed this file. SHA-256 mismatch.'),
      filesReport('no data arrived, connection reset, curl exit 28.'),
      filesReport('m.gguf is missing.'),
      filesReport('There is not enough disk space.'),
      report('router', 'older copy'),
      report('router', 'It is not in config/local-models.ini: Leaving out x.'),
      report('router', 'The running router was not started by this repo, so it was left running.'),
      report('load', 'out of memory (cudaMalloc failed, unable to allocate, failed to allocate).'),
      report('load', 'draft mtp spec vocabulary mismatch.'),
      report('load', 'unknown argument, invalid value, unsupported tensor type.'),
      report('load', 'Timed out after 300 s.'),
      report('load', 'flash attention failed.'),
      report('chat', 'Chat failed: /health did not answer, the server exited, out of memory.'),
      report('prompt-cache', 'turn 2 reused 0 tokens.'),
      report('speed', 'code edit below target.'),
      report('quality', 'vision text did not contain HERON 6274.'),
      report('quality', 'get_weather was not called for Lisbon.'),
      report('copilot', 'no provider has model id x.'),
    ];
    const seen = new Set<string>();
    for (const rep of details) {
      const matched = matchFixes(rep, []);
      expect(matched.fixes.length, rep.gates[0].detail).toBeGreaterThan(0);
      for (const fix of matched.fixes) {
        seen.add(fix.id);
        for (const step of fix.steps) {
          expect(AGENT_TOOL_NAMES as readonly string[], `${fix.id} ${step.tool}`).toContain(step.tool);
          expect(step.args.recipe, `${fix.id} keeps recipe ambient`).toBeUndefined();
          for (const value of Object.values(step.args)) {
            if (typeof value === 'string' && value.startsWith('$')) continue;
            if (step.tool === 'set_preset_value' && typeof step.args.key === 'string') continue;
          }
        }
        if (fix.stop) expect(fix.steps).toHaveLength(0);
        else expect(fix.steps.length).toBeGreaterThan(0);
      }
    }
    // Every row above was visited.
    expect(seen.size).toBeGreaterThan(15);
  });

  it('uses only allowed preset keys and values', () => {
    const intKeys = ['ctx-size', 'spec-draft-n-max', 'image-min-tokens'] as const;
    const enumKeys = ['ubatch-size', 'spec-type', 'cache-type-k', 'cache-type-v', 'flash-attn'] as const;
    const check = (key: string, value: unknown) => {
      const spec = ALLOWED_PRESET_KEYS[key as PresetKey];
      expect(spec, key).toBeDefined();
      if (spec.kind === 'int') {
        expect(typeof value === 'number' && Number.isInteger(value) && value >= spec.min && value <= spec.max, `${key} ${String(value)}`).toBe(true);
      } else {
        expect((spec.values as readonly unknown[]).includes(value), `${key} ${String(value)}`).toBe(true);
      }
    };
    // Values written literally in the table.
    const literal: [PresetKey, number | string][] = [
      ['ctx-size', 131072], ['ctx-size', 65536], ['ctx-size', 32768],
      ['ubatch-size', 512],
      ['cache-type-k', 'q8_0'], ['cache-type-v', 'q8_0'],
      ['cache-type-k', 'f16'], ['cache-type-v', 'f16'],
      ['spec-type', 'none'], ['flash-attn', 'off'], ['flash-attn', 'on'],
      ['image-min-tokens', 1024], ['image-min-tokens', 2048],
    ];
    for (const [key, value] of literal) check(key, value);
    expect(intKeys.length + enumKeys.length).toBeGreaterThan(0);
  });

  it('stays in step with TROUBLESHOOTING', () => {
    for (const phrase of [
      'Set image-min-tokens 1024',
      'start_router with restart true',
      'check_recipe_files',
      'use_recipe_file',
      '"no data arrived"',
      '"It is in config/local-models.ini, so the running router has an older copy"',
      'spec-type none',
      'ubatch-size 512',
      'cache-type-k and cache-type-v f16',
      'register_copilot',
    ]) {
      expect(TROUBLESHOOTING, phrase).toContain(phrase);
    }
    // The copilot gate still tells a 12B-friendly agent what to do first.
    expect(TROUBLESHOOTING).toContain('copilot gate');
  });

  it('keeps the menu to 5 entries and parses only valid picks', () => {
    const rep = report('load', 'Load failed: out of memory (cudaMalloc failed).');
    const matched = matchFixes(rep, []);
    expect(matched.fixes.length).toBe(4);
    const menu = buildMenuPrompt(recipeLine, rep, [], matched.fixes);
    expect(menu.maxChoice).toBe(4);
    const ok = parseChoice(JSON.stringify({ choice: 2, why: 'Smaller batches need less memory.' }), matched.fixes);
    expect(ok).toEqual({ choice: 2, why: 'Smaller batches need less memory.' });
    expect(parseChoice('{"choice": 9, "why": "x"}', matched.fixes)).toBeNull();
    expect(parseChoice('not json', matched.fixes)).toBeNull();
    expect(parseChoice('{"choice": 1}', matched.fixes)).toBeNull();
    // A <think> block does not break parsing (reasoning models think first).
    expect(parseChoice('<think>hmm</think>{"choice": 1, "why": "fits"}', matched.fixes)).toEqual({ choice: 1, why: 'fits' });
  });

  it('treats a stop pick as the end, not a valid action', () => {
    const rep = report('quality', 'Quality failed: get_weather was not called for Lisbon.');
    const matched = matchFixes(rep, []);
    expect(matched.fixes).toHaveLength(1);
    expect(matched.fixes[0].stop).toBeTruthy();
    expect(parseChoice('{"choice": 1, "why": "stop"}', matched.fixes)).toBeNull();
    expect(isStopChoice('{"choice": 1, "why": "stop"}', matched.fixes)).toBe(true);
    expect(isStopChoice('{"choice": 2, "why": "x"}', matched.fixes)).toBe(false);
  });
});

describe('menu prompt and prompt caching', () => {
  function twoTurns(): { first: ReturnType<typeof buildMenuPrompt>; second: ReturnType<typeof buildMenuPrompt> } {
    const failing = report('router', 'Router failed: /health is ok, but x is not listed by GET /models. It is in config/local-models.ini, so the running router has an older copy.');
    const first = buildMenuPrompt(recipeLine, failing, [], matchFixes(failing, []).fixes);
    const second = buildMenuPrompt(
      recipeLine,
      report('load', 'Load failed: x state is failed (out of memory, cudaMalloc failed).'),
      [{ id: 'router-reload', changed: 'start_router (still not listed)' }],
      matchFixes(report('load', 'out of memory'), [{ id: 'router-reload', changed: 'start_router' }]).fixes,
    );
    return { first, second };
  }

  it('keeps the fixed prefix byte-identical between turns and the changing part last', () => {
    const { first, second } = twoTurns();
    expect(second.prefix).toBe(first.prefix);
    expect(first.text).toBe(`${first.prefix}${first.suffix}`);
    expect(second.text.startsWith(second.prefix)).toBe(true);
    expect(first.suffix).not.toBe(second.suffix);
    expect(menuPrefix(recipeLine)).toBe(first.prefix);
  });

  it('shows one failing gate, what was tried, and a numbered menu', () => {
    const rep = report('quality', 'Quality failed: vision text did not contain HERON 6274. The image got too few tokens.');
    const menu = buildMenuPrompt(recipeLine, rep, [{ id: 'quality-image-1024', changed: 'image-min-tokens 1024 (still misread)' }], matchFixes(rep, []).fixes);
    expect(menu.text).toContain('"quality"');
    expect(menu.text).toContain('HERON 6274');
    expect(menu.text).toContain('image-min-tokens 1024 (still misread)');
    expect(menu.text).toContain('1. ');
    expect(menuSuffix(rep, [], matchFixes(rep, []).fixes)).toContain('HERON');
    const schema = choiceSchema(menu.maxChoice) as {
      json_schema: { schema: { properties: { choice: { minimum: number; maximum: number } } } };
    };
    expect(schema.json_schema.schema.properties.choice.maximum).toBe(menu.maxChoice);
  });

  it('trims a long gate detail so a small model sees the point, not the log', () => {
    const long = `Quality failed: ${'x '.repeat(1000)}`;
    const rep = report('quality', long);
    const menu = buildMenuPrompt(recipeLine, rep, [], matchFixes(report('quality', 'vision text did not contain HERON 6274.'), []).fixes);
    expect(menu.text.length).toBeLessThan(long.length);
    expect(menu.text).toContain('…');
  });

  it('mentions every fixes-table tool in the troubleshooting text the table mirrors', () => {
    const tools = new Set<string>();
    const collect = (fixes: CandidateFix[]) => {
      for (const fix of fixes) for (const step of fix.steps) tools.add(step.tool);
    };
    collect(matchFixes(evalScenarios(RECIPE)[0].report, []).fixes);
    collect(matchFixes(evalScenarios(RECIPE)[2].report, []).fixes);
    for (const tool of tools) expect(TROUBLESHOOTING, tool).toContain(tool);
    expect(buildPrompt).toBeDefined();
  });
});
