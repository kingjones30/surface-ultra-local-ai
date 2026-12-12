// The fixes table for the local builder agent. Code diagnoses, the model chooses.
//
// A 12B model cannot drive an open-ended tool-calling session, so the program does the
// thinking a small model is bad at: this table turns a failing gate id plus a pattern in
// the gate detail into an ordered list of candidate fixes. Each fix is exact tool calls
// with exact arguments. The model only picks one number from a short menu; the program
// runs the steps through the same tool layer Copilot uses (journal, rollback, allowlists).
//
// This table and TROUBLESHOOTING in builder/src/copilot/prompt.ts describe the same
// repairs. A test (fixes-prompt-step.test.ts) keeps them in step: every tool named here
// must be callable, every preset key/value must be allowed, and each failure seen on
// 2026-12-11 must match exactly one row here.
import { ALLOWED_PRESET_KEYS, type GateId, type GateReport, type ToolName } from '../types.js';
import type { CatalogRecipe } from '../settings.js';

/** One exact tool call. `recipe` is ambient (the recipe being built) and filled in by the runner. */
export interface FixStep {
  tool: ToolName;
  args: Record<string, unknown>;
}

export interface CandidateFix {
  /** Stable id, recorded in "already tried" so a fix is never repeated in one build. */
  id: string;
  /** One menu line, e.g. 'Reload the router presets (start_router)'. */
  title: string;
  /** One clause saying why, e.g. 'the router still lists the older presets file'. */
  why: string;
  /** Exact tool calls in order. run_gates is appended by the runner, not listed here. */
  steps: FixStep[];
  /** True when code applies this fix without asking the model (exactly one safe fix). */
  auto?: boolean;
  /** Set for "stop and tell the user": steps is empty and the runner stops with this sentence. */
  stop?: string;
}

export interface TriedFix {
  id: string;
  /** What the fix changed, e.g. 'ctx-size 131072 (load still out of memory)'. */
  changed: string;
}

export interface MatchedFixes {
  /** The gate the program is repairing. */
  gate: GateId;
  /** Ordered candidates. Empty only when the gate id itself is unknown. */
  fixes: CandidateFix[];
}

function STOP_NO(change: string): CandidateFix {
  return {
    id: 'stop',
    title: 'Stop and tell the user',
    why: change,
    steps: [],
    stop: change,
  };
}

function detailOf(report: GateReport): { gate: GateId; detail: string; measured: Record<string, number | string | boolean> } {
  const failing = report.gates.find((gate) => gate.status === 'fail');
  const gate = failing ?? report.gates[0];
  if (!gate) throw new Error('The gate report lists no gates, so there is nothing to repair.');
  return { gate: gate.id, detail: gate.detail, measured: gate.measured };
}

function has(detail: string, ...needles: string[]): boolean {
  const lower = detail.toLowerCase();
  return needles.some((needle) => lower.includes(needle.toLowerCase()));
}

/**
 * Order matters: specific rows first, the row for the gate's general case last.
 * Every row's first fix keeps the exact words the tools and gates print, so the
 * menu the model sees matches the log the program keeps.
 */
