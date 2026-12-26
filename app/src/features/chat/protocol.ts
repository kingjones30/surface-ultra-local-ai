import type { ChatImage, ChatMessage, ChatRecord, ChatSettings, StoredTimings } from '../../../electron/features/chat/store';
import { formatCount, formatMeasure } from '../../../electron/features/chat/store';
import type { SseEvent } from './sse';

export type Timings = StoredTimings;

export interface RouterModel {
  id: string;
  status: string | null;
  /** True or false when the router reported vision. Null when it did not say. */
  vision: boolean | null;
}

export interface ModelSnapshot {
  ok: boolean;
  error: string | null;
  source: '/models' | '/v1/models' | null;
  models: RouterModel[];
}

export interface ChatPiece {
  content: string;
  reasoning: string;
  timings: Timings | null;
  finish: string | null;
}

export interface ContentPart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string };
}

export interface CompletionBody {
  model: string;
  stream: true;
  messages: { role: string; content: string | ContentPart[] }[];
  temperature?: number;
  max_tokens?: number;
}

export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export type ModelPhase = 'down' | 'missing' | 'unknown' | 'loading' | 'loaded' | 'failed' | 'unloaded' | 'other';

export function imageFileError(type: string, size: number): 'type' | 'size' | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(type)) return 'type';
  if (!Number.isFinite(size) || size > MAX_IMAGE_BYTES) return 'size';
  return null;
}

export function isVisionRecipe(recipe: unknown): boolean {
  if (!recipe || typeof recipe !== 'object' || !('files' in recipe)) return false;
  const files = (recipe as { files?: unknown }).files;
  if (!Array.isArray(files)) return false;
  return files.some((file) => !!file && typeof file === 'object' && (file as { role?: unknown }).role === 'mmproj');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function modalitiesIncludeImage(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((item) => typeof item === 'string' && (item.toLowerCase() === 'image' || item.toLowerCase() === 'vision'));
}

function argsHaveMmproj(args: unknown[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;
    if (arg === '--mmproj' || arg === '--mmproj-file') {
      const next = args[i + 1];
      return typeof next === 'string' && next.trim().length > 0 && !next.startsWith('-');
    }
    if (arg.startsWith('--mmproj=') || arg.startsWith('--mmproj-file=')) {
      return arg.slice(arg.indexOf('=') + 1).trim().length > 0;
    }
  }
  return false;
}

function presetHasMmproj(preset: string): boolean {
  return /^[ \t]*mmproj[ \t]*=[ \t]*\S+/m.test(preset);
}

/** Vision evidence on one `/models` entry. Null when that entry did not say. */
export function readRouterVision(item: unknown): boolean | null {
  const record = asRecord(item);
  if (!record) return null;
  let positive = false;
  let reported = false;
  const architecture = asRecord(record.architecture);
  if (architecture && Array.isArray(architecture.input_modalities)) {
    reported = true;
    if (modalitiesIncludeImage(architecture.input_modalities)) positive = true;
  }
  const modalities = asRecord(record.modalities);
  if (modalities && typeof modalities.vision === 'boolean') {
    reported = true;
    if (modalities.vision) positive = true;
  }
  if (Array.isArray(record.sidecars) && record.sidecars.some((entry) => entry === 'mmproj')) positive = true;
  const status = asRecord(record.status);
  if (status) {
    if (Array.isArray(status.args) && argsHaveMmproj(status.args)) positive = true;
    if (typeof status.preset === 'string' && presetHasMmproj(status.preset)) positive = true;
  }
  if (positive) return true;
  if (reported) return false;
  return null;
}

/** Vision on a llama-server `/props` body. Null when `/props` did not say. */
export function readPropsVision(json: unknown): boolean | null {
  const record = asRecord(json);
  if (!record) return null;
  const modalities = asRecord(record.modalities);
  if (modalities && typeof modalities.vision === 'boolean') return modalities.vision;
  if (typeof record.mmproj === 'string' && record.mmproj.trim().length > 0) return true;
  return null;
}

/** Fill models the list left unknown, using `/props` for the loaded server only. */
export function applyPropsVision(models: RouterModel[], propsVision: boolean | null): RouterModel[] {
  if (propsVision === null) return models;
  const loaded = models.filter((model) => model.status?.toLowerCase() === 'loaded');
  const targets = loaded.length > 0 ? loaded : (models.length === 1 ? models : []);
  const ids = new Set(targets.filter((model) => model.vision === null).map((model) => model.id));
  if (ids.size === 0) return models;
  return models.map((model) => (ids.has(model.id) ? { ...model, vision: propsVision } : model));
}

/**
 * Router evidence wins when the router reported it. Otherwise a catalog projector file counts.
 * No evidence means the model does not read images once the router has answered, and unknown before that.
 */
export function modelVision(input: {
  routerModel: { vision: boolean | null } | null | undefined;
  recipe: unknown;
  router: ModelSnapshot | null;
}): boolean | null {
  const reported = input.routerModel?.vision;
  if (reported === true || reported === false) return reported;
  if (input.recipe) return isVisionRecipe(input.recipe);
  if (!input.router?.ok) return null;
  return false;
}

/** Download notice only when nothing is saved here and the router is not serving a model. */
export function showNoModelsNotice(input: {
  live: boolean;
  downloadedCount: number;
  router: ModelSnapshot | null;
}): boolean {
  if (!input.live || input.downloadedCount > 0) return false;
  if (!input.router) return false;
  return routerModelLabels(input.router).length === 0;
}

function recipePreset(recipe: unknown): Record<string, unknown> | null {
  if (!recipe || typeof recipe !== 'object' || !('preset' in recipe)) return null;
  const preset = (recipe as { preset?: unknown }).preset;
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) return null;
  return preset as Record<string, unknown>;
}

