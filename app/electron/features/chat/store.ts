import { redactSecrets } from '../../redact';

export const CHAT_VERSION = 1;
export const NEW_CHAT_TITLE = 'New chat';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ChatFs {
  list(): string[];
  read(name: string): string | null;
  write(name: string, text: string): void;
  remove(name: string): void;
}

export interface StoredTimings {
  predictedPerSecond: number | null;
  promptPerSecond: number | null;
  predictedTokens: number | null;
  promptTokens: number | null;
  draftN: number | null;
  draftAccepted: number | null;
  /** Prompt tokens the router reused from its cache (llama.cpp timings.cache_n); null when it did not say. */
  cachedTokens: number | null;
}

export interface ChatImage {
  mediaType: string;
  dataUrl: string;
}

export interface ChatSettings {
  systemPrompt: string;
  temperature: number | null;
  maxTokens: number | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  image: ChatImage | null;
  timings: StoredTimings | null;
  finish: string | null;
  stopped: boolean;
  error: string | null;
  createdAt: string;
}

export interface ChatRecord {
  version: number;
  id: string;
  title: string;
  modelId: string | null;
  createdAt: string;
  updatedAt: string;
  settings: ChatSettings;
  messages: ChatMessage[];
}

export interface ChatSummary {
  id: string;
  title: string;
  modelId: string | null;
  updatedAt: string;
  searchText: string;
}

export interface ChatList {
  chats: ChatSummary[];
  unreadable: string[];
}

export function isChatId(id: string): boolean {
  return ID_RE.test(id);
}

export function chatFileName(id: string): string {
  if (!isChatId(id)) throw new Error('That chat id is not valid.');
  return `${id}.json`;
}

export function chatsFolderName(productName: string): string {
  const name = productName.trim();
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name) || name.includes('..')) {
    throw new Error('The app name cannot be used as a folder.');
  }
  return name;
}

export function formatMeasure(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Number.isInteger(n)) return String(n);
  return formatMeasure(n);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readImage(value: unknown): ChatImage | null {
  const record = asRecord(value);
  if (!record) return null;
  const mediaType = record.mediaType;
  const dataUrl = record.dataUrl;
  if (typeof mediaType !== 'string' || typeof dataUrl !== 'string') return null;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mediaType)) return null;
  if (!dataUrl.startsWith(`data:${mediaType};base64,`)) return null;
  return { mediaType, dataUrl };
}

function readTimings(value: unknown): StoredTimings | null {
  const record = asRecord(value);
  if (!record) return null;
  const timings: StoredTimings = {
    predictedPerSecond: finiteOrNull(record.predictedPerSecond),
    promptPerSecond: finiteOrNull(record.promptPerSecond),
    predictedTokens: finiteOrNull(record.predictedTokens),
    promptTokens: finiteOrNull(record.promptTokens),
    draftN: finiteOrNull(record.draftN),
    draftAccepted: finiteOrNull(record.draftAccepted),
    cachedTokens: finiteOrNull(record.cachedTokens),
  };
  if (Object.values(timings).every((item) => item === null)) return null;
  return timings;
}

function readSettings(value: unknown): ChatSettings {
  const record = asRecord(value);
  const temperature = finiteOrNull(record?.temperature);
  const maxRaw = record?.maxTokens;
  const maxTokens = typeof maxRaw === 'number' && Number.isSafeInteger(maxRaw) && maxRaw > 0 ? maxRaw : null;
  return {
    systemPrompt: asString(record?.systemPrompt),
    temperature,
    maxTokens,
  };
}

function readMessage(value: unknown): ChatMessage | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  if (!isChatId(id)) return null;
  const role = record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : null;
  if (!role) return null;
  const finish = typeof record.finish === 'string' ? record.finish.slice(0, 40) : null;
  const error = typeof record.error === 'string' ? record.error : null;
  return {
    id,
    role,
    content: asString(record.content),
    reasoning: asString(record.reasoning),
    image: readImage(record.image),
    timings: readTimings(record.timings),
    finish,
    stopped: record.stopped === true,
    error,
    createdAt: asString(record.createdAt),
  };
}

