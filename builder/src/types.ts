// Shared contract for the Copilot Build Mode ("builder"). Every lane builds against these types; change them only
// through the integrator. The builder lets GitHub Copilot CLI set up a recipe on this PC, but Copilot can act only
// through the typed tools of our MCP server (no shell), and only the harness's measured gates decide what passed.

/** One recipe id from recipes/catalog.json, e.g. "gemma-4-26b-a4b-fast". */
export type RecipeId = string;

// ---------------------------------------------------------------------------------------------------------------
// Gates (lane B): measured checks. The model never reports a gate result; the harness measures it.
// ---------------------------------------------------------------------------------------------------------------

export type GateId =
  | 'files'          // every recipe file present, size and SHA-256 match the catalog
  | 'router'         // router answers /health and the recipe is listed
  | 'load'           // the recipe loads (state "loaded") within the time limit
  | 'chat'           // a short chat request returns non-empty text
  | 'prompt-cache'   // turn 2 of a two-turn chat reuses >= standard share of turn 1's prompt tokens
  | 'speed'          // measured generation tok/s >= standard share of the recipe's expected tok/s, per prompt kind
  | 'quality'        // fixed-answer prompts, vision (if the recipe has a projector), tool call
  | 'long-answer'    // a 1,500-token answer finishes without the server exiting
  | 'copilot';       // the recipe is registered as a provider in the GitHub Copilot app database

/**
 * warn: measured, below target, and not a failure. Only speed warns: other apps or battery power can slow a PC, so a
 * slow reading is shown to the user, who decides whether to keep it or let Copilot tune speed (--tune-speed).
 */
export type GateStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface GateResult {
  id: GateId;
  status: GateStatus;
  /** What was measured, as numbers or short strings (e.g. { proseTokS: 86.1, codeEditTokS: 280.4 }). */
  measured: Record<string, number | string | boolean>;
  /** The standard it was compared with (e.g. { proseTokS: 74.2 }). */
  threshold: Record<string, number | string | boolean>;
  /** One plain sentence: why it passed, failed or was skipped. Includes the error text on failure. */
  detail: string;
  durationMs: number;
}

export interface GateReport {
  recipe: RecipeId;
  startedAt: string;      // ISO time
  finishedAt: string;
  gates: GateResult[];
  /** true only when every gate that applies has status "pass". */
  pass: boolean;
}

/** Live progress for one gate in a run: `start` when it begins, then its measured status when it ends. */
export interface GateProgress {
  id: GateId;
  status: 'start' | GateStatus;
  /** 0-based position in the gate list for this run. */
  index: number;
  total: number;
  durationMs?: number;
  detail?: string;
  /** Whole seconds the load gate has spent loading, while it still runs. */
  elapsedSec?: number;
}

export type GateProgressCallback = (progress: GateProgress) => void;

/** standards/default.json merged with standards/recipes/<id>.json (per-recipe values win). */
export interface Standard {
  promptCacheReuseMin: number;        // e.g. 0.9
  speedMinRatio: number;              // e.g. 0.85 of expected
  loadTimeoutSec: number;
  /** Expected generation tok/s from the recipe's measured results (docs), per prompt kind. Missing = speed gate skips that kind. */
  expectedTokS: Partial<Record<'prose' | 'codeEdit' | 'longPrompt', number>>;
  quality: {
    fixedAnswers: { prompt: string; expectRegex: string }[];
    vision: boolean;                  // run the image check when the recipe has an mmproj file
    toolCall: boolean;
  };
  gates: GateId[];                    // which gates apply, in order
}

// ---------------------------------------------------------------------------------------------------------------
// Tools (lane A): the ONLY actions the Copilot agent can take. Exposed by builder MCP server "super-ultra-builder".
// ---------------------------------------------------------------------------------------------------------------

/** Preset keys the agent may change, with the allowed values. Anything else is rejected. */
export const ALLOWED_PRESET_KEYS = {
  'ctx-size': { kind: 'int', min: 8192, max: 262144 },
  'ubatch-size': { kind: 'enum', values: [256, 512, 1024, 2048] },
  'batch-size': { kind: 'enum', values: [512, 1024, 2048, 4096] },
  'spec-draft-n-max': { kind: 'int', min: 1, max: 16 },
  'spec-type': { kind: 'enum', values: ['none', 'draft-mtp', 'draft-dspark', 'draft-dflash', 'draft-dflash2', 'ngram-simple', 'ngram-simple,draft-mtp'] },
  'cache-type-k': { kind: 'enum', values: ['f16', 'q8_0'] },
  'cache-type-v': { kind: 'enum', values: ['f16', 'q8_0'] },
  'flash-attn': { kind: 'enum', values: ['on', 'off'] },
  'fit': { kind: 'enum', values: ['on', 'off'] },
  // Image detail for vision models with dynamic resolution. Qwen3.8-27B read a 960x240 label as "HERON 024" with the
  // model's default (about 300 image tokens) and as "HERON 6274" at 1024 (Surface Laptop Ultra, 2026-12-11).
  'image-min-tokens': { kind: 'int', min: 256, max: 4096 },
} as const;
export type PresetKey = keyof typeof ALLOWED_PRESET_KEYS;