export function matchFixes(report: GateReport, tried: TriedFix[]): MatchedFixes {
  const { gate, detail } = detailOf(report);
  const done = new Set(tried.map((t) => t.id));
  const fresh = (fixes: CandidateFix[]): CandidateFix[] => fixes.filter((fix) => fix.id === 'stop' || !done.has(fix.id));

  switch (gate) {
    case 'files': {
      if (has(detail, 'HTTP 401', 'HTTP 403', 'HTTP 404', 'HTTP 410', 'moved or removed', 'SHA-256 mismatch')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'files-pin-and-redownload',
              title: 'Check Hugging Face for the moved file and pin the trusted replacement (check_recipe_files, use_recipe_file)',
              why: 'the publisher moved, replaced or removed a file',
              steps: [
                { tool: 'check_recipe_files', args: {} },
                { tool: 'use_recipe_file', args: { saveAs: '$pinnedSaveAs' } },
                { tool: 'download_recipe', args: {} },
                { tool: 'start_router', args: {} },
              ],
            },
            STOP_NO('A file is gone with no trusted replacement, or from an untrusted publisher. The recipe needs an update (Super Ultra fetches corrected recipes when it starts).'),
          ]),
        };
      }
      if (has(detail, 'no data arrived', 'connection', 'curl exit')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'files-resume-download',
              title: 'Download the recipe again (download_recipe)',
              why: 'the download resumes partial files, and a dropped connection is worth one retry',
              steps: [{ tool: 'download_recipe', args: {} }],
              auto: true,
            },
            STOP_NO('The download failed the same way twice. Check the internet connection, then run the build again.'),
          ]),
        };
      }
      if (has(detail, 'disk', 'space')) {
        return { gate, fixes: [STOP_NO('There is not enough free disk space. Free space (check_pc shows how much is free) and run the build again.')] };
      }
      return {
        gate,
        fixes: fresh([
          {
            id: 'files-download',
            title: 'Download the recipe files (download_recipe)',
            why: 'a file is missing or partial, and the download resumes and checks every SHA-256',
            steps: [{ tool: 'download_recipe', args: {} }, { tool: 'start_router', args: {} }],
            auto: true,
          },
        ]),
      };
    }

    case 'router': {
      if (has(detail, 'older copy')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'router-reload',
              title: 'Reload the router presets (start_router)',
              why: 'the running router has an older copy of the presets file',
              steps: [{ tool: 'start_router', args: {} }],
              auto: true,
            },
            {
              id: 'router-restart',
              title: 'Restart the router this repo started (start_router with restart)',
              why: 'the router is still not listing the recipe after a reload',
              steps: [{ tool: 'start_router', args: { restart: true } }],
            },
          ]),
        };
      }
      if (has(detail, 'not in config/local-models.ini', 'leaving out', 'memory fit', 'memoryBudgetGB')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'router-ctx-131072',
              title: 'Lower ctx-size to 131072 and start the router (set_preset_value, start_router)',
              why: 'this PC’s memory fit left the recipe out of the presets file',
              steps: [{ tool: 'set_preset_value', args: { key: 'ctx-size', value: 131072 } }, { tool: 'start_router', args: {} }],
            },
            {
              id: 'router-ctx-65536',
              title: 'Lower ctx-size to 65536 and start the router (set_preset_value, start_router)',
              why: 'the recipe still does not fit at 131072',
              steps: [{ tool: 'set_preset_value', args: { key: 'ctx-size', value: 65536 } }, { tool: 'start_router', args: {} }],
            },
            {
              id: 'router-ctx-32768',
              title: 'Lower ctx-size to 32768 and start the router (set_preset_value, start_router)',
              why: 'the recipe still does not fit at 65536',
              steps: [{ tool: 'set_preset_value', args: { key: 'ctx-size', value: 32768 } }, { tool: 'start_router', args: {} }],
            },
          ]),
        };
      }
      if (has(detail, 'not started by this repo', 'was not started by this repo', 'close the program')) {
        return { gate, fixes: [STOP_NO('The port is held by a router this app did not start. Close that program, then run the build again. Do not try other ports.')] };
      }
      return { gate, fixes: [STOP_NO(`The router does not start. The router log names the reason: ${detail}`)] };
    }

    case 'load': {
      if (has(detail, 'out of memory', 'cudamalloc', 'failed to allocate', 'unable to allocate')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'load-halve-ctx',
              title: 'Halve ctx-size (not below 32768) and load again (set_preset_value, start_router)',
              why: 'the load ran out of GPU memory and a smaller context needs less',
              steps: [{ tool: 'set_preset_value', args: { key: 'ctx-size', value: '$halfCtx' } }, { tool: 'start_router', args: {} }],
            },
            {
              id: 'load-ubatch-512',
              title: 'Lower ubatch-size to 512 (set_preset_value, start_router)',
              why: 'a smaller batch needs less memory at load time',
              steps: [{ tool: 'set_preset_value', args: { key: 'ubatch-size', value: 512 } }, { tool: 'start_router', args: {} }],
            },
            {
              id: 'load-kv-q8',
              title: 'Use the q8_0 key and value cache (set_preset_value cache-type-k/v, start_router)',
              why: 'a smaller cache needs less memory',
              steps: [
                { tool: 'set_preset_value', args: { key: 'cache-type-k', value: 'q8_0' } },
                { tool: 'set_preset_value', args: { key: 'cache-type-v', value: 'q8_0' } },
                { tool: 'start_router', args: {} },
              ],
            },
            {
              id: 'load-spec-none',
              title: 'Turn drafting off with spec-type none (set_preset_value, start_router)',
              why: 'the draft model needs memory too, and the main model matters more than speed',
              steps: [{ tool: 'set_preset_value', args: { key: 'spec-type', value: 'none' } }, { tool: 'start_router', args: {} }],
            },
          ]),
        };
      }
      if (has(detail, 'draft', 'mtp', 'spec', 'vocabulary')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'load-draft-off',
              title: 'Turn drafting off with spec-type none (set_preset_value, start_router)',
              why: 'the draft or MTP head fails, so confirm the main model loads alone',
              steps: [{ tool: 'set_preset_value', args: { key: 'spec-type', value: 'none' } }, { tool: 'start_router', args: {} }],
            },
            STOP_NO('The main model loads but no draft setting works with it. The recipe needs an update.'),
          ]),
        };
      }
      if (has(detail, 'unknown argument', 'invalid value', 'unsupported tensor')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'load-revert-keys',
              title: 'Set the changed keys back to the catalog values (set_preset_value)',
              why: 'the engine is older than the preset needs',
              steps: [{ tool: 'set_preset_value', args: { key: '$revertKey', value: '$catalogValue' } }, { tool: 'start_router', args: {} }],
            },
            STOP_NO('The catalog preset itself is refused. The engine is too old for this recipe.'),
          ]),
        };
      }
      if (has(detail, 'timed out', 'timeout')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'load-retry',
              title: 'Load the model once more (load_model)',
              why: 'the first load of a large file can time out on a slow disk',
              steps: [{ tool: 'load_model', args: {} }],
              auto: true,
            },
          ]),
        };
      }
      if (has(detail, 'flash')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'load-flash-off',
              title: 'Turn flash attention off (set_preset_value flash-attn off, start_router)',
              why: 'the load fails in flash attention',
              steps: [{ tool: 'set_preset_value', args: { key: 'flash-attn', value: 'off' } }, { tool: 'start_router', args: {} }],
            },
          ]),
        };
      }
      return {
        gate,
        fixes: [STOP_NO(`The load failed for a reason outside the fixes table. The router log names the reason: ${detail}`)],
      };
    }

    case 'chat':
    case 'long-answer': {
      if (has(detail, 'exited', '/health did not answer', 'out of memory', 'did not load')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'load-halve-ctx',
              title: 'Halve ctx-size (not below 32768) and load again (set_preset_value, start_router)',
              why: 'the server exited or ran out of memory, like a load failure',
              steps: [{ tool: 'set_preset_value', args: { key: 'ctx-size', value: '$halfCtx' } }, { tool: 'start_router', args: {} }],
            },
            {
              id: 'load-spec-none',
              title: 'Turn drafting off with spec-type none (set_preset_value, start_router)',
              why: 'the server exited while drafting',
              steps: [{ tool: 'set_preset_value', args: { key: 'spec-type', value: 'none' } }, { tool: 'start_router', args: {} }],
            },
          ]),
        };
      }
      return { gate, fixes: [STOP_NO(`The ${gate} gate failed: ${detail}`)] };
    }

    case 'prompt-cache': {
      return {
        gate,
        fixes: fresh([
          {
            id: 'cache-f16',
            title: 'Use the f16 key and value cache (set_preset_value cache-type-k/v f16, start_router)',
            why: 'the quantized cache can break prompt reuse',
            steps: [
              { tool: 'set_preset_value', args: { key: 'cache-type-k', value: 'f16' } },
              { tool: 'set_preset_value', args: { key: 'cache-type-v', value: 'f16' } },
              { tool: 'start_router', args: {} },
            ],
          },
          STOP_NO('Turn 2 still does not reuse turn 1’s prompt. Caching stays on; the recipe needs an update.'),
        ]),
      };
    }

    case 'speed': {
      return {
        gate,
        fixes: fresh([
          {
            id: 'speed-draft-up',
            title: 'Raise spec-draft-n-max one step above the catalog value (set_preset_value, start_router)',
            why: 'more drafted tokens can raise speed',
            steps: [{ tool: 'set_preset_value', args: { key: 'spec-draft-n-max', value: '$draftUp' } }, { tool: 'start_router', args: {} }],
          },
          {
            id: 'speed-draft-down',
            title: 'Lower spec-draft-n-max one step below the catalog value (set_preset_value, start_router)',
            why: 'fewer drafted tokens can raise speed when most drafts miss',
            steps: [{ tool: 'set_preset_value', args: { key: 'spec-draft-n-max', value: '$draftDown' } }, { tool: 'start_router', args: {} }],
          },
          {
            id: 'speed-ubatch-up',
            title: 'Raise ubatch-size one step (set_preset_value, start_router)',
            why: 'a larger batch can raise speed on this GPU',
            steps: [{ tool: 'set_preset_value', args: { key: 'ubatch-size', value: '$ubatchUp' } }, { tool: 'start_router', args: {} }],
          },
          {
            id: 'speed-flash-on',
            title: 'Turn flash attention on (set_preset_value flash-attn on, start_router)',
            why: 'flash attention is faster when the engine supports it',
            steps: [{ tool: 'set_preset_value', args: { key: 'flash-attn', value: 'on' } }, { tool: 'start_router', args: {} }],
          },
        ]),
      };
    }

    case 'quality': {
      if (has(detail, 'vision', 'HERON')) {
        return {
          gate,
          fixes: fresh([
            {
              id: 'quality-image-1024',
              title: 'Set image-min-tokens 1024 and measure again (set_preset_value, start_router)',
              why: 'the image got too few tokens to read small text',
              steps: [{ tool: 'set_preset_value', args: { key: 'image-min-tokens', value: 1024 } }, { tool: 'start_router', args: {} }],
            },
            {
              id: 'quality-image-2048',
              title: 'Set image-min-tokens 2048 and measure again (set_preset_value, start_router)',
              why: '1024 tokens still misread the text',
              steps: [{ tool: 'set_preset_value', args: { key: 'image-min-tokens', value: 2048 } }, { tool: 'start_router', args: {} }],
            },
          ]),
        };
      }
      return { gate, fixes: [STOP_NO(`The quality gate failed: ${detail}`)] };
    }

    case 'copilot': {
      return {
        gate,
        fixes: fresh([
          {
            id: 'copilot-register',
            title: 'Register the recipe in the GitHub Copilot app (register_copilot)',
            why: 'the recipe is not registered as a Copilot provider model',
            steps: [{ tool: 'register_copilot', args: {} }],
            auto: true,
          },
          STOP_NO('The GitHub Copilot app did not close. Quit Copilot fully (also from the system tray) and run the build again.'),
        ]),
      };
    }

    default:
      return { gate, fixes: [] };
  }
}

