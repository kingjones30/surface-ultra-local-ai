// One local-agent attempt: code diagnoses, the model picks one number, code runs it.
//
// The model never calls tools. matchFixes() turns the failing gate into a menu;
// runLocalAttempt applies the auto fix directly, or asks the builder model (inside the
// MXC container, router reached only through the filter proxy) and runs the picked
// fix step by step through the same tool functions Copilot uses (journal, rollback,
// allowlists unchanged). run_gates afterwards is the loop's job, not this file's.
import { getRecipe, loadSettings, type CatalogRecipe } from '../settings.js';
import type { GateReport } from '../types.js';
import { ALLOWED_PRESET_KEYS } from '../types.js';
import { runContainedAsk, runHostAsk, type AskResult } from './ask.js';
import { guidedRequest } from './guidedThinking.js';
import { FIX_PLACEHOLDERS, matchFixes, type CandidateFix, type FixStep, type TriedFix } from './fixes.js';
import { buildMenuPrompt, choiceSchema, isStopChoice, parseChoice } from './prompt.js';
import { startHttpBroker } from '../server.js';

export interface LocalToolResult {
  ok: boolean;
  detail: string;
}

export interface LocalAgentDeps {
  settings: ReturnType<typeof loadSettings>;
  now: () => number;
  filesPresent: (recipe: string) => Promise<boolean>;
  downloadRecipe: (recipe: string) => Promise<LocalToolResult>;
  startRouter: (opts?: { restart?: boolean }) => Promise<LocalToolResult>;
  loadModel: (recipe: string) => Promise<LocalToolResult>;
  getPreset: (recipe: string) => { catalog: Record<string, unknown>; overrides: Record<string, unknown> };
  setPresetValue: (recipe: string, key: string, value: unknown) => Promise<LocalToolResult> | { ok: boolean; detail: string };
  checkRecipeFiles: (recipe: string) => Promise<{ files: { saveAs: string; canPin: boolean; state: string }[]; summary: string }>;
  useRecipeFile: (recipe: string, saveAs: string) => Promise<LocalToolResult>;
  registerCopilot: (recipe: string) => Promise<LocalToolResult>;
  agentDir: (recipe: string, atIso: string) => string;
  mxcSupported: () => boolean;
}

export interface LocalAgentIO {
  log: (line: string) => void;
}

export interface LocalAttemptRequest {
  recipe: string;
  builderModel: string;
  report: GateReport;
  tried: TriedFix[];
  timeoutMs: number;
  unsandboxed?: boolean;
}

export interface LocalAttemptResult {
  /** acted: a fix ran (or was skipped as impossible); loop re-measures. stopped: build ends with summary. */
  outcome: 'acted' | 'stopped';
  summary: string;
  tried: TriedFix[];
  /** Builder-model loads this attempt (each alternates with a target load during gates). */
  swaps: number;
  cachedTokens: number | null;
  toolCalls: number;
}

function clip(text: string, n: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > n ? `${oneLine.slice(0, n)}…` : oneLine;
}

function programSummary(recipe: string, report: GateReport, tried: TriedFix[], extra: string): string {
  const failing = report.gates.find((gate) => gate.status === 'fail');
  const what = failing ? `${failing.id}: ${clip(failing.detail, 200)}` : 'no gate failed';
  const done = tried.length ? tried.map((t) => t.changed).join('; ') : 'nothing was tried';
  return `${extra} What failed: ${what}. What was tried: ${done}.`;
}

/** The builder model must already be on disk and loadable; otherwise fail fast in plain words. */
export async function verifyBuilderModel(
  deps: LocalAgentDeps,
  io: LocalAgentIO,
  target: string,
  builderModel: string,
  runGates: (recipe: string, opts?: { gates?: ('files' | 'router' | 'load' | 'chat')[] }) => Promise<GateReport>,
): Promise<{ ok: boolean; summary: string; swaps: number }> {
  if (!(await deps.filesPresent(builderModel))) {
    return {
      ok: false,
      swaps: 0,
      summary: `The builder model ${builderModel} is not downloaded yet. Download it on the Models page first, then pick it as the builder. Nothing was changed.`,
    };
  }
  io.log(`builder check: ${builderModel} for ${target}`);
  const report = await runGates(builderModel, { gates: ['files', 'router', 'load', 'chat'] });
  if (!report.pass) {
    const failing = report.gates.find((gate) => gate.status === 'fail');
    return {
      ok: false,
      swaps: 1,
      summary: programSummary(builderModel, report, [], `The builder model ${builderModel} does not pass its own checks (${failing ? failing.id : 'unknown'}), so it cannot fix ${target}.`),
    };
  }
  return { ok: true, summary: `Builder model ${builderModel} passed its own checks.`, swaps: 1 };
}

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
 */
