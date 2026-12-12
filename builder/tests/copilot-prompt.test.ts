import { describe, expect, it } from 'vitest';
import { buildPrompt, presetKeyLines, TROUBLESHOOTING } from '../src/copilot/prompt.js';
import { AGENT_TOOL_NAMES } from '../src/copilot/tools.js';
import { getRecipe } from '../src/settings.js';
import { ALLOWED_PRESET_KEYS, type GateReport, type PresetKey } from '../src/types.js';

const recipe = getRecipe('gemma-4-26b-a4b-fast');

function failedReport(): GateReport {
  return {
    recipe: recipe.id,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    pass: false,
    gates: [
      {
        id: 'speed',
        status: 'fail',
        measured: {},
        threshold: {},
        detail: 'below the catalog standard',
        durationMs: 0,
      },
    ],
  };
}

describe('buildPrompt', () => {
  it('includes the catalog summary, the gate report, the rules, and every preset key', () => {
    const report = failedReport();
    const text = buildPrompt(recipe, report);
    expect(text).toContain('gemma-4-26b-a4b-fast');
    expect(text).toContain('Gemma 4 26B-A4B fast');
    expect(text).toContain(recipe.summary);
    expect(text).toContain('code edit 285.8 tok/s');
    expect(text).toContain('Gemma4-26b-NVFP4Q8.gguf');
    expect(text).not.toContain(recipe.files[0]!.sha256);
    expect(text).toContain(JSON.stringify(report, null, 2));
    expect(text).toContain('Change one preset setting at a time, so each run_gates shows what that change did.');
    expect(text).toContain(TROUBLESHOOTING);
    expect(text).toContain('Call run_gates after each change.');
    expect(text).toContain('Call get_preset before you change anything');
    expect(text).toContain('Never claim success yourself.');
    expect(text).toContain('Use only these super-ultra-builder tools:');
    expect(text).toContain('set_preset_value');
    for (const key of Object.keys(ALLOWED_PRESET_KEYS) as PresetKey[]) {
      expect(text).toContain(`- ${key}:`);
    }
    expect(text).toContain('integer from 8192 to 262144');
    expect(text).toContain('"ngram-simple,draft-mtp"');
    expect(text).toContain('Any other preset key is rejected.');
  });

  it('gives troubleshooting starting points that use only the tools and settings the agent has', () => {
    expect(TROUBLESHOOTING).toContain('These are starting points, not a script.');
    for (const gate of ['files', 'router', 'load', 'chat or long-answer', 'prompt-cache', 'speed', 'quality', 'copilot']) {
      expect(TROUBLESHOOTING, gate).toContain(`- ${gate} gate`);
    }
    // Every tool it names is one the agent can call.
    const tools = new Set(TROUBLESHOOTING.match(/\b[a-z]+_[a-z_]+\b/g) ?? []);
    expect(tools.size).toBeGreaterThan(5);
    for (const tool of tools) expect(AGENT_TOOL_NAMES as readonly string[], tool).toContain(tool);
    // Every setting it suggests is an allowed key with an allowed value.
    const suggested: [PresetKey, string | number][] = [
      ['ctx-size', 131072], ['ctx-size', 65536], ['ctx-size', 32768], ['ubatch-size', 512], ['ubatch-size', 1024], ['ubatch-size', 2048],
      ['cache-type-k', 'q8_0'], ['cache-type-v', 'q8_0'], ['cache-type-k', 'f16'], ['cache-type-v', 'f16'],
      ['spec-type', 'none'], ['flash-attn', 'off'], ['flash-attn', 'on'], ['image-min-tokens', 1024], ['image-min-tokens', 2048],
    ];
    for (const [key, value] of suggested) {
      const spec = ALLOWED_PRESET_KEYS[key];
      if (spec.kind === 'int') expect(typeof value === 'number' && value >= spec.min && value <= spec.max, `${key} ${value}`).toBe(true);
      else expect((spec.values as readonly (string | number)[]).includes(value), `${key} ${value}`).toBe(true);
    }
    // check_pc really reports the fields it points to.
    for (const field of ['engineFound', 'engineVersion', 'engineProblem', 'modelBudgetGB']) expect(TROUBLESHOOTING).toContain(field);
  });

  it('matches the words the tools and gates really print, for each failure seen on 2026-12-11', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const root = path.resolve(__dirname, '..', '..');
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
    // A removed file (Qwen4): Get-Model.ps1 and the app's downloader print "moved or removed" and the HTTP status.
    expect(read('scripts/Get-Model.ps1')).toContain('The publisher moved or removed this file');
    expect(TROUBLESHOOTING).toMatch(/"HTTP 401".*"moved or removed".*check_recipe_files.*use_recipe_file.*download_recipe/s);
    // A dropped connection (Inkling): Get-Model.ps1 gives up with "no data arrived".
    expect(read('scripts/Get-Model.ps1')).toContain('no data arrived in');
    expect(TROUBLESHOOTING).toContain('"no data arrived"');
    // A router started before the recipe was downloaded (back-to-back builds): the gate's own sentence.
    const gateText = read('builder/src/gates/service.ts');
    expect(gateText).toContain('It is in config/local-models.ini, so the running router has an older copy');
    expect(TROUBLESHOOTING).toContain('"It is in config/local-models.ini, so the running router has an older copy": call start_router');
    expect(TROUBLESHOOTING).toContain('start_router with restart true');
    expect(TROUBLESHOOTING).not.toContain('fix the files gate first');
    // An image read wrong (Qwen3.8): the quality gate's words and the setting that fixed it.
    expect(gateText).toContain('vision text did not contain HERON 6274');
    expect(TROUBLESHOOTING).toContain('Set image-min-tokens 1024');
  });

  it('does not invent a gate report for a dry run', () => {
    const text = buildPrompt(recipe, null);
    expect(text).toContain('Not measured. This is a dry run.');
    expect(text).not.toContain('"status"');
    expect(text).not.toContain('"finishedAt"');
    expect(presetKeyLines().split('\n')).toHaveLength(Object.keys(ALLOWED_PRESET_KEYS).length);
  });
});
