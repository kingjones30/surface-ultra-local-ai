import { describe, expect, it } from 'vitest';
import { computeStepDone, ESSENTIAL_IDS } from '../src/lib/setupState';

const allInstalled = Object.fromEntries(ESSENTIAL_IDS.map((id) => [id, true]));

describe('setup stepper real state', () => {
  it('marks nothing done in preview mode', () => {
    const done = computeStepDone({ preview: true, checkRan: true, wingetInstalled: allInstalled, enginePresent: true, modelsPresent: true, copilotConnected: true });
    expect(Object.values(done).every((v) => v === false)).toBe(true);
  });
  it('requires every essential before Essentials is done', () => {
    const partial = { ...allInstalled, 'Git.Git': false };
    expect(computeStepDone({ preview: false, checkRan: false, wingetInstalled: partial, enginePresent: false, modelsPresent: false, copilotConnected: false }).essentials).toBe(false);
    expect(computeStepDone({ preview: false, checkRan: false, wingetInstalled: allInstalled, enginePresent: false, modelsPresent: false, copilotConnected: false }).essentials).toBe(true);
  });
  it('maps each input to only its own step', () => {
    const done = computeStepDone({ preview: false, checkRan: true, wingetInstalled: {}, enginePresent: true, modelsPresent: false, copilotConnected: true });
    expect(done.check).toBe(true);
    expect(done.engine).toBe(true);
    expect(done.models).toBe(false);
    expect(done.copilot).toBe(true);
    expect(done.essentials).toBe(false);
  });
});