export function presetDefaults(recipe: unknown): { temperature: number | null; maxTokens: number | null } {
  const preset = recipePreset(recipe);
  const temp = preset?.temp;
  const temperature = typeof temp === 'number' && Number.isFinite(temp) ? temp : null;
  const rawMax = preset?.['max-tokens'] ?? preset?.max_tokens;
  const maxTokens = typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax > 0 ? rawMax : null;
  return { temperature, maxTokens };
}

export function nextSettingsForModel(
  current: ChatSettings,
  previousRecipe: unknown,
  nextRecipe: unknown,
): ChatSettings {
  const previous = presetDefaults(previousRecipe);
  const next = presetDefaults(nextRecipe);
  return {
    systemPrompt: current.systemPrompt,
    temperature: current.temperature === previous.temperature ? next.temperature : current.temperature,
    maxTokens: current.maxTokens === previous.maxTokens ? next.maxTokens : current.maxTokens,
  };
}

function readStatus(status: unknown): string | null {
  if (typeof status === 'string' && status.trim()) return status;
  if (status && typeof status === 'object' && 'value' in status && typeof (status as { value?: unknown }).value === 'string') {
    const value = (status as { value: string }).value.trim();
    return value || null;
  }
  return null;
}

export function parseRouterModels(json: unknown): { ok: true; models: RouterModel[] } | { ok: false; error: string } {
  if (!json || typeof json !== 'object') return { ok: false, error: 'The model list was not a JSON object.' };
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data)) return { ok: false, error: 'The model list had no data array.' };
  const models: RouterModel[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id !== 'string' || !id.trim()) continue;
    models.push({ id, status: readStatus((item as { status?: unknown }).status), vision: readRouterVision(item) });
  }
  return { ok: true, models };
}

export function snapshotFromBody(source: '/models' | '/v1/models', body: string): ModelSnapshot {
  try {
    const parsed = parseRouterModels(JSON.parse(body));
    if (!parsed.ok) return { ok: false, error: parsed.error, source, models: [] };
    return { ok: true, error: null, source, models: parsed.models };
  } catch {
    return { ok: false, error: 'The model list was not valid JSON.', source, models: [] };
  }
}

/** Names the chat screen shows after the router answers. */
export function routerModelLabels(snapshot: ModelSnapshot | null | undefined): string[] {
  if (!snapshot?.ok) return [];
  return snapshot.models.map((model) => model.id).filter((id) => id.length > 0);
}

export function modelPhase(input: { routerOk: boolean; listed: boolean; status: string | null }): ModelPhase {
  if (!input.routerOk) return 'down';
  if (!input.listed) return 'missing';
  if (!input.status) return 'unknown';
  const status = input.status.toLowerCase();
  if (status === 'loading' || status === 'loaded' || status === 'failed' || status === 'unloaded') return status;
  return 'other';
}

/** Load a model when it is picked: only in the app, with the router up, for a listed model that is not already
 *  loaded or loading (the Dashboard's load then decides about iced and always-on models). */