function resolveSteps(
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

async function runSteps(
  deps: LocalAgentDeps,
  recipe: string,
  steps: FixStep[],
  pinned: () => Promise<string | null>,
): Promise<{ toolCalls: number; changed: string; failed: string | null }> {
  let toolCalls = 0;
  const done: string[] = [];
  for (const step of steps) {
    if (step.args.saveAs === '$pinnedSaveAs') {
      const saveAs = await pinned();
      if (!saveAs) return { toolCalls, changed: done.join('; '), failed: 'Hugging Face lists no trusted replacement to pin.' };
      step.args.saveAs = saveAs;
    }
    toolCalls += 1;
    let result: LocalToolResult;
    try {
      switch (step.tool) {
        case 'download_recipe':
          result = await deps.downloadRecipe(recipe);
          break;
        case 'start_router':
          result = await deps.startRouter(step.args.restart === true ? { restart: true } : undefined);
          break;
        case 'load_model':
          result = await deps.loadModel(recipe);
          break;
        case 'set_preset_value':
          result = await deps.setPresetValue(recipe, String(step.args.key), step.args.value);
          break;
        case 'check_recipe_files':
          result = { ok: true, detail: (await deps.checkRecipeFiles(recipe)).summary };
          break;
        case 'use_recipe_file':
          result = await deps.useRecipeFile(recipe, String(step.args.saveAs));
          break;
        case 'register_copilot':
          result = await deps.registerCopilot(recipe);
          break;
        default:
          return { toolCalls, changed: done.join('; '), failed: `${step.tool} is not a tool the local agent runs.` };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { toolCalls, changed: done.join('; '), failed: `${step.tool} threw: ${clip(message, 160)}` };
    }
    done.push(`${step.tool} ${result.ok ? 'ok' : 'failed'}`);
    if (!result.ok) {
      return { toolCalls, changed: `${done.join('; ')} (${clip(result.detail, 160)})`, failed: result.detail };
    }
  }
  return { toolCalls, changed: done.join('; '), failed: null };
}

function extractAnswer(stdout: string): { text: string; cachedTokens: number | null } {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return { text: '', cachedTokens: null };
  }
  if (typeof body !== 'object' || body === null) return { text: '', cachedTokens: null };
  const record = body as Record<string, unknown>;
  let text = '';
  const choices = record.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as { message?: { content?: unknown } };
    const content = first?.message?.content;
    if (typeof content === 'string') text = content;
    else if (Array.isArray(content)) {
      text = content.map((part) => (typeof part === 'object' && part !== null && 'text' in part ? String((part as { text: unknown }).text) : '')).join('');
    }
  }
  let cached: number | null = null;
  const usage = record.usage;
  if (typeof usage === 'object' && usage !== null) {
    const details = (usage as Record<string, unknown>).prompt_tokens_details;
    if (typeof details === 'object' && details !== null) {
      const n = Number((details as Record<string, unknown>).cached_tokens);
      if (Number.isFinite(n)) cached = n;
    }
  }
  if (cached === null) {
    const timings = record.timings;
    if (typeof timings === 'object' && timings !== null) {
      const n = Number((timings as Record<string, unknown>).cache_n);
      if (Number.isFinite(n)) cached = n;
    }
  }
  return { text, cachedTokens: cached };
}

