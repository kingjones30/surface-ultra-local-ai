import { kindGen, type BenchKind, type BenchRun } from './parse';

export interface HistoryPoint { at: number; value: number }
export interface CompareBar { recipe: string; measured: number | null; documented: number | null }

/** Runs must be oldest first. The last run for each recipe is the one compared. */
export function latestByRecipe(runs: BenchRun[]): BenchRun[] {
  const map = new Map<string, BenchRun>();
  for (const run of runs) map.set(run.recipe, run);
  return [...map.values()];
}

export function historyPoints(runs: BenchRun[], recipe: string, kind: BenchKind): HistoryPoint[] {
  const points: HistoryPoint[] = [];
  for (const run of runs) {
    if (run.recipe !== recipe) continue;
    const value = kindGen(run, kind);
    const at = Date.parse(run.at);
    if (value === null || Number.isNaN(at)) continue;
    points.push({ at, value });
  }
  return points;
}

export function compareKind(
  runs: BenchRun[],
  expected: Record<string, Partial<Record<BenchKind, number>>>,
  kind: BenchKind,
): CompareBar[] {
  return latestByRecipe(runs).map((run) => {
    const documented = expected[run.recipe]?.[kind];
    return {
      recipe: run.recipe,
      measured: kindGen(run, kind),
      documented: typeof documented === 'number' && Number.isFinite(documented) ? documented : null,
    };
  });
}
