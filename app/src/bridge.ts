export interface Brand { productName: string; tagline: string; accent: string; accent2: string; accent3: string; repoUrl: string; engineUrl: string; engineSha256: string }
export type ModelMode = 'swap' | 'always' | 'iced';
export interface Settings { modelsDir: string; routerPort: number; engineDir: string; theme: 'dark' | 'light'; updateChannel: 'stable' | 'nightly'; lastUpdateCheckAt: string | null; copilotConnected: boolean; modelModes: Record<string, ModelMode>; keepInTray: boolean }
export interface UpdateState { currentVersion: string; channel: 'stable' | 'nightly'; lastCheckedAt: string | null; status: string; availableVersion: string | null; percent?: number | null; signed: boolean | null; publisherName: string; error: string | null }
export interface CatalogMeta { source: 'live' | 'bundled'; updatedAt: string | null }
export interface RecipeFile { role: string; repo: string; path: string; saveAs: string; size: number; sha256: string }
/** Measured on real hardware: which recipes answer builder questions well. Empty until then. */
export interface BuilderScore { score: string; measuredAt?: string; engine?: string }
export interface BuilderMark { guided?: BuilderScore; agent?: BuilderScore; minCtx?: number; verified?: string; score?: string }
export interface Recipe { id: string; title: string; family?: string; summary: string; highlight?: string; memoryGB: number; fitGB?: Record<string, number | undefined>; editionOf?: string; thinking?: { toggle: boolean; efforts?: string[]; off?: 'switch' | 'budget'; zeroLimit?: boolean }; preset?: Record<string, unknown>; files: RecipeFile[]; copilot: { name: string; vision: boolean; maxPromptTokens: number }; builder?: BuilderMark }
export interface Progress { recipeId: string; saveAs: string; received: number; total: number; pct: number; bytesPerSec: number; etaSec: number | null; state: string }

interface Api {
  invoke(channel: string, payload?: unknown, ...rest: unknown[]): Promise<any>;
  on(channel: string, cb: (payload: unknown) => void): () => void;
  onLog(cb: (line: string) => void): () => void;
  onProgress(cb: (p: Progress) => void): () => void;
  onUpdate(cb: (s: UpdateState) => void): () => void;
  onCatalog(cb: (m: CatalogMeta) => void): () => void;
  onBuild(cb: (msg: unknown) => void): () => void;
  window(action: string): void;
}
declare global { interface Window { superUltra?: Api } }
export const bridge: Api | undefined = typeof window !== 'undefined' ? window.superUltra : undefined;
export const preview = !bridge;
/** Window event: the main process changed the saved settings (engine folder picked or reset); App re-reads them. */
export const SETTINGS_CHANGED = 'superultra:settings-changed';
export function settingsChanged(): void { if (typeof window !== 'undefined') window.dispatchEvent(new Event(SETTINGS_CHANGED)); }
export async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  if (!bridge) throw new Error('Preview mode');
  return bridge.invoke(channel, ...args) as Promise<T>;
}
