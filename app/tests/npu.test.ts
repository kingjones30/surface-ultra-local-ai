import { describe, expect, it } from 'vitest';
import { computeNpuSteps, parseSetupProgress, type NpuFileState } from '../src/lib/npu';

const none: NpuFileState = { tensorRtUnpacked: false, venvPresent: false, weightsPresent: false, compiledPresent: false };
const all: NpuFileState = { tensorRtUnpacked: true, venvPresent: true, weightsPresent: true, compiledPresent: true };

describe('NPU step-state reader', () => {
  it('reports nothing done in preview, even if files would be present', () => {
    const { steps, allDone } = computeNpuSteps(all, { preview: true, hasZip: true });
    expect(allDone).toBe(false);
    expect(steps.every((s) => !s.done)).toBe(true);
  });

  it('reports nothing done when the read is unknown (null)', () => {
    const { steps, allDone } = computeNpuSteps(null, { preview: false, hasZip: false });
    expect(allDone).toBe(false);
    expect(steps.every((s) => !s.done)).toBe(true);
  });

  it('marks only TensorRT done when only it is unpacked', () => {
    const { steps, allDone } = computeNpuSteps({ ...none, tensorRtUnpacked: true }, { preview: false, hasZip: false });
    expect(steps[0].done).toBe(true);
    expect(steps[1].done).toBe(false);
    expect(steps[1].current).toBe(true);
    expect(steps[2].done).toBe(false);
    expect(allDone).toBe(false);
  });

  it('requires venv, weights and compiled files together for the setup step', () => {
    const partial = computeNpuSteps({ ...all, compiledPresent: false }, { preview: false, hasZip: true });
    expect(partial.steps[1].done).toBe(false);
    expect(partial.steps[1].detail).toContain('compiled NPU files');
    expect(partial.allDone).toBe(false);
  });

  it('is done only when every real file is present', () => {
    const { steps, allDone } = computeNpuSteps(all, { preview: false, hasZip: false });
    expect(allDone).toBe(true);
    expect(steps.map((s) => s.done)).toEqual([true, true, true]);
  });
});

describe('setup progress from script step lines', () => {
  it('waits before any numbered line', () => {
    expect(parseSetupProgress(['Surface Ultra NPU services - setup'])).toEqual(
      expect.objectContaining({ step: 0, pct: 0, done: false }),
    );
  });

  it('follows the highest numbered step line seen', () => {
    const p = parseSetupProgress(['1. Checking this PC ...', '2. NVIDIA TensorRT for Windows on Arm64', '4. cuDLA runtime ...']);
    expect(p.step).toBe(4);
    expect(p.pct).toBe(57);
    expect(p.label).toBe('cuDLA runtime');
    expect(p.done).toBe(false);
  });

  it('reaches 100 only on the final Done line', () => {
    const p = parseSetupProgress(['7. Compiling the NPU files ...', 'Done. The services work without the NPU too (CPU models):']);
    expect(p).toEqual(expect.objectContaining({ pct: 100, done: true }));
  });
});
