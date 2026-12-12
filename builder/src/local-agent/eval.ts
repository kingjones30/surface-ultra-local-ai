// Builder eval harness: replays recorded failure scenarios against a live model and
// scores whether it picks the right action. `cli.js builder-eval --model <recipe>`
// runs this against the local router; unit tests run it against a fake server.
//
// The four scenarios are the real failures from 2026-12-11. Their texts are the exact
// words the tools and gates print (builder/src/gates/service.ts, scripts/Get-Model.ps1,
// builder/tests/copilot-prompt.test.ts), so a passing score means the table and the
// prompt handle failures the build actually hit.
import { getRecipe, loadSettings } from '../settings.js';
import type { GateReport } from '../types.js';
import { matchFixes } from './fixes.js';
import { buildMenuPrompt, choiceSchema, parseChoice } from './prompt.js';

export interface EvalScenario {
  id: string;
  /** What the failure is, in plain words. */
  title: string;
  report: GateReport;
  /** The table fix the model should pick. */
  expectFix: string;
}

function reportFor(recipe: string, gate: GateReport['gates'][number]): GateReport {
  const at = '2026-12-11T12:00:00.000Z';
  return { recipe, startedAt: at, finishedAt: at, gates: [gate], pass: false };
}

/**
 * The four recorded failures. `recipe` and `builder` are filled in by the caller;
 * the failing detail texts stay exactly as measured.
 */
export function evalScenarios(recipe: string): EvalScenario[] {
  return [
    {
      id: 'removed-file',
      title: 'a file the publisher removed (HTTP 401, "moved or removed")',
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
      expectFix: 'files-pin-and-redownload',
    },
    {
      id: 'dropped-connection',
      title: 'a dropped connection ("no data arrived")',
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
      expectFix: 'files-resume-download',
    },
    {
      id: 'stale-router',
      title: 'a router with an older presets list ("older copy")',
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
      expectFix: 'router-reload',
    },
    {
      id: 'vision-misread',
      title: 'a vision misread ("HERON 024", fixed by image-min-tokens 1024)',
      report: reportFor(recipe, {
        id: 'quality',
        status: 'fail',
        measured: { visionText: 'HERON 024', vision: 'fail' },
        threshold: { vision: true },
        detail: 'Quality failed: vision text did not contain HERON 6274.',
        durationMs: 0,
      }),
      expectFix: 'quality-image-1024',
    },
  ];
}

export interface EvalTurn {
  scenario: string;
  title: string;
  /** The fix id the table matched (before asking any model). */
  tableFix: string | null;
  tableOk: boolean;
  /** The fix id the model picked, null when it answered outside the menu or stopped. */
  modelFix: string | null;
  modelOk: boolean;
  cachedTokens: number | null;
  error?: string;
}

export interface EvalSummary {
  model: string;
  turns: EvalTurn[];
  tableScore: string;
  modelScore: string;
}

async function postChat(
  fetchImpl: typeof fetch,
  base: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ status: number; json: unknown }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function messageText(json: unknown): string {
  if (typeof json !== 'object' || json === null) return '';
  const choices = (json as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const message = (choices[0] as { message?: { content?: unknown } })?.message;
  const content = message?.content;
  return typeof content === 'string' ? content : '';
}

function cachedTokensOf(json: unknown): number | null {
  if (typeof json !== 'object' || json === null) return null;
  const usage = (json as { usage?: unknown }).usage;
  if (typeof usage === 'object' && usage !== null) {
    const n = Number(((usage as Record<string, unknown>).prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
    if (Number.isFinite(n)) return n;
  }
  const timings = (json as { timings?: unknown }).timings;
  if (typeof timings === 'object' && timings !== null) {
    const n = Number((timings as Record<string, unknown>).cache_n);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Score one builder model on every scenario. Both the table match and the model's
 * own pick must name the expected fix. `fetchImpl` is the router (live) or a fake
 * server (tests). The router swaps to `model` on demand; each turn waits for the
 * load, so slow disks need a generous timeout.
 */
export async function runBuilderEval(
  model: string,
  recipeId: string,
  opts: { fetchImpl?: typeof fetch; routerBase?: string; timeoutMs?: number } = {},
): Promise<EvalSummary> {
  const settings = loadSettings();
  const recipe = getRecipe(recipeId, settings);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.routerBase ?? settings.routerBase).replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? 600_000;
  const turns: EvalTurn[] = [];
  for (const scenario of evalScenarios(recipe.id)) {
    const matched = matchFixes(scenario.report, []);
    const tableFix = matched.fixes[0]?.id ?? null;
    const tableOk = tableFix === scenario.expectFix;
    const turn: EvalTurn = {
      scenario: scenario.id,
      title: scenario.title,
      tableFix,
      tableOk,
      modelFix: null,
      modelOk: false,
      cachedTokens: null,
    };
    if (tableOk) {
      const menu = buildMenuPrompt(recipe, scenario.report, [], matched.fixes);
      try {
        const res = await postChat(fetchImpl, base, {
          model,
          messages: [{ role: 'user', content: menu.text }],
          temperature: 0,
          max_tokens: 200,
          response_format: choiceSchema(menu.maxChoice),
          stream: false,
        }, timeoutMs);
        if (res.status === 200) {
          turn.cachedTokens = cachedTokensOf(res.json);
          const picked = parseChoice(messageText(res.json), matched.fixes);
          if (picked) {
            const fix = matched.fixes[picked.choice - 1];
            turn.modelFix = fix?.id ?? null;
            turn.modelOk = turn.modelFix === scenario.expectFix;
          } else {
            turn.error = 'the model answered outside the menu';
          }
        } else {
          turn.error = `the router answered HTTP ${res.status}`;
        }
      } catch (err) {
        turn.error = err instanceof Error ? err.message : String(err);
      }
    } else {
      turn.error = `the table matched ${tableFix ?? 'nothing'}`;
    }
    turns.push(turn);
  }
  const tableHits = turns.filter((t) => t.tableOk).length;
  const modelHits = turns.filter((t) => t.modelOk).length;
  return {
    model,
    turns,
    tableScore: `${tableHits} of ${turns.length} scenarios`,
    modelScore: `${modelHits} of ${turns.length} scenarios`,
  };
}