/**
 * Placeholders the runner fills in from live state (never sent to the model as-is):
 * $pinnedSaveAs (from check_recipe_files canPin), $halfCtx (halve current ctx-size,
 * floor 32768), $revertKey/$catalogValue (first changed key back to catalog),
 * $draftUp/$draftDown (catalog spec-draft-n-max ±1), $ubatchUp (next ubatch-size up).
 */
export const FIX_PLACEHOLDERS = ['$pinnedSaveAs', '$halfCtx', '$revertKey', '$catalogValue', '$draftUp', '$draftDown', '$ubatchUp'] as const;

function currentValue(recipe: CatalogRecipe, overrides: Record<string, unknown>, key: string): unknown {
  if (overrides[key] !== undefined) return overrides[key];
  return recipe.preset[key];
}

function numInRange(key: 'ctx-size' | 'spec-draft-n-max' | 'image-min-tokens', value: number): boolean {
  const spec = ALLOWED_PRESET_KEYS[key];
  return spec.kind === 'int' && Number.isInteger(value) && value >= spec.min && value <= spec.max;
}

/**
 * Fill the table's placeholders from live state. Returns null when the fix cannot
 * run as written (already at the limit, nothing to revert, no trusted replacement).
 * Shared by the guided runner (live overrides) and the agent eval (no overrides);
 * there is exactly one resolution.
 */