export function shouldPreload(input: { live: boolean; id: string; routerOk: boolean; listed: boolean; status: string | null }): boolean {
  if (!input.live || !input.id || !input.routerOk || !input.listed) return false;
  const status = input.status?.toLowerCase() ?? null;
  return status !== 'loaded' && status !== 'loading';
}

export function parseTimings(raw: unknown): Timings | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const timings: Timings = {
    predictedPerSecond: num(record.predicted_per_second),
    promptPerSecond: num(record.prompt_per_second),
    predictedTokens: num(record.predicted_n),
    promptTokens: num(record.prompt_n),
    draftN: num(record.draft_n),
    draftAccepted: num(record.draft_n_accepted),
    // llama.cpp: prompt_n is what it processed this turn, cache_n what it reused from the previous one.
    cachedTokens: num(record.cache_n),
  };
  if (Object.values(timings).every((value) => value === null)) return null;
  return timings;
}

export function mergeTimings(prev: Timings | null, next: Timings | null): Timings | null {
  if (!next) return prev;
  if (!prev) return next;
  const pick = (a: number | null, b: number | null) => (b === null ? a : b);
  return {
    predictedPerSecond: pick(prev.predictedPerSecond, next.predictedPerSecond),
    promptPerSecond: pick(prev.promptPerSecond, next.promptPerSecond),
    predictedTokens: pick(prev.predictedTokens, next.predictedTokens),
    promptTokens: pick(prev.promptTokens, next.promptTokens),
    draftN: pick(prev.draftN, next.draftN),
    draftAccepted: pick(prev.draftAccepted, next.draftAccepted),
    cachedTokens: pick(prev.cachedTokens ?? null, next.cachedTokens ?? null),
  };
}

export function parseChatPayload(data: string): ChatPiece | null {
  let json: unknown;
  try { json = JSON.parse(data); } catch { return null; }
  if (!json || typeof json !== 'object') return null;
  const record = json as { choices?: unknown; timings?: unknown };
  const choice = Array.isArray(record.choices) ? record.choices[0] : null;
  const choiceRecord = choice && typeof choice === 'object' ? choice as { delta?: unknown; message?: unknown; finish_reason?: unknown } : null;
  const deltaRaw = choiceRecord?.delta ?? choiceRecord?.message ?? {};
  const delta = deltaRaw && typeof deltaRaw === 'object' ? deltaRaw as Record<string, unknown> : {};
  const content = typeof delta.content === 'string' ? delta.content : '';
  const reasoning = typeof delta.reasoning_content === 'string'
    ? delta.reasoning_content
    : typeof delta.reasoning === 'string' ? delta.reasoning : '';
  const finish = typeof choiceRecord?.finish_reason === 'string' ? choiceRecord.finish_reason : null;
  const timings = parseTimings(record.timings);
  if (!content && !reasoning && !timings && !finish) return null;
  return { content, reasoning, timings, finish };
}

export function appendPiece(message: ChatMessage, piece: ChatPiece): ChatMessage {
  return {
    ...message,
    content: message.content + piece.content,
    reasoning: message.reasoning + piece.reasoning,
    timings: mergeTimings(message.timings, piece.timings),
    finish: piece.finish ?? message.finish,
  };
}

function mapAssistant(chat: ChatRecord, assistantId: string, fn: (message: ChatMessage) => ChatMessage): ChatRecord {
  return {
    ...chat,
    messages: chat.messages.map((message) => (message.id === assistantId ? fn(message) : message)),
  };
}

export function reduceChatStream(chat: ChatRecord, assistantId: string, event: SseEvent): ChatRecord {
  return mapAssistant(chat, assistantId, (message) => {
    if (event.type === 'error') return { ...message, error: event.message };
    if (event.type === 'done') return message;
    const piece = parseChatPayload(event.data);
    if (!piece) return message;
    return appendPiece(message, piece);
  });
}

export function markStopped(chat: ChatRecord, assistantId: string): ChatRecord {
  return mapAssistant(chat, assistantId, (message) => (message.error ? message : { ...message, stopped: true }));
}

export function markFailed(chat: ChatRecord, assistantId: string, error: string): ChatRecord {
  return mapAssistant(chat, assistantId, (message) => ({ ...message, error }));
}

export function lastUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return i;
  }
  return -1;
}

