import type { Page } from '../types';

export interface SetupInputs {
  preview: boolean;
  checkRan: boolean;
  wingetInstalled: Record<string, boolean>;
  enginePresent: boolean;
  modelsPresent: boolean;
  copilotConnected: boolean;
}

export const ESSENTIAL_IDS = ['GitHub.CopilotApp', 'GitHub.Copilot', 'Git.Git', 'Python.Python.3.13'];

/** Real per-step completion. Nothing is done in preview mode. */
export function computeStepDone(inputs: SetupInputs): Record<Page, boolean> {
  const none: Record<Page, boolean> = {
    welcome: false, home: false, check: false, essentials: false,
    engine: false, models: false, copilot: false, build: false, bench: false, voice: false, chat: false, docs: false, settings: false,
    library: false, 'copilot-center': false, palette: false, tour: false, monitor: false, doctor: false, dashboard: false,
    hermes: false, routing: false,
  };
  if (inputs.preview) return none;
  return {
    ...none,
    check: inputs.checkRan,
    essentials: ESSENTIAL_IDS.every((id) => inputs.wingetInstalled[id] === true),
    engine: inputs.enginePresent,
    models: inputs.modelsPresent,
    copilot: inputs.copilotConnected,
  };
}

/** What Copilot's own provider list says about step 5: true when a provider with models points at this router,
 *  false when the list was read and none does (or Copilot has no database yet), null when it could not be read. */
export function copilotLinked(answer: unknown): boolean | null {
  if (!answer || typeof answer !== 'object') return null;
  const r = answer as { ok?: unknown; missing?: unknown; providers?: unknown };
  if (r.ok !== true) return null;
  if (r.missing === true) return false;
  if (!Array.isArray(r.providers)) return null;
  return r.providers.some((p) => !!p && typeof p === 'object' && (p as { pointsAtRouter?: unknown }).pointsAtRouter === true
    && Array.isArray((p as { models?: unknown }).models) && ((p as { models: unknown[] }).models.length > 0));
}

/** Step 5: Copilot's real state when it could be read, else the flag the Connect button saved (issue #43: a model
 *  added by Build, Doctor or the scripts works in Copilot but never set the flag). */
export function copilotStepDone(linked: boolean | null, savedFlag: boolean): boolean {
  return linked ?? savedFlag;
}

/** Step 1 survives a restart: the check ran on this PC once (kept in the window's local storage). */
export const PC_CHECKED_KEY = 'superultra.pcChecked';
