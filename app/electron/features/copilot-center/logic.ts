// Copilot provider list and mcp-config merge. No filesystem or process access here.
import { AUTO_MODEL_ID } from '../copilot/auto';

export interface ProviderModel {
  modelId: string;
  displayName: string;
  vision: boolean;
}

export interface ProviderRecord {
  id: string;
  name: string;
  baseUrl: string | null;
  models: ProviderModel[];
}

export interface DecoratedProvider extends ProviderRecord {
  pointsAtRouter: boolean;
  recipeDownloaded: boolean;
  knownRecipe: boolean;
}

export function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase();
}

export function parseProviderListJson(raw: unknown): { ok: true; providers: ProviderRecord[] } | { ok: false; error: string } {
  const data = typeof raw === 'string' ? parseJson(raw) : raw;
  if (data instanceof Error) return { ok: false, error: data.message };
  if (!Array.isArray(data)) return { ok: false, error: 'The provider list was not a list.' };
  const providers: ProviderRecord[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Partial<ProviderRecord>;
    if (typeof row.id !== 'string' || typeof row.name !== 'string') continue;
    const models: ProviderModel[] = [];
    if (Array.isArray(row.models)) {
      for (const model of row.models) {
        if (!model || typeof model !== 'object') continue;
        const item = model as Partial<ProviderModel>;
        if (typeof item.modelId !== 'string' || !item.modelId) continue;
        models.push({
          modelId: item.modelId,
          displayName: typeof item.displayName === 'string' && item.displayName ? item.displayName : item.modelId,
          vision: Boolean(item.vision),
        });
      }
    }
    providers.push({
      id: row.id,
      name: row.name,
      baseUrl: typeof row.baseUrl === 'string' ? row.baseUrl : null,
      models,
    });
  }
  return { ok: true, providers };
}

function parseJson(text: string): unknown | Error {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try { return JSON.parse(trimmed) as unknown; }
  catch { return new Error('The provider list was not valid JSON.'); }
}

export function decorateProviders(providers: ProviderRecord[], routerV1: string, downloadedIds: ReadonlySet<string>, knownIds: ReadonlySet<string> = downloadedIds): DecoratedProvider[] {
  const wanted = normalizeUrl(routerV1);
  return providers.map((provider) => {
    const ids = provider.models.map((model) => model.modelId);
    // The Auto model has its own port on this PC, in front of the router.
    if (ids.includes(AUTO_MODEL_ID) && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/v1$/.test(normalizeUrl(provider.baseUrl ?? ''))) {
      return { ...provider, pointsAtRouter: true, recipeDownloaded: true, knownRecipe: true };
    }
    const pointsAtRouter = provider.baseUrl !== null && normalizeUrl(provider.baseUrl) === wanted;
    const knownRecipe = ids.some((id) => knownIds.has(id));
    const recipeDownloaded = ids.length > 0 && ids.every((id) => downloadedIds.has(id));
    return { ...provider, pointsAtRouter, recipeDownloaded, knownRecipe };
  });
}

export interface McpMergeOk {
  ok: true;
  changed: boolean;
  next: string;
  added: string[];
  keptUser: string[];
}

export function mergeMcpConfig(existingText: string | null, recommended: Record<string, unknown>): McpMergeOk | { ok: false; error: string } {
  let root: Record<string, unknown> = {};
  if (existingText !== null && existingText.trim()) {
    try {
      const parsed = JSON.parse(existingText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'The Copilot tools file is not a JSON object, so nothing was changed.' };
      }
      root = { ...(parsed as Record<string, unknown>) };
    } catch {
      return { ok: false, error: 'The Copilot tools file is not valid JSON, so nothing was changed.' };
    }
  }
  const current = root.mcpServers;
  if (current !== undefined && (!current || typeof current !== 'object' || Array.isArray(current))) {
    return { ok: false, error: 'The Copilot tools file has an mcpServers value that is not an object, so nothing was changed.' };
  }
  const servers: Record<string, unknown> = { ...(current as Record<string, unknown> | undefined) };
  const added: string[] = [];
  const keptUser: string[] = [];
  for (const key of Object.keys(servers)) {
    if (!Object.prototype.hasOwnProperty.call(recommended, key)) keptUser.push(key);
  }
  for (const key of Object.keys(recommended)) {
    if (!Object.prototype.hasOwnProperty.call(servers, key)) {
      servers[key] = recommended[key];
      added.push(key);
      continue;
    }
    keptUser.push(key);
  }
  keptUser.sort();
  added.sort();
  const nextRoot = { ...root, mcpServers: servers };
  const next = `${JSON.stringify(nextRoot, null, 2)}\n`;
  const changed = existingText === null || stable(existingText) !== stable(next);
  return { ok: true, changed, next, added, keptUser };
}

function stable(text: string): string {
  try { return JSON.stringify(JSON.parse(text)); }
  catch { return text; }
}

export function backupStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export const INSTALL_TOOLS = {
  markitdown: ['tool', 'install', 'markitdown-mcp'],
  'windows-mcp': ['tool', 'install', 'windows-mcp'],
} as const;

export type InstallTool = keyof typeof INSTALL_TOOLS;