export function titleFromMessage(text: string, hasImage: boolean): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean) return clean.length > 48 ? `${clean.slice(0, 48).trimEnd()}…` : clean;
  if (hasImage) return 'Image';
  return 'New chat';
}

function userContent(message: ChatMessage): string | ContentPart[] {
  if (!message.image) return message.content;
  const parts: ContentPart[] = [];
  if (message.content) parts.push({ type: 'text', text: message.content });
  parts.push({ type: 'image_url', image_url: { url: message.image.dataUrl } });
  return parts;
}

export function buildCompletionBody(input: { model: string; settings: ChatSettings; messages: ChatMessage[] }): CompletionBody {
  const messages: CompletionBody['messages'] = [];
  const system = input.settings.systemPrompt.trim();
  if (system) messages.push({ role: 'system', content: system });
  for (const message of input.messages) {
    if (message.role === 'user') {
      messages.push({ role: 'user', content: userContent(message) });
    } else if (message.content) {
      messages.push({ role: 'assistant', content: message.content });
    }
  }
  const body: CompletionBody = { model: input.model, stream: true, messages };
  if (typeof input.settings.temperature === 'number' && Number.isFinite(input.settings.temperature)) body.temperature = input.settings.temperature;
  if (typeof input.settings.maxTokens === 'number' && Number.isSafeInteger(input.settings.maxTokens) && input.settings.maxTokens > 0) {
    body.max_tokens = input.settings.maxTokens;
  }
  return body;
}

export function hudText(timings: Timings | null): {
  generation: string;
  prompt: string;
  tokens: string;
  drafts: string | null;
  /** Prompt cache reuse, e.g. "1,840 of 1,862 reused (99%)"; null when the router did not report it. */
  cache: string | null;
  empty: boolean;
} {
  if (!timings) return { generation: '—', prompt: '—', tokens: '—', drafts: null, cache: null, empty: true };
  const generation = timings.predictedPerSecond === null ? '—' : `${formatMeasure(timings.predictedPerSecond)} tok/s`;
  const prompt = timings.promptPerSecond === null ? '—' : `${formatMeasure(timings.promptPerSecond)} tok/s`;
  const promptTokens = timings.promptTokens === null ? null : `${formatCount(timings.promptTokens)} prompt`;
  const generated = timings.predictedTokens === null ? null : `${formatCount(timings.predictedTokens)} generated`;
  const tokens = [promptTokens, generated].filter(Boolean).join(' · ') || '—';
  const drafts = timings.draftN === null
    ? null
    : `${timings.draftAccepted === null ? '—' : formatCount(timings.draftAccepted)} accepted of ${formatCount(timings.draftN)} drafted`;
  const cached = timings.cachedTokens ?? null;
  let cache: string | null = null;
  if (cached !== null) {
    const total = cached + (timings.promptTokens ?? 0);
    cache = total > 0 ? `${formatCount(cached)} of ${formatCount(total)} reused (${Math.round((cached / total) * 100)}%)` : null;
  }
  const empty = generation === '—' && prompt === '—' && tokens === '—' && drafts === null && cache === null;
  return { generation, prompt, tokens, drafts, cache, empty };
}

export function formatRouterHttpError(status: number, body: string): string {
  const trimmed = body.trim();
  if (trimmed) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      if (json && typeof json === 'object') {
        const record = json as Record<string, unknown>;
        const err = record.error;
        if (typeof err === 'string' && err.trim()) return err.trim();
        if (err && typeof err === 'object') {
          const message = (err as Record<string, unknown>).message;
          if (typeof message === 'string' && message.trim()) return message.trim();
        }
        if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
      }
    } catch { /* not JSON */ }
    if (!trimmed.startsWith('<')) {
      const short = trimmed.replace(/\s+/g, ' ').slice(0, 240);
      if (short) return `The router answered HTTP ${status}: ${short}`;
    }
  }
  return `The router answered HTTP ${status}.`;
}

export function friendlyRouterError(error: unknown, port: number): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/failed to fetch|ECONNREFUSED|networkerror|network request failed/i.test(raw)) {
    return `The router is not answering on port ${port}.`;
  }
  return raw || `The router is not answering on port ${port}.`;
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String(error.name) : '';
  const message = 'message' in error ? String(error.message) : '';
  return name === 'AbortError' || /aborted/i.test(message);
}

export type { ChatImage };
