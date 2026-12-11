import { runGates } from '../gates/index.js';
import { getRecipe, loadSettings } from '../settings.js';
import type { GateId, GateReport } from '../types.js';

// The Copilot agent measures through this tool, in the same process as the build. When the user asked Copilot to tune
// speed, the agent must see a slow reading as a failure too, or it would stop at a speed that only warns.
let strictSpeed = false;

export function setToolStrictSpeed(value: boolean): void {
  strictSpeed = value;
}

export async function runGatesTool(recipe: string, gates?: GateId[]): Promise<GateReport> {
  getRecipe(recipe, loadSettings());
  const opts: { gates?: GateId[]; strictSpeed?: boolean } = gates ? { gates } : {};
  if (strictSpeed) opts.strictSpeed = true;
  return runGates(recipe, opts);
}
