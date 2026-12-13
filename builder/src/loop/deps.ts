import fs from 'node:fs';
import path from 'node:path';
import { localProviderForRecipe, runCopilot, withToolsReachedCheck, type CopilotRunResult } from '../copilot/driver.js';
import { buildPrompt } from '../copilot/prompt.js';
import { runGates } from '../gates/index.js';
import { journalHead, rollback, setRollbackFloor } from '../journal.js';
import { readPlatformSupport, runContainedCopilot } from '../mxc/runtime.js';
import { freeDiskGB } from '../tools/check-pc.js';
import { checkRecipeFiles, useRecipeFile } from '../tools/recipe-files.js';
import { startHttpBroker } from '../server.js';
import { getRecipe, loadSettings, recipeFilePath, type Settings } from '../settings.js';
import type { GateId, GateProgressCallback, GateReport, PcInfo, RecipeId } from '../types.js';

export interface ToolResult {
  ok: boolean;
  detail: string;
  base?: string;
}

export interface AgentRequest {
  recipe: RecipeId;
  model: string;
  localAgent: boolean;
  report: GateReport;
  timeoutMs: number;
  /** Host launch. Set only when MXC is unavailable and --allow-unsandboxed was given. */
  unsandboxed?: boolean;
}

export interface LoopDeps {
  settings: Settings;
  now: () => number;
  checkPc: () => Promise<PcInfo>;
  filesPresent: (recipe: RecipeId) => Promise<boolean>;
  downloadRecipe: (recipe: RecipeId) => Promise<ToolResult>;
  startRouter: (opts?: { restart?: boolean }) => Promise<ToolResult>;
  registerCopilot: (recipe: RecipeId) => Promise<ToolResult>;
  /** Local-agent repairs: the same tool functions the Copilot agent calls. */
  loadModel: (recipe: RecipeId) => Promise<ToolResult>;
  getPreset: (recipe: RecipeId) => { catalog: Record<string, unknown>; overrides: Record<string, unknown> };
  setPresetValue: (recipe: RecipeId, key: string, value: unknown) => Promise<ToolResult>;
  checkRecipeFiles: (recipe: RecipeId) => Promise<{ files: { saveAs: string; canPin: boolean; state: string }[]; summary: string }>;
  useRecipeFile: (recipe: RecipeId, saveAs: string) => Promise<ToolResult>;
  runGates: (recipe: RecipeId, opts?: { gates?: GateId[]; strictSpeed?: boolean; onGate?: GateProgressCallback }) => Promise<GateReport>;
  rollback: (toEntry?: number) => number;
  /** Called once when a real build starts: rollback stays above the journal entries of earlier builds. */
  beginRun?: () => void;
  runAgent: (request: AgentRequest) => Promise<CopilotRunResult>;
  writeReport: (report: GateReport, atIso: string) => string;
  /**
   * False when this host cannot start an MXC container. Omitted in tests that
   * inject runAgent, which are treated as supported so they keep calling it.
   */
  mxcSupported?: () => boolean;
  /** Free space on the models drive in GB (GiB), or null when unknown. Omitted in tests: no disk check. */
  freeDiskGB?: () => number | null;
}

type ToolModule = Record<string, unknown>;
type ToolFn = (...args: unknown[]) => unknown;

function requiredFn(mod: ToolModule, names: string[]): ToolFn {
  for (const name of names) {
    const value = mod[name];
    if (typeof value === 'function') return value as ToolFn;
  }
  throw new Error(`builder/src/tools/index.ts must export ${names.join(' or ')}`);
}

