// Gate runner entry point (lane B replaces this stub). Contract: measure, never trust the model's word.
import type { GateId, GateReport, RecipeId } from '../types.js';

export async function runGates(recipe: RecipeId, opts: { gates?: GateId[] } = {}): Promise<GateReport> {
  void opts;
  throw new Error(`runGates(${recipe}) is not implemented yet`);
}