export type ToolName =
  | 'check_pc'           // {} -> PcInfo
  | 'list_recipes'       // {} -> { id, title, memoryGB, filesPresent }[]
  | 'download_recipe'    // { recipe } -> { ok, detail }   (runs scripts/Get-Model.ps1)
  | 'start_router'       // {} -> { ok, base, detail }     (scripts/Start-Local-Models.ps1)
  | 'stop_router'        // {} -> { ok, detail }           (scripts/Stop-Local-Models.ps1, saved PID only)
  | 'load_model'         // { recipe } -> { ok, state, seconds, detail }
  | 'get_preset'         // { recipe } -> { catalog: Record<string,unknown>, overrides: Record<string,unknown> }
  | 'set_preset_value'   // { recipe, key: PresetKey, value } -> { ok, detail }  (journaled; writes config/overrides.json)
  | 'run_gates'          // { recipe, gates?: GateId[] } -> GateReport
  | 'register_copilot'   // { recipe } -> { ok, detail }   (scripts/Add-Copilot-Provider.ps1)
  | 'read_log'           // { source: 'router' | 'services' | 'builder', lines?: number (max 200) } -> { text }
  | 'rollback'           // { toEntry?: number } -> { ok, reverted: number }
  | 'check_recipe_files' // { recipe } -> { files: state per file on Hugging Face, summary }
  | 'use_recipe_file';   // { recipe, saveAs } -> { ok, detail }  (journaled; writes config/live-catalog.json)

export interface PcInfo {
  arm64: boolean;
  gpu: string | null;
  driver: string | null;
  gpuMemoryMiB: number | null;
  freeDiskGB: number | null;
  memoryGB: number | null;
  /** GPU memory (GB) one model may use here: dedicated + shared - 3 GB, as scripts/common.ps1 Get-GpuMemoryBudget. */
  modelBudgetGB: number | null;
  /** The llama-server.exe the router starts. */
  enginePath: string;
  engineFound: boolean;
  /** From `llama-server --version`, e.g. "1.1.0-dev (build 12974, commit 72a780e)". */
  engineVersion: string | null;
  /** Why the engine is missing or did not start, in plain words. null when it started. */
  engineProblem: string | null;
}

/** One line of builder/state/journal.jsonl. Every mutating tool call appends one before changing anything. */
export interface JournalEntry {
  n: number;                // 1, 2, 3 ...
  at: string;               // ISO time
  tool: ToolName;
  args: Record<string, unknown>;
  /** What to restore on rollback: the previous file content (or null if the file did not exist). */
  undo: { file: string; previous: string | null }[];
  result: 'ok' | 'error';
}

// ---------------------------------------------------------------------------------------------------------------
// Loop (lane C): drives the build, calls Copilot CLI when a gate fails, re-measures, rolls back on give-up.
// ---------------------------------------------------------------------------------------------------------------

export interface BuildOptions {
  recipe: RecipeId;
  /** Copilot model id (any model the user's Copilot plan offers, e.g. from `copilot` /model). */
  model: string;
  /**
   * Local builder model: an installed recipe that already passes its gates. When set,
   * the local agent repairs failures instead of Copilot; `model` is then unused.
   */
  builderModel?: string;
  /**
   * Which local protocol to use with `builderModel`: `agent` (the same tools Copilot
   * gets), `guided` (one small question at a time), or `auto` (the mode with the better
   * measured score in the builder recipe's catalog record, agent on a tie, else guided). Default `auto`.
   */
  builderMode?: 'agent' | 'guided' | 'auto';
  maxAttempts: number;      // per failing gate set, default 5
  timeBudgetMin: number;    // whole build, default 90
  registerCopilot: boolean; // run the copilot gate + register at the end, default true
  dryRun: boolean;          // print the plan and the Copilot command lines, change nothing
  tuneSpeed?: boolean;      // speed below the bar fails, so Copilot works on it; otherwise it only warns
  /**
   * Script deploy: the same steps with no AI repair. No model is asked anything and no sign-in is needed; the first
   * failed download, router start or gate ends the deploy (maxAttempts is 0).
   */
  script?: boolean;
}

export type BuildEvent =
  | { type: 'step'; at: string; step: string; status: 'start' | 'ok' | 'fail'; detail?: string }
  | { type: 'gate'; at: string; id: GateId; status: 'start' | GateStatus; index: number; total: number; durationMs?: number; detail?: string; elapsedSec?: number }
  | { type: 'gates'; at: string; report: GateReport }
  | { type: 'agent'; at: string; attempt: number; status: 'start' | 'done' | 'error'; summary?: string; toolCalls?: number }
  | {
      type: 'progress';
      at: string;
      /** download: real byte counts while download_recipe runs. agent: attempt k of max with time used/budget. */
      scope: 'download' | 'agent';
      /** download: recipe file being written (saveAs), or the recipe while totalling. */
      label?: string;
      /** Bytes written so far (download) or attempts used (agent, 1-based). */
      done?: number;
      /** Total bytes (download) or maxAttempts (agent). */
      total?: number;
      /** Measured bytes per second (download) or milliseconds used of the budget (agent). */
      rate?: number;
      /** Milliseconds of time budget (agent). */
      budgetMs?: number;
      state?: string;
    }
  | { type: 'rollback'; at: string; reverted: number }
  | { type: 'done'; at: string; pass: boolean; summary: string; report: GateReport | null };
