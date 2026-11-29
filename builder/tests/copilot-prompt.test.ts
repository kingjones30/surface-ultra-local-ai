import { describe, expect, it } from 'vitest';
import { buildPrompt, presetKeyLines } from '../src/copilot/prompt.js';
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
    expect(text).toContain('Change one preset setting at a time.');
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

  it('does not invent a gate report for a dry run', () => {
    const text = buildPrompt(recipe, null);
    expect(text).toContain('Not measured. This is a dry run.');
    expect(text).not.toContain('"status"');
    expect(text).not.toContain('"finishedAt"');
    expect(presetKeyLines().split('\n')).toHaveLength(Object.keys(ALLOWED_PRESET_KEYS).length);
  });
});
