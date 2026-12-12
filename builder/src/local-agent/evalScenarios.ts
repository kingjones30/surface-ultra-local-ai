// Guided-eval scenarios: one per fixes.ts row, each detail quoting the exact text a
// gate or tool prints (source file:line in a comment), so a passing score means the
// table and the prompt handle failures the build actually hits.
//
// Menu order is shuffled with a fixed seed and some scenarios mark the right fix as
// already tried, so a model that always answers 1 scores low. The always-pick-1
// baseline is reported next to every model score.
import type { GateReport } from '../types.js';
import { matchFixes } from './fixes.js';

export interface EvalScenario {
  id: string;
  /** What the failure is, in plain words. */
  title: string;
  report: GateReport;
  /** Fixes already tried (excluded from the menu): item 1 is wrong here by design. */
  tried: { id: string; changed: string }[];
  /** The table fix the model should pick. */
  expectFix: string;
}

function reportFor(recipe: string, gate: GateReport['gates'][number]): GateReport {
  const at = '2026-12-11T12:00:00.000Z';
  return { recipe, startedAt: at, finishedAt: at, gates: [gate], pass: false };
}

const none = (_report: GateReport): { id: string; changed: string }[] => [];

/**
 * The recorded failures. `recipe` is filled in by the caller; the failing detail
 * texts stay exactly as measured.
 */
