export interface CompletionBody {
  model: string;
  messages: unknown[];
  stream: true;
  temperature?: number;
  max_tokens?: number;
}

const MODEL_RE = /^[A-Za-z0-9._-]{1,120}$/;
const ROLES = new Set(['system', 'user', 'assistant']);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function sanitizeContent(content: unknown): unknown | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts: unknown[] = [];
  for (const part of content) {
    const record = asRecord(part);
    if (!record) return null;
    if (record.type === 'text' && typeof record.text === 'string') {
      parts.push({ type: 'text', text: record.text });
      continue;
    }
    if (record.type === 'image_url') {
      const image = asRecord(record.image_url);
      const url = image?.url;
      if (typeof url !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(url)) return null;
      parts.push({ type: 'image_url', image_url: { url } });
      continue;
    }
    return null;
  }
  return parts;
}

/** Keep only the chat fields the router needs. Drop anything that could point off this PC. */
export function sanitizeCompletion(input: unknown): CompletionBody | null {
  const record = asRecord(input);
  if (!record) return null;
  if (typeof record.model !== 'string' || !MODEL_RE.test(record.model)) return null;
  if (!Array.isArray(record.messages) || record.messages.length === 0 || record.messages.length > 500) return null;
  const messages: unknown[] = [];
  for (const message of record.messages) {
    const item = asRecord(message);
    if (!item || typeof item.role !== 'string' || !ROLES.has(item.role)) return null;
    const content = sanitizeContent(item.content);
    if (content === null) return null;
    messages.push({ role: item.role, content });
  }
  const body: CompletionBody = { model: record.model, messages, stream: true };
  if (typeof record.temperature === 'number' && Number.isFinite(record.temperature)) body.temperature = record.temperature;
  if (typeof record.max_tokens === 'number' && Number.isSafeInteger(record.max_tokens) && record.max_tokens > 0) {
    body.max_tokens = record.max_tokens;
  }
  return body;
}