export function resolveSteps(
  fix: CandidateFix,
  recipe: CatalogRecipe,
  overrides: Record<string, unknown>,
): { steps: FixStep[]; skipped: string } | { steps: null; skipped: string } {
  const steps: FixStep[] = [];
  for (const step of fix.steps) {
    const args: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(step.args)) {
      if (value === '$pinnedSaveAs') {
        // Filled in from check_recipe_files when the fix runs (needs the network).
        args[key] = value;
      } else if (value === '$halfCtx') {
        const cur = Number(currentValue(recipe, overrides, 'ctx-size'));
        if (!Number.isFinite(cur) || cur <= 32768) return { steps: null, skipped: `${fix.id}: ctx-size is already at 32768.` };
        const half = Math.max(32768, Math.floor(cur / 2));
        if (!numInRange('ctx-size', half)) return { steps: null, skipped: `${fix.id}: ctx-size ${half} is out of range.` };
        args[key] = half;
      } else if (key === 'key' && value === '$revertKey' && step.tool === 'set_preset_value') {
        const changed = Object.keys(overrides).find((k) => overrides[k] !== recipe.preset[k] && recipe.preset[k] !== undefined);
        if (!changed) return { steps: null, skipped: `${fix.id}: no changed key to set back.` };
        args[key] = changed;
      } else if (key === 'value' && value === '$catalogValue' && step.tool === 'set_preset_value') {
        const changed = Object.keys(overrides).find((k) => overrides[k] !== recipe.preset[k] && recipe.preset[k] !== undefined);
        if (!changed) return { steps: null, skipped: `${fix.id}: no changed key to set back.` };
        args[key] = recipe.preset[changed];
      } else if (value === '$draftUp' || value === '$draftDown') {
        const catalog = Number(recipe.preset['spec-draft-n-max']);
        const next = value === '$draftUp' ? catalog + 1 : catalog - 1;
        if (!numInRange('spec-draft-n-max', next)) return { steps: null, skipped: `${fix.id}: spec-draft-n-max ${next} is out of range.` };
        args[key] = next;
      } else if (value === '$ubatchUp') {
        const cur = Number(currentValue(recipe, overrides, 'ubatch-size'));
        const next = [256, 512, 1024, 2048].find((n) => n > cur);
        if (next === undefined) return { steps: null, skipped: `${fix.id}: ubatch-size is already at 2048.` };
        args[key] = next;
      } else if (typeof value === 'string' && value.startsWith('$')) {
        const known = (FIX_PLACEHOLDERS as readonly string[]).includes(value);
        return { steps: null, skipped: `${fix.id}: unknown placeholder ${known ? value : '(not a table placeholder)'}.` };
      } else {
        args[key] = value;
      }
    }
    steps.push({ tool: step.tool, args });
  }
  return { steps, skipped: '' };
}