export function normalizeChat(input: unknown): ChatRecord | null {
  const record = asRecord(input);
  if (!record) return null;
  if (record.version !== undefined && record.version !== CHAT_VERSION) return null;
  const id = asString(record.id);
  if (!isChatId(id)) return null;
  if (!Array.isArray(record.messages)) return null;
  const messages: ChatMessage[] = [];
  for (const item of record.messages) {
    const message = readMessage(item);
    if (!message) return null;
    messages.push(message);
  }
  const titleRaw = asString(record.title).replace(/[\r\n]+/g, ' ').trim();
  const modelRaw = record.modelId;
  const modelId = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null;
  return {
    version: CHAT_VERSION,
    id,
    title: (titleRaw || NEW_CHAT_TITLE).slice(0, 120),
    modelId,
    createdAt: asString(record.createdAt),
    updatedAt: asString(record.updatedAt),
    settings: readSettings(record.settings),
    messages,
  };
}

export function createChat(input: {
  id: string;
  modelId?: string | null;
  settings?: Partial<ChatSettings>;
  title?: string;
  now?: string;
}): ChatRecord {
  const now = input.now ?? new Date().toISOString();
  const chat = normalizeChat({
    version: CHAT_VERSION,
    id: input.id,
    title: input.title ?? NEW_CHAT_TITLE,
    modelId: input.modelId ?? null,
    createdAt: now,
    updatedAt: now,
    settings: {
      systemPrompt: input.settings?.systemPrompt ?? '',
      temperature: input.settings?.temperature ?? null,
      maxTokens: input.settings?.maxTokens ?? null,
    },
    messages: [],
  });
  if (!chat) throw new Error('That chat could not be created.');
  return chat;
}

export function toSummary(chat: ChatRecord): ChatSummary {
  const searchText = [
    chat.title,
    chat.modelId ?? '',
    ...chat.messages.flatMap((message) => [message.content, message.reasoning]),
  ].join('\n');
  return {
    id: chat.id,
    title: chat.title,
    modelId: chat.modelId,
    updatedAt: chat.updatedAt,
    searchText,
  };
}

export function sortSummaries(chats: ChatSummary[]): ChatSummary[] {
  return [...chats].sort((a, b) => {
    const ta = Date.parse(a.updatedAt);
    const tb = Date.parse(b.updatedAt);
    const da = Number.isNaN(ta) ? 0 : ta;
    const db = Number.isNaN(tb) ? 0 : tb;
    if (db !== da) return db - da;
    return a.title.localeCompare(b.title);
  });
}

export function summaryMatches(summary: ChatSummary, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return summary.title.toLowerCase().includes(needle) || summary.searchText.toLowerCase().includes(needle);
}

export function listChats(fs: ChatFs): ChatList {
  const chats: ChatSummary[] = [];
  const unreadable: string[] = [];
  for (const name of fs.list()) {
    if (name.includes('..') || name.includes('/') || name.includes('\\')) {
      unreadable.push('a file with an unsafe name');
      continue;
    }
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    if (!isChatId(id)) {
      unreadable.push(name);
      continue;
    }
    const chat = readChat(fs, id);
    if (!chat) {
      unreadable.push(id);
      continue;
    }
    chats.push(toSummary(chat));
  }
  return { chats: sortSummaries(chats), unreadable };
}

export function readChat(fs: ChatFs, id: string): ChatRecord | null {
  if (!isChatId(id)) return null;
  const text = fs.read(chatFileName(id));
  if (text === null) return null;
  try {
    return normalizeChat(JSON.parse(text));
  } catch {
    return null;
  }
}

export function writeChat(fs: ChatFs, input: unknown): ChatRecord {
  const chat = normalizeChat(input);
  if (!chat) throw new Error('That chat could not be saved.');
  fs.write(chatFileName(chat.id), `${JSON.stringify(chat, null, 2)}\n`);
  return chat;
}

