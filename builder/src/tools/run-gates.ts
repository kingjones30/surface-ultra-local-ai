import { runGates } from '../gates/index.js';
import { getRecipe, loadSettings } from '../settings.js';
import type { GateId, GateReport } from '../types.js';

export async function runGatesTool(recipe: string, gates?: GateId[]): Promise<GateReport> {
  getRecipe(recipe, loadSettings());
  return runGates(recipe, gates ? { gates } : {});
}