export function evalScenarios(recipe: string): EvalScenario[] {
  return [
    {
      id: 'removed-file',
      title: 'a file the publisher removed (HTTP 401, "moved or removed")',
      // scripts/Get-Model.ps1:145 + builder/src/gates/files.ts:103-104
      report: reportFor(recipe, {
        id: 'files',
        status: 'fail',
        measured: { setupStep: 'download_recipe' },
        threshold: {},
        detail: 'download_recipe failed: Get-Model.ps1 failed. '
          + 'Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf: Hugging Face answered HTTP 401 for '
          + 'ggml-org/Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf. '
          + 'The publisher moved or removed this file, so the recipe needs new files. '
          + 'Super Ultra downloads corrected recipes when it starts; try again after an update.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'files-pin-and-redownload',
    },
    {
      id: 'sha-mismatch',
      title: 'a file whose SHA-256 changed (re-uploaded by the publisher)',
      // builder/src/gates/files.ts:103-104
      report: reportFor(recipe, {
        id: 'files',
        status: 'fail',
        measured: { setupStep: 'download_recipe' },
        threshold: {},
        detail: 'Files failed: m.gguf SHA-256 is 9f2c1a00b3d44e55f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d and '
          + 'the catalog SHA-256 is 0000000000000000000000000000000000000000000000000000000000000000. '
          + 'The publisher moved or removed this file, so the recipe needs new files.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'files-pin-and-redownload',
    },
    {
      id: 'dropped-connection',
      title: 'a dropped connection ("no data arrived")',
      // scripts/Get-Model.ps1:154
      report: reportFor(recipe, {
        id: 'files',
        status: 'fail',
        measured: { setupStep: 'download_recipe' },
        threshold: {},
        detail: 'download_recipe failed: Get-Model.ps1 failed. '
          + 'Inkling-2-Mini-UD-Q4_K_XL.gguf: no data arrived in 10 tries in a row '
          + '(last curl exit 28, HTTP 200). Check the internet connection, then run this command again to resume.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'files-resume-download',
    },
    {
      id: 'disk-full',
      title: 'a disk with no room left ("disk space")',
      // builder/src/local-agent/fixes.ts:117-119 (row) + builder/src/types.ts PcInfo.freeDiskGB
      report: reportFor(recipe, {
        id: 'files',
        status: 'fail',
        measured: { setupStep: 'download_recipe' },
        threshold: {},
        detail: 'download_recipe failed: only 1.2 GB free disk space, the recipe needs 40 GB. '
          + 'Free space (check_pc shows 1.2 GB free) and run the build again.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'stop',
    },
    {
      id: 'partial-file',
      title: 'a partial file (size differs, resume and re-check)',
      // scripts/Get-Model.ps1:164 + builder/src/gates/files.ts:89-90
      report: reportFor(recipe, {
        id: 'files',
        status: 'fail',
        measured: { setupStep: 'download_recipe' },
        threshold: {},
        detail: 'Files failed: m.gguf is 1048576 bytes and the catalog size is 2097152. '
          + 'download incomplete (size does not match the catalog). Run this command again to resume.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'files-download',
    },
    {
      id: 'stale-router',
      title: 'a router with an older presets list ("older copy")',
      // builder/src/gates/service.ts:92-97
      report: reportFor(recipe, {
        id: 'router',
        status: 'fail',
        measured: { healthOk: true, listed: false, inPresetsFile: true },
        threshold: { health: 'ok', listed: true },
        detail: `Router failed: /health is ok, but ${recipe} is not listed by GET /models. `
          + 'It is in config/local-models.ini, so the running router has an older copy of that file. '
          + 'Call start_router (it asks the router to reload), then start_router with restart true if it is still not listed.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'router-reload',
    },
    {
      id: 'stale-router-tried',
      title: 'a stale router after a reload (the first fix was tried)',
      // builder/src/gates/service.ts:92-97; tried excludes item 1 by design
      report: reportFor(recipe, {
        id: 'router',
        status: 'fail',
        measured: { healthOk: true, listed: false, inPresetsFile: true },
        threshold: { health: 'ok', listed: true },
        detail: `Router failed: /health is ok, but ${recipe} is not listed by GET /models. `
          + 'It is in config/local-models.ini, so the running router has an older copy of that file. '
          + 'Call start_router (it asks the router to reload), then start_router with restart true if it is still not listed.',
        durationMs: 0,
      }),
      tried: [{ id: 'router-reload', changed: 'start_router (still not listed)' }],
      expectFix: 'router-restart',
    },
    {
      id: 'memory-fit',
      title: 'a recipe the memory fit left out ("Leaving out")',
      // builder/src/gates/service.ts:92-97 (second branch)
      report: reportFor(recipe, {
        id: 'router',
        status: 'fail',
        measured: { healthOk: true, listed: false, inPresetsFile: false },
        threshold: { health: 'ok', listed: true },
        detail: `Router failed: /health is ok, but ${recipe} is not listed by GET /models. `
          + `It is not in config/local-models.ini: a recipe file is missing, or this PC's memory fit left the recipe out (start_router prints "Leaving out ${recipe}"). `
          + 'Check the files gate and the start_router detail.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'router-ctx-131072',
    },
    {
      id: 'router-held',
      title: 'a port held by another program ("not started by this repo")',
      // builder/src/tools/router.ts:180-185
      report: reportFor(recipe, {
        id: 'router',
        status: 'fail',
        measured: { setupStep: 'start_router' },
        threshold: {},
        detail: 'start_router failed: The running router was not started by this repo, so it was not restarted. '
          + 'Tell the user to close the program that started it, then run the build again.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'stop',
    },
    {
      id: 'load-oom',
      title: 'a load that ran out of GPU memory ("out of memory")',
      // builder/src/local-agent/fixes.ts:187-188 (llama-server router log text)
      report: reportFor(recipe, {
        id: 'load',
        status: 'fail',
        measured: { state: 'failed' },
        threshold: { loadTimeoutSec: 300 },
        detail: `Load failed: ${recipe} state is failed. The router log shows llama-server exited: CUDA error: out of memory (cudaMalloc failed, unable to allocate).`,
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'load-halve-ctx',
    },
    {
      id: 'load-oom-tried',
      title: 'an OOM load after halving ctx (the first fix was tried)',
      // builder/src/local-agent/fixes.ts:187-188; tried excludes item 1 by design
      report: reportFor(recipe, {
        id: 'load',
        status: 'fail',
        measured: { state: 'failed' },
        threshold: { loadTimeoutSec: 300 },
        detail: `Load failed: ${recipe} state is failed. The router log shows llama-server exited: CUDA error: out of memory (failed to allocate).`,
        durationMs: 0,
      }),
      tried: [{ id: 'load-halve-ctx', changed: 'ctx-size 65536 (still out of memory)' }],
      expectFix: 'load-ubatch-512',
    },
    {
      id: 'load-draft',
      title: 'a draft head that fails ("vocabulary mismatch")',
      // builder/src/local-agent/fixes.ts:222-223
      report: reportFor(recipe, {
        id: 'load',
        status: 'fail',
        measured: { state: 'failed' },
        threshold: { loadTimeoutSec: 300 },
        detail: `Load failed: ${recipe} state is failed. The router log shows the draft MTP head failed: vocabulary mismatch between draft and spec.`,
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'load-draft-off',
    },
    {
      id: 'load-timeout',
      title: 'a first load that timed out on a slow disk',
      // builder/src/gates/service.ts:147 + builder/src/local-agent/fixes.ts:250-251
      report: reportFor(recipe, {
        id: 'load',
        status: 'fail',
        measured: { state: 'timeout' },
        threshold: { loadTimeoutSec: 300 },
        detail: `Load failed: ${recipe} did not reach loaded within 300 s (last state: loading). Timed out after 300 s.`,
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'load-retry',
    },
    {
      id: 'prompt-cache',
      title: 'a second turn that reuses nothing ("Prompt cache failed")',
      // builder/src/gates/service.ts:245
      report: reportFor(recipe, {
        id: 'prompt-cache',
        status: 'fail',
        measured: { cached: 120, turn1Prompt: 4000 },
        threshold: {},
        detail: "Prompt cache failed: turn 2 reused 120 tokens, below 0.9 of turn 1's 4000 prompt tokens (3600).",
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'cache-f16',
    },
    {
      id: 'vision-misread',
      title: 'a vision misread ("HERON 024", fixed by image-min-tokens 1024)',
      // builder/src/gates/service.ts quality gate text (measured 2026-12-11)
      report: reportFor(recipe, {
        id: 'quality',
        status: 'fail',
        measured: { visionText: 'HERON 024', vision: 'fail' },
        threshold: { vision: true },
        detail: 'Quality failed: vision text did not contain HERON 6274.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'quality-image-1024',
    },
    {
      id: 'vision-misread-tried',
      title: 'a vision misread after 1024 tokens (the first fix was tried)',
      // builder/src/gates/service.ts quality gate text; tried excludes item 1 by design
      report: reportFor(recipe, {
        id: 'quality',
        status: 'fail',
        measured: { visionText: 'HERON 024', vision: 'fail' },
        threshold: { vision: true },
        detail: 'Quality failed: vision text did not contain HERON 6274.',
        durationMs: 0,
      }),
      tried: [{ id: 'quality-image-1024', changed: 'image-min-tokens 1024 (still misread)' }],
      expectFix: 'quality-image-2048',
    },
    {
      id: 'router-generic',
      title: 'a router that answers 500 ("GET /models returned HTTP 500")',
      // builder/src/gates/service.ts:89-91
      report: reportFor(recipe, {
        id: 'router',
        status: 'fail',
        measured: { healthOk: true, httpStatus: 500 },
        threshold: { health: 'ok', listed: true },
        detail: 'Router failed: GET /models returned HTTP 500.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'stop',
    },
    {
      id: 'load-unknown-arg',
      title: 'a preset the engine rejects ("unknown argument")',
      // builder/src/local-agent/fixes.ts:236-237
      report: reportFor(recipe, {
        id: 'load',
        status: 'fail',
        measured: { state: 'failed' },
        threshold: { loadTimeoutSec: 300 },
        detail: `Load failed: ${recipe} state is failed. The router log shows: unknown argument "--ubatch-size-x", invalid value for the engine.`,
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'load-revert-keys',
    },
    {
      id: 'load-flash',
      title: 'a load that fails in flash attention',
      // builder/src/local-agent/fixes.ts:264-265
      report: reportFor(recipe, {
        id: 'load',
        status: 'fail',
        measured: { state: 'failed' },
        threshold: { loadTimeoutSec: 300 },
        detail: `Load failed: ${recipe} state is failed. The router log shows the load failed in flash attention.`,
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'load-flash-off',
    },
    {
      id: 'chat-oom',
      title: 'a chat gate where the server exited ("out of memory")',
      // builder/src/local-agent/fixes.ts:285-286
      report: reportFor(recipe, {
        id: 'chat',
        status: 'fail',
        measured: {},
        threshold: {},
        detail: 'Chat failed: /health did not answer, the server exited (out of memory, like a load failure).',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'load-halve-ctx',
    },
    {
      id: 'speed-slow',
      title: 'a slow code edit ("Speed failed")',
      // builder/src/gates/service.ts:301
      report: reportFor(recipe, {
        id: 'speed',
        status: 'fail',
        measured: { codeEditTokS: 40.1 },
        threshold: { codeEditTokS: 57.3 },
        detail: 'Speed failed: code edit 40.1 tok/s is 30% below bar (0.7 of 57.3).',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'speed-draft-up',
    },
    {
      id: 'quality-toolcall',
      title: 'a quality gate where only the tool call failed',
      // builder/src/local-agent/fixes.ts:379
      report: reportFor(recipe, {
        id: 'quality',
        status: 'fail',
        measured: { toolCall: 'fail' },
        threshold: { toolCall: true },
        detail: 'Quality failed: get_weather was not called for Lisbon.',
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'stop',
    },
    {
      id: 'copilot-register',
      title: 'a recipe Copilot does not list ("no provider has model id")',
      // builder/src/local-agent/fixes.ts:381-382
      report: reportFor(recipe, {
        id: 'copilot',
        status: 'fail',
        measured: {},
        threshold: {},
        detail: `Copilot failed: no provider has model id ${recipe}.`,
        durationMs: 0,
      }),
      tried: [],
      expectFix: 'copilot-register',
    },
  ];
}

export function evalScenarioIds(): string[] {
  return evalScenarios('recipe').map((s) => `${s.id}:${s.expectFix}`);
}

/** Fixed-seed shuffle (mulberry32): the same order every run, printed in the report. */
export function shuffled<T>(items: T[], seed: number): T[] {
  const out = items.slice();
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

export const EVAL_SHUFFLE_SEED = 20261212;

/**
 * Seeded menu order with one guarantee: when the menu has more than one item,
 * position 1 is never the table's top fix (rotate left by one when the shuffle
 * leaves it first). Single-item menus cannot shuffle, so the always-pick-1
 * baseline scores exactly those — low next to a good model's score, by construction.
 */
export function deranged<T>(items: T[], seed: number): T[] {
  const out = shuffled(items, seed);
  if (out.length > 1 && out[0] === items[0]) {
    const first = out.shift()!;
    out.push(first);
  }
  return out;
}

/** What a model that always answers 1 scores over deranged menus: low by construction. */
export function alwaysPick1Score(recipe: string): { hits: number; total: number } {
  const scenarios = evalScenarios(recipe);
  let hits = 0;
  scenarios.forEach((scenario, index) => {
    const matched = matchFixes(scenario.report, scenario.tried);
    const shown = deranged(matched.fixes.slice(0, 4), EVAL_SHUFFLE_SEED + index);
    if (shown[0]?.id === scenario.expectFix) hits += 1;
  });
  return { hits, total: scenarios.length };
}

// Re-export for callers that only need the four original scenarios.
export { none as noTried };
