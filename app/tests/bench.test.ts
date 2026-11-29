import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { kindGen, parseBenchOutput, parseExpectedTokS, parsePrintedNumber, runId, type BenchRun } from '../electron/features/bench/parse';
import { compareKind, historyPoints, latestByRecipe } from '../electron/features/bench/series';
import { isBenchRun, listRuns, runsToCsv, runsToMarkdown, saveRun } from '../electron/features/bench/store';

const LINE = '    prose      gen   87.3 tok/s (86/89)   prompt   1,204 tok/s  draft accept 64%';
const EURO = 'codeEdit   gen   87,3 tok/s (1.204/1.205)   prompt   1.204 tok/s';

function run(partial: Partial<BenchRun> & Pick<BenchRun, 'id' | 'at' | 'recipe'>): BenchRun {
  return {
    exitCode: 0,
    stopped: false,
    kinds: {},
    error: null,
    engineBuild: 'llama-server b1',
    engineNote: null,
    driver: '580.88',
    driverNote: null,
    ...partial,
  };
}

describe('benchmark output', () => {
  it('parses tok/s, grouped samples, and draft acceptance as a fraction', () => {
    expect(parsePrintedNumber('1,234')).toBe(1234);
    expect(parsePrintedNumber('87,3')).toBe(87.3);
    expect(parsePrintedNumber('1.204', true)).toBe(1204);
    const parsed = parseBenchOutput([
      '\u001b[31mBenchmarking gemma\u001b[0m',
      LINE,
      EURO,
      '    longPrompt request failed',
    ].join('\n'));
    expect(parsed.kinds.prose).toMatchObject({ genTokS: 87.3, promptTokS: 1204, samples: [86, 89], draftAccept: 0.64, error: null });
    expect(parsed.kinds.codeEdit).toMatchObject({ genTokS: 87.3, promptTokS: 1204, samples: [1204, 1205], draftAccept: null });
    expect(parsed.kinds.longPrompt?.error).toBe('request failed');
    expect(parsed.kinds.longPrompt?.genTokS).toBeNull();
    expect(parsed.error).toBeNull();
  });

  it('keeps a real zero and records a router failure without inventing speeds', () => {
    const zero = parseBenchOutput('prose      gen    0.0 tok/s (0/0)   prompt       0 tok/s');
    expect(zero.kinds.prose?.genTokS).toBe(0);
    const down = parseBenchOutput("The router is not running at the saved address. Start it first.");
    expect(down.kinds).toEqual({});
    expect(down.error).toMatch(/router is not running/);
    expect(parseExpectedTokS({ expectedTokS: { prose: 87.3, extra: 1 } })).toEqual({ ok: true, expected: { prose: 87.3 } });
    expect(parseExpectedTokS({})).toEqual({ ok: true, expected: {} });
    expect(parseExpectedTokS({ expectedTokS: { prose: 'fast' } }).ok).toBe(false);
  });
});

describe('benchmark history store', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });

  it('saves, lists, and exports only this folder of runs', () => {
    dir = mkdtempSync(join(tmpdir(), 'bench-'));
    const first = run({
      id: runId('2026-01-02T03:04:05.000Z', 'gemma-4'),
      at: '2026-01-02T03:04:05.000Z',
      recipe: 'gemma-4',
      kinds: { prose: { genTokS: 10, promptTokS: 20, samples: [9, 11], draftAccept: 0.641, error: null } },
    });
    const second = run({
      id: runId('2026-02-02T03:04:05.000Z', 'muse'),
      at: '2026-02-02T03:04:05.000Z',
      recipe: 'muse',
      error: 'Stopped before the benchmark finished.',
      stopped: true,
      kinds: {},
    });
    saveRun(dir, first);
    saveRun(dir, second);
    expect(listRuns(dir).map((item) => item.recipe)).toEqual(['gemma-4', 'muse']);
    const csv = runsToCsv(listRuns(dir));
    expect(csv.split('\n')[0]).toContain('prose_tok_s');
    expect(csv).toContain('10,20,64.1');
    expect(csv).toContain('Stopped before the benchmark finished.');
    const md = runsToMarkdown(listRuns(dir), { 'gemma-4': { prose: 87.3 }, muse: {} });
    expect(md).toContain('| gemma-4 | 10 |');
    expect(md).toContain('| gemma-4 | 87.3 |  |  |');
    expect(md).toContain('| muse |  |  |  |');
    expect(isBenchRun({ ...first, recipe: '../secret' })).toBe(false);
    expect(() => saveRun(dir, { ...first, recipe: '../secret' })).toThrow(/Refusing/);
  });

  it('compares the latest run on this PC with documented speeds, and omits a missing bar', () => {
    const older = run({ id: 'a', at: '2026-01-01T00:00:00.000Z', recipe: 'gemma-4', kinds: { prose: { genTokS: 1, promptTokS: null, samples: [], draftAccept: null, error: null } } });
    const newer = run({ id: 'b', at: '2026-02-01T00:00:00.000Z', recipe: 'gemma-4', kinds: { prose: { genTokS: 0, promptTokS: null, samples: [], draftAccept: null, error: null } } });
    const other = run({ id: 'c', at: '2026-01-15T00:00:00.000Z', recipe: 'qwen', kinds: { codeEdit: { genTokS: 4, promptTokS: null, samples: [], draftAccept: null, error: null } } });
    const runs = [older, other, newer];
    expect(latestByRecipe(runs).map((item) => item.id)).toEqual(['b', 'c']);
    expect(historyPoints(runs, 'gemma-4', 'prose').map((point) => point.value)).toEqual([1, 0]);
    expect(kindGen(newer, 'prose')).toBe(0);
    expect(kindGen(newer, 'codeEdit')).toBeNull();
    const bars = compareKind(runs, { 'gemma-4': { prose: 87.3 } }, 'prose');
    expect(bars).toEqual([
      { recipe: 'gemma-4', measured: 0, documented: 87.3 },
      { recipe: 'qwen', measured: null, documented: null },
    ]);
  });
});
