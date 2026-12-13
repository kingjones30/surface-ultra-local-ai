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
    hermes: false,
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