/** Lane A owns builder/src/tools/index.ts. Tests inject LoopDeps and do not call this. */
export async function loadToolModule(): Promise<ToolModule> {
  const spec: string = '../tools/index.js';
  try {
    return await import(spec) as ToolModule;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not load builder tools (${spec}): ${message}`);
  }
}

export function recipeFilesPresent(recipe: RecipeId, settings: Settings = loadSettings()): boolean {
  const entry = getRecipe(recipe, settings);
  return entry.files.every((file) => {
    const filePath = recipeFilePath(settings, file);
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size === file.size;
  });
}

export function reportFileName(recipe: RecipeId, atIso: string): string {
  const stamp = atIso.replace(/[:.]/g, '-');
  return `${recipe}-${stamp}.json`;
}

export function agentDirName(recipe: RecipeId, atIso: string): string {
  return `${recipe}-${atIso.replace(/[:.]/g, '-')}`;
}

export function writeGateReport(settings: Settings, report: GateReport, atIso: string): string {
  const dir = path.join(settings.stateDir, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, reportFileName(report.recipe, atIso));
  fs.writeFileSync(filePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return filePath;
}

export function serverJsPath(settings: Settings): string {
  return path.join(settings.repoRoot, 'builder', 'dist', 'server.js');
}

export async function createLoopDeps(settings: Settings = loadSettings()): Promise<LoopDeps> {
  const tools = await loadToolModule();
  const checkPc = requiredFn(tools, ['checkPc', 'check_pc']);
  const downloadRecipe = requiredFn(tools, ['downloadRecipe', 'download_recipe']);
  const startRouter = requiredFn(tools, ['startRouter', 'start_router']);
  const registerCopilot = requiredFn(tools, ['registerCopilot', 'register_copilot']);
  const loadModel = requiredFn(tools, ['loadModel', 'load_model']);
  const getPreset = requiredFn(tools, ['getPreset', 'get_preset']);
  const setPresetValue = requiredFn(tools, ['setPresetValue', 'set_preset_value']);
  return {
    settings,
    now: () => Date.now(),
    checkPc: () => checkPc() as Promise<PcInfo>,
    filesPresent: async (recipe) => recipeFilesPresent(recipe, settings),
    downloadRecipe: (recipe) => downloadRecipe(recipe) as Promise<ToolResult>,
    startRouter: (opts) => startRouter(opts ?? {}) as Promise<ToolResult>,
    registerCopilot: (recipe) => registerCopilot(recipe) as Promise<ToolResult>,
    loadModel: (recipe) => loadModel(recipe) as Promise<ToolResult>,
    getPreset: (recipe) => getPreset(recipe) as { catalog: Record<string, unknown>; overrides: Record<string, unknown> },
    setPresetValue: (recipe, key, value) => setPresetValue(recipe, key, value) as Promise<ToolResult>,
    checkRecipeFiles: (recipe) => checkRecipeFiles(recipe),
    useRecipeFile: (recipe, saveAs) => useRecipeFile(recipe, saveAs),
    runGates,
    rollback,
    beginRun: () => setRollbackFloor(journalHead()),
    writeReport: (report, atIso) => writeGateReport(settings, report, atIso),
    mxcSupported: () => readPlatformSupport().isSupported,
    freeDiskGB: () => freeDiskGB(settings.modelsDir),
    runAgent: async (request) => {
      const recipe = getRecipe(request.recipe, settings);
      const cwd = path.join(settings.stateDir, 'agent', agentDirName(request.recipe, request.report.finishedAt));
      const localProvider = request.localAgent
        ? localProviderForRecipe({
            recipeId: recipe.id,
            displayName: recipe.copilot.name,
            routerBase: settings.routerBase,
            maxPromptTokens: recipe.copilot.maxPromptTokens,
            vision: recipe.copilot.vision,
          })
        : undefined;
      const prompt = buildPrompt(recipe, request.report);
      if (request.unsandboxed) {
        return runCopilot({
          cwd,
          model: request.model,
          prompt,
          serverJs: serverJsPath(settings),
          repoRoot: settings.repoRoot,
          timeoutMs: request.timeoutMs,
          localProvider,
        });
      }
      if (request.timeoutMs <= 0) {
        return {
          commandLine: 'mxc',
          args: [],
          exitCode: null,
          timedOut: true,
          toolCalls: 0,
          summary: 'No time left in the build budget',
        };
      }
      const broker = await startHttpBroker();
      try {
        const result = await runContainedCopilot({
          cwd,
          model: request.model,
          prompt,
          timeoutMs: request.timeoutMs,
          localProvider,
          broker: { url: broker.url, token: broker.token, port: broker.port },
          routerPort: settings.routerPort,
        });
        return withToolsReachedCheck(result, broker.mcpRequests());
      } finally {
        await broker.close();
      }
    },
  };
}
