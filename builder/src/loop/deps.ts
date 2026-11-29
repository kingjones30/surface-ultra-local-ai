import fs from 'node:fs';
import path from 'node:path';
import { localProviderForRecipe, runCopilot, type CopilotRunResult } from '../copilot/driver.js';
import { buildPrompt } from '../copilot/prompt.js';
import { runGates } from '../gates/index.js';
import { rollback } from '../journal.js';
import { getRecipe, loadSettings, recipeFilePath, type Settings } from '../settings.js';
import type { GateId, GateReport, PcInfo, RecipeId } from '../types.js';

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
}

export interface LoopDeps {
  settings: Settings;
  now: () => number;
  checkPc: () => Promise<PcInfo>;
  filesPresent: (recipe: RecipeId) => Promise<boolean>;
  downloadRecipe: (recipe: RecipeId) => Promise<ToolResult>;
  startRouter: () => Promise<ToolResult>;
  registerCopilot: (recipe: RecipeId) => Promise<ToolResult>;
  runGates: (recipe: RecipeId, opts?: { gates?: GateId[] }) => Promise<GateReport>;
  rollback: (toEntry?: number) => number;
  runAgent: (request: AgentRequest) => Promise<CopilotRunResult>;
  writeReport: (report: GateReport, atIso: string) => string;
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
  return {
    settings,
    now: () => Date.now(),
    checkPc: () => checkPc() as Promise<PcInfo>,
    filesPresent: async (recipe) => recipeFilesPresent(recipe, settings),
    downloadRecipe: (recipe) => downloadRecipe(recipe) as Promise<ToolResult>,
    startRouter: () => startRouter() as Promise<ToolResult>,
    registerCopilot: (recipe) => registerCopilot(recipe) as Promise<ToolResult>,
    runGates,
    rollback,
    writeReport: (report, atIso) => writeGateReport(settings, report, atIso),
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
      return runCopilot({
        cwd,
        model: request.model,
        prompt: buildPrompt(recipe, request.report),
        serverJs: serverJsPath(settings),
        repoRoot: settings.repoRoot,
        timeoutMs: request.timeoutMs,
        localProvider,
      });
    },
  };
}