// The messages of each chat that this app has shown or saved.
const had = new Map<string, Set<string>>();

/** Reads a chat to show it: from now on its messages are known here. */
export function openChat(fs: ChatFs, id: string): ChatRecord | null {
  const chat = readChat(fs, id);
  if (chat) had.set(chat.id, new Set(chat.messages.map((m) => m.id)));
  return chat;
}

/**
 * Saves the chat on the screen. The native app uses the same files: what it added to this chat since it was opened here
 * would be lost, so then its version stays as a chat of its own.
 */
export function saveChat(fs: ChatFs, input: unknown, newId: () => string = () => crypto.randomUUID()): ChatRecord {
  const mine = normalizeChat(input);
  if (!mine) throw new Error('That chat could not be saved.');
  const known = new Set([...(had.get(mine.id) ?? []), ...mine.messages.map((m) => m.id)]);
  const theirs = readChat(fs, mine.id);
  if (theirs?.messages.some((m) => !known.has(m.id))) writeChat(fs, { ...theirs, id: newId(), title: `${theirs.title} (from the other app)` });
  const saved = writeChat(fs, mine);
  had.set(mine.id, known);
  return saved;
}

export function renameChat(fs: ChatFs, id: string, title: string, now = new Date().toISOString()): ChatRecord {
  const trimmed = title.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) throw new Error('Give the chat a name.');
  const chat = readChat(fs, id);
  if (!chat) throw new Error('That chat is not on this PC.');
  return writeChat(fs, { ...chat, title: trimmed, updatedAt: now });
}

export function deleteChat(fs: ChatFs, id: string): boolean {
  if (!isChatId(id)) throw new Error('That chat id is not valid.');
  const name = chatFileName(id);
  if (fs.read(name) === null) return false;
  fs.remove(name);
  return true;
}

function timingLine(timings: StoredTimings | null): string | null {
  if (!timings) return null;
  const parts: string[] = [];
  if (timings.predictedPerSecond !== null) parts.push(`${formatMeasure(timings.predictedPerSecond)} tok/s generation`);
  if (timings.promptPerSecond !== null) parts.push(`${formatMeasure(timings.promptPerSecond)} tok/s prompt`);
  if (timings.promptTokens !== null) parts.push(`${formatCount(timings.promptTokens)} prompt tokens`);
  if (timings.predictedTokens !== null) parts.push(`${formatCount(timings.predictedTokens)} generated tokens`);
  if (timings.draftN !== null) {
    const accepted = timings.draftAccepted === null ? '—' : formatCount(timings.draftAccepted);
    parts.push(`${accepted} accepted of ${formatCount(timings.draftN)} drafted`);
  }
  if (!parts.length) return null;
  return `Speed: ${parts.join(', ')}`;
}

export function exportChatMarkdown(chat: ChatRecord): string {
  const lines: string[] = [`# ${chat.title}`, ''];
  if (chat.modelId) lines.push(`Model: ${chat.modelId}`, '');
  const system = chat.settings.systemPrompt.trim();
  if (system) lines.push('## System', '', system, '');
  for (const message of chat.messages) {
    lines.push(message.role === 'user' ? '## You' : '## Reply', '');
    if (message.image) lines.push('Image attached.', '');
    if (message.reasoning.trim()) lines.push('### Thinking', '', message.reasoning, '');
    if (message.content) lines.push(message.content, '');
    const speed = timingLine(message.timings);
    if (speed) lines.push(speed, '');
    if (message.stopped) lines.push('Stopped.', '');
    if (message.error) lines.push(`Error: ${message.error}`, '');
  }
  return redactSecrets(`${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`);
}

export function exportFileName(title: string): string {
  let clean = '';
  for (const char of title) {
    const code = char.charCodeAt(0);
    if (code < 32 || '<>:"/\\|?*'.includes(char)) continue;
    clean += char;
  }
  return `${clean.trim().slice(0, 80) || 'chat'}.md`;
}
