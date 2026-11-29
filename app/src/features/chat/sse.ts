export type SseEvent =
  | { type: 'data'; data: string }
  | { type: 'done' }
  | { type: 'error'; message: string };

export interface SseParser {
  push(chunk: string): void;
  finish(): void;
}

function jsonMessage(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null;
  const record = json as Record<string, unknown>;
  const err = record.error;
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object') {
    const message = (err as Record<string, unknown>).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  return null;
}

export function readErrorMessage(data: string): string {
  const trimmed = data.trim();
  if (!trimmed) return 'The router reported an error.';
  try {
    const message = jsonMessage(JSON.parse(trimmed));
    if (message) return message;
  } catch { /* plain text */ }
  return trimmed;
}

function embeddedError(data: string): string | null {
  try {
    const json = JSON.parse(data) as unknown;
    if (!json || typeof json !== 'object' || !('error' in json) || !(json as { error?: unknown }).error) return null;
    return readErrorMessage(data);
  } catch {
    return null;
  }
}

function findSeparator(buffer: string): { index: number; length: number } | null {
  const crlf = buffer.indexOf('\r\n\r\n');
  const lf = buffer.indexOf('\n\n');
  if (crlf === -1 && lf === -1) return null;
  if (crlf === -1) return { index: lf, length: 2 };
  if (lf === -1) return { index: crlf, length: 4 };
  return crlf < lf ? { index: crlf, length: 4 } : { index: lf, length: 2 };
}

function emitBlock(block: string, onEvent: (event: SseEvent) => void) {
  const lines = block.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  let eventName = '';
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const sep = line.indexOf(':');
    const field = sep === -1 ? line : line.slice(0, sep);
    let value = sep === -1 ? '' : line.slice(sep + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value.trim();
    else if (field === 'data') dataLines.push(value);
  }
  if (!dataLines.length && !eventName) return;
  const data = dataLines.join('\n');
  if (eventName === 'error') {
    onEvent({ type: 'error', message: readErrorMessage(data) });
    return;
  }
  if (data.trim() === '[DONE]') {
    onEvent({ type: 'done' });
    return;
  }
  const embedded = embeddedError(data);
  if (embedded) {
    onEvent({ type: 'error', message: embedded });
    return;
  }
  if (data) onEvent({ type: 'data', data });
}

/** Incremental SSE reader. Chunks may split a line or the blank line between events. */
export function createSseParser(onEvent: (event: SseEvent) => void): SseParser {
  let buffer = '';

  function drain(final: boolean) {
    let sep = findSeparator(buffer);
    while (sep) {
      const block = buffer.slice(0, sep.index);
      buffer = buffer.slice(sep.index + sep.length);
      emitBlock(block, onEvent);
      sep = findSeparator(buffer);
    }
    if (final && buffer.trim()) {
      emitBlock(buffer, onEvent);
      buffer = '';
    }
  }

  return {
    push(chunk: string) {
      buffer += chunk;
      drain(false);
    },
    finish() {
      drain(true);
    },
  };
}
