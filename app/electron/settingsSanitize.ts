import { settingsFolderProblem, type FolderLimits } from './pathGuard';

export type ModelModeSetting = 'swap' | 'always' | 'iced';

export interface SavedSettings {
  modelsDir: string;
  routerPort: number;
  engineDir: string;
  theme: 'dark' | 'light';
  updateChannel: 'stable' | 'nightly';
  lastUpdateCheckAt: string | null;
  copilotConnected: boolean;
  /** Per-recipe router mode. A recipe with no entry is in swap mode. */
  modelModes: Record<string, ModelModeSetting>;
  keepInTray: boolean;
}

const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/;

/** Missing means the file predates modes: every model is in swap mode. A present but broken value fails. */
function modelModes(value: unknown): Record<string, ModelModeSetting> | null {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 256) return null;
  const out: Record<string, ModelModeSetting> = {};
  for (const [id, mode] of entries) {
    if (!MODEL_ID_RE.test(id)) return null;
    if (mode !== 'swap' && mode !== 'always' && mode !== 'iced') return null;
    out[id] = mode;
  }
  return out;
}

function folder(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value)) return null;
  return value;
}

export function sanitizeSettings(input: unknown, limits?: FolderLimits): { ok: true; settings: SavedSettings } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Settings were not valid.' };
  const raw = input as Record<string, unknown>;
  const modelsDir = folder(raw.modelsDir);
  const engineDir = folder(raw.engineDir);
  if (modelsDir === null || engineDir === null) return { ok: false, error: 'A folder path was not valid.' };
  const modelsProblem = settingsFolderProblem(modelsDir, limits);
  if (modelsProblem) return { ok: false, error: modelsProblem };
  const engineProblem = settingsFolderProblem(engineDir, limits);
  if (engineProblem) return { ok: false, error: engineProblem };
  const port = raw.routerPort;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'The router port must be a whole number from 1 to 65535.' };
  }
  if (raw.theme !== 'dark' && raw.theme !== 'light') return { ok: false, error: 'The theme was not valid.' };
  if (raw.updateChannel !== 'stable' && raw.updateChannel !== 'nightly') return { ok: false, error: 'The update channel was not valid.' };
  const last = raw.lastUpdateCheckAt;
  if (last !== null && (typeof last !== 'string' || last.length > 40 || /[\0\r\n]/.test(last))) {
    return { ok: false, error: 'The last check time was not valid.' };
  }
  if (typeof raw.copilotConnected !== 'boolean') return { ok: false, error: 'Settings were not valid.' };
  const modes = modelModes(raw.modelModes);
  if (modes === null) return { ok: false, error: 'The model modes were not valid.' };
  if (raw.keepInTray !== undefined && typeof raw.keepInTray !== 'boolean') return { ok: false, error: 'Settings were not valid.' };
  return {
    ok: true,
    settings: {
      modelsDir,
      engineDir,
      routerPort: port,
      theme: raw.theme,
      updateChannel: raw.updateChannel,
      lastUpdateCheckAt: last,
      copilotConnected: raw.copilotConnected,
      modelModes: modes,
      keepInTray: raw.keepInTray === undefined ? true : raw.keepInTray,
    },
  };
}
