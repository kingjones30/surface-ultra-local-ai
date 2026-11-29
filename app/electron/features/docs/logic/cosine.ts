export interface ScoredIndex { index: number; score: number }

export function cosineTopK(query: Float32Array, vectors: Float32Array, dim: number, k: number): ScoredIndex[] {
  if (k <= 0 || dim <= 0 || query.length !== dim) return [];
  const rows = Math.floor(vectors.length / dim);
  let queryNorm = 0;
  for (let j = 0; j < dim; j++) queryNorm += query[j] * query[j];
  queryNorm = Math.sqrt(queryNorm);
  const scored: ScoredIndex[] = [];
  for (let i = 0; i < rows; i++) {
    let dot = 0;
    let rowNorm = 0;
    const offset = i * dim;
    for (let j = 0; j < dim; j++) {
      const value = vectors[offset + j];
      dot += query[j] * value;
      rowNorm += value * value;
    }
    const denom = queryNorm * Math.sqrt(rowNorm);
    scored.push({ index: i, score: denom === 0 ? 0 : dot / denom });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, Math.min(k, scored.length));
}
