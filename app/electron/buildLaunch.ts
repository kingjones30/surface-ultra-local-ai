// Pure launch rules for the builder CLI. The main process is the only caller that spawns.
import { withoutSecrets } from './childProcess';

export interface LaunchRequest {
  recipe: string;
  model: string;
  /** A local builder model: passed as --builder-model instead of --model, and needs no Copilot sign-in. */
  builderModel?: string;
  /** Local protocol: agent (same tools Copilot gets), guided, or auto (verified agent else guided). */
  builderMode?: 'agent' | 'guided' | 'auto';
  maxAttempts: number;
  timeBudgetMin: number;
  dryRun: boolean;
  /** The user chose "Let Copilot tune speed": a slow speed fails instead of warning. */
  tuneSpeed?: boolean;
  /** Script deploy: the same steps with no AI repair; needs no model and no sign-in. */
  script?: boolean;
}

export function buildCliArgs(request: LaunchRequest): string[] {
  if (request.script) {
    const args = ['run', '--recipe', request.recipe, '--script', '--time-budget', String(request.timeBudgetMin)];
    if (request.dryRun) args.push('--dry-run');
    return args;
  }
  if (request.builderModel) {
    const args = [
      'run',
      '--recipe', request.recipe,
      '--builder-model', request.builderModel,
      '--max-attempts', String(request.maxAttempts),
      '--time-budget', String(request.timeBudgetMin),
    ];
    if (request.builderMode) args.push('--builder-mode', request.builderMode);
    if (request.dryRun) args.push('--dry-run');
    if (request.tuneSpeed) args.push('--tune-speed');
    return args;
  }
  const args = [
    'run',
    '--recipe', request.recipe,
    '--model', request.model,
    '--max-attempts', String(request.maxAttempts),
    '--time-budget', String(request.timeBudgetMin),
  ];
  if (request.dryRun) args.push('--dry-run');
  if (request.tuneSpeed) args.push('--tune-speed');
  return args;
}

/** Stop one process tree by PID. Never by image name. */
export function taskkillArgs(pid: number): string[] {
  return ['/PID', String(pid), '/T', '/F'];
}

export function wholeNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export function validModelId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const model = value.trim();
  if (!model || model.length > 200 || model.startsWith('-')) return null;
  if (!/^[A-Za-z0-9._:+/@-]+$/.test(model)) return null;
  return model;
}

export function validRecipeId(value: unknown, known: readonly string[]): string | null {
  if (typeof value !== 'string' || !known.includes(value)) return null;
  if (!/^[\w.-]+$/.test(value)) return null;
  return value;
}

export function builderChildEnv(
  base: Record<string, string | undefined>,
  input: { repoRoot: string; modelsDir: string; llamaServer: string; routerPort: number; servicesDir?: string; servicesPort?: number; githubToken?: string },
): Record<string, string | undefined> {
  // Copilot Build Mode needs the Copilot sign-in token and nothing else secret.
  const env: Record<string, string | undefined> = {
    ...withoutSecrets(base, ['COPILOT_GITHUB_TOKEN']),
    // The Build with Copilot sign-in saved in the app wins over one set in the environment.
    ...(input.githubToken ? { COPILOT_GITHUB_TOKEN: input.githubToken } : {}),
    ELECTRON_RUN_AS_NODE: '1',
    SURFACE_ULTRA_REPO: input.repoRoot,
    SURFACE_ULTRA_MODELSDIR: input.modelsDir,
    SURFACE_ULTRA_LLAMASERVER: input.llamaServer,
    SURFACE_ULTRA_ROUTERPORT: String(input.routerPort),
  };
  if (input.servicesDir !== undefined) env.SURFACE_ULTRA_SERVICESDIR = input.servicesDir;
  if (input.servicesPort !== undefined) env.SURFACE_ULTRA_SERVICESPORT = String(input.servicesPort);
  return env;
}

/** Settings every PowerShell script reads, including paths that contain spaces. */
export function scriptChildEnv(
  base: Record<string, string | undefined>,
  input: { modelsDir: string; llamaServer: string; routerPort: number; servicesDir: string; servicesPort: number },
): Record<string, string | undefined> {
  // Scripts start the router (llama-server parses model files) and the AI services: no token reaches them.
  return {
    ...withoutSecrets(base),
    SURFACE_ULTRA_MODELSDIR: input.modelsDir,
    SURFACE_ULTRA_LLAMASERVER: input.llamaServer,
    SURFACE_ULTRA_ROUTERPORT: String(input.routerPort),
    SURFACE_ULTRA_SERVICESDIR: input.servicesDir,
    SURFACE_ULTRA_SERVICESPORT: String(input.servicesPort),
  };
}

/** A report file name only. Rejects paths. */
export function safeReportName(file: unknown): string | null {
  if (typeof file !== 'string') return null;
  if (!/^[\w.-]+\.json$/.test(file)) return null;
  return file;
}