export async function runLocalAttempt(
  deps: LocalAgentDeps,
  io: LocalAgentIO,
  req: LocalAttemptRequest,
): Promise<LocalAttemptResult> {
  const settings = deps.settings;
  const recipe = getRecipe(req.recipe, settings);
  const matched = matchFixes(req.report, req.tried);
  if (matched.fixes.length === 0) {
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, `No known fix matches the ${req.report.gates.find((g) => g.status === 'fail')?.id ?? 'failing'} gate.`),
      tried: req.tried,
      swaps: 0,
      cachedTokens: null,
      toolCalls: 0,
    };
  }

  const applyFix = async (fix: CandidateFix): Promise<LocalAttemptResult> => {
    if (fix.stop) {
      return { outcome: 'stopped', summary: programSummary(req.recipe, req.report, req.tried, fix.stop), tried: req.tried, swaps: 0, cachedTokens: null, toolCalls: 0 };
    }
    const { overrides } = deps.getPreset(req.recipe);
    const resolved = resolveSteps(fix, recipe, overrides);
    if (!resolved.steps) {
      const tried = [...req.tried, { id: fix.id, changed: resolved.skipped }];
      return { outcome: 'acted', summary: `${fix.title}: skipped (${resolved.skipped})`, tried, swaps: 0, cachedTokens: null, toolCalls: 0 };
    }
    let pinnedSaveAs: string | null = null;
    const pinned = async (): Promise<string | null> => {
      if (pinnedSaveAs) return pinnedSaveAs;
      const checked = await deps.checkRecipeFiles(req.recipe);
      pinnedSaveAs = checked.files.find((f) => f.canPin)?.saveAs ?? null;
      return pinnedSaveAs;
    };
    const ran = await runSteps(deps, req.recipe, resolved.steps, pinned);
    const tried = [...req.tried, { id: fix.id, changed: ran.changed || fix.title }];
    if (ran.failed) {
      io.log(`local fix ${fix.id}: ${clip(ran.failed, 200)}`);
    }
    return { outcome: 'acted', summary: `${fix.title}: ${ran.changed || 'no step ran'}.`, tried, swaps: 0, cachedTokens: null, toolCalls: ran.toolCalls };
  };

  const first = matched.fixes[0];
  if (first && first.auto && !first.stop) {
    io.log(`local auto fix: ${first.id}`);
    return applyFix(first);
  }

  // A real choice: ask the builder model. A stop-only menu ends here without asking.
  const choices = matched.fixes.filter((fix) => !fix.stop);
  if (choices.length === 0) {
    const stop = matched.fixes[0];
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, stop?.stop ?? 'Nothing left to try.'),
      tried: req.tried,
      swaps: 0,
      cachedTokens: null,
      toolCalls: 0,
    };
  }

  if (!(await deps.filesPresent(req.builderModel))) {
    return {
      outcome: 'stopped',
      summary: `The builder model ${req.builderModel} is not downloaded. Download it on the Models page first, then pick it as the builder. Nothing was changed.`,
      tried: req.tried,
      swaps: 0,
      cachedTokens: null,
      toolCalls: 0,
    };
  }
  const loaded = await deps.loadModel(req.builderModel);
  if (!loaded.ok) {
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, `The builder model ${req.builderModel} did not load (${clip(loaded.detail, 160)}), so it cannot answer.`),
      tried: req.tried,
      swaps: 1,
      cachedTokens: null,
      toolCalls: 0,
    };
  }

  const menu = buildMenuPrompt(recipe, req.report, req.tried, matched.fixes);
  const cwd = deps.agentDir(req.recipe, req.report.finishedAt);
  const schema = choiceSchema(menu.maxChoice);
  // One guided request shape for every builder model, from the recipe's catalog
  // thinking block (switch off; zero budget for LFM2.5; lowest effort plus room
  // for the short think where thinking cannot switch off).
  const guided = guidedRequest(getRecipe(req.builderModel, settings).thinking);
  let answer: AskResult;
  if (req.unsandboxed) {
    answer = await runHostAsk(
      {
        baseUrl: '', model: req.builderModel, prompt: menu.text, maxTokens: guided.maxTokens, schema,
        ...(guided.reasoningEffort ? { reasoningEffort: guided.reasoningEffort } : {}),
        enableThinking: guided.enableThinking,
        ...(guided.thinkingBudget !== undefined ? { thinkingBudget: guided.thinkingBudget } : {}),
      },
      settings.routerBase,
      req.timeoutMs,
    );
  } else {
    const broker = await startHttpBroker();
    try {
      answer = await runContainedAsk({
        cwd,
        model: req.builderModel,
        prompt: menu.text,
        maxTokens: guided.maxTokens,
        schema,
        timeoutMs: req.timeoutMs,
        brokerPort: broker.port,
        routerPort: settings.routerPort,
        ...(guided.reasoningEffort ? { reasoningEffort: guided.reasoningEffort } : {}),
        enableThinking: guided.enableThinking,
        ...(guided.thinkingBudget !== undefined ? { thinkingBudget: guided.thinkingBudget } : {}),
      });
    } finally {
      await broker.close();
    }
  }

  if (answer.timedOut || answer.error) {
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, answer.error ?? 'The builder model gave no answer before the time ran out.'),
      tried: req.tried,
      swaps: 1,
      cachedTokens: null,
      toolCalls: 0,
    };
  }
  const { text, cachedTokens } = extractAnswer(answer.stdout);
  if (cachedTokens !== null) io.log(`builder model cache: reused ${cachedTokens} prompt tokens.`);
  else io.log('builder model cache: no cached-token count in the answer.');
  if (!text) {
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, 'The builder model gave an empty answer.'),
      tried: req.tried,
      swaps: 1,
      cachedTokens,
      toolCalls: 0,
    };
  }
  const picked = parseChoice(text, matched.fixes);
  if (!picked) {
    if (isStopChoice(text, matched.fixes)) {
      const stop = matched.fixes.filter((fix) => fix.stop)[0];
      return {
        outcome: 'stopped',
        summary: programSummary(req.recipe, req.report, req.tried, `The builder model chose to stop. ${stop?.stop ?? ''}`.trim()),
        tried: req.tried,
        swaps: 1,
        cachedTokens,
        toolCalls: 0,
      };
    }
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, `The builder model answered outside the menu (${clip(text, 120)}).`),
      tried: req.tried,
      swaps: 1,
      cachedTokens,
      toolCalls: 0,
    };
  }
  io.log(`builder model picked ${picked.choice}: ${clip(picked.why, 120)}`);
  const fix = matched.fixes[picked.choice - 1];
  if (!fix) {
    return {
      outcome: 'stopped',
      summary: programSummary(req.recipe, req.report, req.tried, 'The builder model picked a number outside the menu.'),
      tried: req.tried,
      swaps: 1,
      cachedTokens,
      toolCalls: 0,
    };
  }
  const result = await applyFix(fix);
  return { ...result, swaps: result.swaps + 1, cachedTokens };
}
