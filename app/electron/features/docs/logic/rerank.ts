export interface RerankRow { index: number; score: number }
export interface MappedRank { chunkIndex: number; score: number }

/** `results` indexes the candidate list, not the whole collection. */
export function mapRerank(candidateChunkIndexes: number[], results: RerankRow[], keep: number): MappedRank[] {
  if (keep <= 0) return [];
  const sorted = [...results].sort((a, b) => b.score - a.score || a.index - b.index);
  const out: MappedRank[] = [];
  const seen = new Set<number>();
  for (const row of sorted) {
    if (!Number.isInteger(row.index) || row.index < 0 || row.index >= candidateChunkIndexes.length) continue;
    const chunkIndex = candidateChunkIndexes[row.index];
    if (seen.has(chunkIndex)) continue;
    seen.add(chunkIndex);
    out.push({ chunkIndex, score: row.score });
    if (out.length >= keep) break;
  }
  return out;
}
