// Whether the GitHub Copilot app is open. Rollback restores its database only when this is false.
import { countCopilotProcesses } from './run-script.js';

export type CopilotOpenState = boolean | 'unknown';

/** True when the app is open, false when it is closed, 'unknown' when the check did not succeed. */
export function copilotAppOpenState(): CopilotOpenState {
  const count = countCopilotProcesses();
  if (count === null) return 'unknown';
  return count > 0;
}
