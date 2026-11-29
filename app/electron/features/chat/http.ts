export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String(error.name) : '';
  const message = 'message' in error ? String(error.message) : '';
  return name === 'AbortError' || /aborted/i.test(message);
}

export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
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

export function formatRouterHttpError(status: number, body: string): string {
  const trimmed = body.trim();
  if (trimmed) {
    try {
      const message = jsonMessage(JSON.parse(trimmed));
      if (message) return message;
    } catch { /* the body was not JSON */ }
    if (!trimmed.startsWith('<')) {
      const short = trimmed.replace(/\s+/g, ' ').slice(0, 240);
      if (short) return `The router answered HTTP ${status}: ${short}`;
    }
  }
  return `The router answered HTTP ${status}.`;
}
