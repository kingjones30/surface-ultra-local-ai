/** Pure readers for the Voice & Search (NPU) screen: step state from real file
 * existence, and setup progress from Setup-NPU.ps1's numbered step lines.
 * No I/O here — Electron reports which paths exist, these functions say
 * what that means, so the mapping is testable without touching the disk. */

export const TENSORRT_DOWNLOAD_URL = 'https://developer.nvidia.com/tensorrt/download';

/** Measured headline numbers, copied unchanged from docs/npu.md. */
export const NPU_HEADLINES = [
  { label: 'Speech-to-text', value: '1.59% word error rate at 69× real time' },
  { label: 'Text-to-speech', value: '21 s of speech in 0.61 s' },
  { label: 'Embeddings', value: 'SciFact nDCG@10 0.846' },
  { label: 'Re-ranking', value: '20 passages in 950 ms' },
] as const;

export interface NpuWeightState { label: string; present: boolean }

export interface NpuFileState {
  tensorRtUnpacked: boolean;
  venvPresent: boolean;
  weightsPresent: boolean;
  compiledPresent: boolean;
  cudlaPresent?: boolean;
  weights?: NpuWeightState[];
}

export interface NpuSetupStep {
  id: 'tensorrt' | 'setup' | 'done';
  title: string;
  done: boolean;
  current: boolean;
  detail: string;
}

/** Step state is read from files that are actually present, never assumed.
 * Preview mode and an unknown (null) read both report nothing done. */
export function computeNpuSteps(
  files: NpuFileState | null,
  opts: { preview: boolean; hasZip: boolean },
): { steps: NpuSetupStep[]; allDone: boolean } {
  const known = !opts.preview && files !== null;
  const tensorRtDone = known && files.tensorRtUnpacked;
  const setupPartsDone = known && files.venvPresent && files.weightsPresent && files.compiledPresent;
  const allDone = Boolean(known && tensorRtDone && setupPartsDone);

  const missing: string[] = [];
  if (known && !files.venvPresent) missing.push('Python environment');
  if (known && !files.weightsPresent) missing.push('model weights');
  if (known && !files.compiledPresent) missing.push('compiled NPU files');

  const steps: NpuSetupStep[] = [
    {
      id: 'tensorrt',
      title: 'Get NVIDIA TensorRT',
      done: tensorRtDone,
      current: !tensorRtDone,
      detail: !known
        ? 'Unavailable in preview'
        : tensorRtDone
          ? 'TensorRT is unpacked (compiler DLL and Python wheel in bin\\tensorrt).'
          : opts.hasZip
            ? 'Zip chosen — it is unpacked by the next step.'
            : 'Download the zip from NVIDIA, then choose it below.',
    },
    {
      id: 'setup',
      title: 'Set up the NPU',
      done: setupPartsDone,
      current: tensorRtDone && !setupPartsDone,
      detail: !known
        ? 'Unavailable in preview'
        : setupPartsDone
          ? 'Python environment, model weights and compiled NPU files are present.'
          : missing.length
            ? `Still to do: ${missing.join(', ')}.`
            : 'Downloads several GB of models and compiles the NPU files once — this takes a while.',
    },
    {
      id: 'done',
      title: 'Done',
      done: allDone,
      current: allDone,
      detail: allDone
        ? 'The NPU is set up. Start the services below.'
        : 'Finishes when the files above are all present.',
    },
  ];
  return { steps, allDone };
}

export const SETUP_STEP_LABELS = [
  'Checking this PC',
  'NVIDIA TensorRT',
  'Unpacking the NPU compiler',
  'cuDLA runtime',
  'Python environment',
  'Model weights',
  'Compiling the NPU files',
] as const;

export interface SetupProgress { step: number; total: number; pct: number; label: string; done: boolean }

/** Progress from the script's own numbered lines ("1. Checking this PC …"
 * through "7. Compiling …") plus its final "Done." line. */
export function parseSetupProgress(lines: string[]): SetupProgress {
  const total = SETUP_STEP_LABELS.length;
  let step = 0;
  let done = false;
  for (const line of lines) {
    const m = /^\s*([1-7])\.\s/.exec(line);
    if (m) step = Math.max(step, Number(m[1]));
    if (/^Done\./.test(line.trim())) done = true;
  }
  if (done) return { step: total, total, pct: 100, label: 'Done', done: true };
  if (step === 0) return { step: 0, total, pct: 0, label: 'Waiting to start', done: false };
  return {
    step,
    total,
    pct: Math.round((step / total) * 100),
    label: SETUP_STEP_LABELS[step - 1],
    done: false,
  };
}
