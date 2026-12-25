import { describe, expect, it } from 'vitest';
import { copilotLinked, copilotStepDone, computeStepDone, ESSENTIAL_IDS } from '../src/lib/setupState';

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

describe('copilotLinked (issue #43: step 5 from Copilot itself)', () => {
  const provider = (pointsAtRouter: boolean, models = 1) => ({ id: 'p', pointsAtRouter, models: Array.from({ length: models }, (_, i) => ({ modelId: `m${i}` })) });

  it('is done when a provider with a model points at this router, however it was added', () => {
    expect(copilotLinked({ ok: true, missing: false, providers: [provider(false), provider(true)] })).toBe(true);
  });
  it('is not done when no provider points here, or the one that does has no models', () => {
    expect(copilotLinked({ ok: true, missing: false, providers: [provider(false)] })).toBe(false);
    expect(copilotLinked({ ok: true, missing: false, providers: [provider(true, 0)] })).toBe(false);
    expect(copilotLinked({ ok: true, missing: true, providers: [] })).toBe(false);
  });
  it('is unknown when the list could not be read, so the saved flag decides', () => {
    expect(copilotLinked({ ok: false, missing: false, providers: [], error: 'Python was not found' })).toBeNull();
    expect(copilotLinked(undefined)).toBeNull();
    expect(copilotStepDone(null, true)).toBe(true);
    expect(copilotStepDone(null, false)).toBe(false);
  });
  it("trusts Copilot's real state over the saved flag", () => {
    expect(copilotStepDone(true, false)).toBe(true);
    expect(copilotStepDone(false, true)).toBe(false);
  });
});
