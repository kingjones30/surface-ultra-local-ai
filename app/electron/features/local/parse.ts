const MAX_BODY = 20_000_000;
const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'HEAD']);
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface LoopbackCall {
  id: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export function loopbackChannel(id: string): string {
  return `local:event:${id}`;
}

function headersOf(input: unknown): Record<string, string> | { error: string } {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Headers were not valid.' };
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const name = key.toLowerCase();
    if (name !== 'content-type' && name !== 'accept') continue;
    if (typeof value !== 'string' || value.length > 200 || /[\r\n]/.test(value)) return { error: 'A header was not valid.' };
    out[name === 'content-type' ? 'Content-Type' : 'Accept'] = value;
  }
  return out;
}

/** Only plain HTTP to 127.0.0.1. The browser must not call this address itself. */
export function parseLoopbackCall(input: unknown): { ok: true; call: LoopbackCall } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'That request was not valid.' };
  const raw = input as { id?: unknown; method?: unknown; url?: unknown; headers?: unknown; body?: unknown };
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return { ok: false, error: 'That request id is not valid.' };
  const method = typeof raw.method === 'string' && raw.method ? raw.method.toUpperCase() : 'GET';
  if (!METHODS.has(method)) return { ok: false, error: 'That request method is not allowed.' };
  if (typeof raw.url !== 'string' || raw.url.length > 4096) return { ok: false, error: 'That address is not on this PC.' };
  let url: URL;
  try { url = new URL(raw.url); } catch { return { ok: false, error: 'That address is not on this PC.' }; }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) {
    return { ok: false, error: 'That address is not on this PC.' };
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'That port is not valid.' };
  const headers = headersOf(raw.headers);
  if ('error' in headers) return { ok: false, error: headers.error };
  if (raw.body != null && typeof raw.body !== 'string') return { ok: false, error: 'That request body was not valid.' };
  if (typeof raw.body === 'string' && raw.body.length > MAX_BODY) return { ok: false, error: 'That request is too large to send.' };
  return {
    ok: true,
    call: {
      id: raw.id,
      method,
      url: url.toString(),
      headers,
      body: typeof raw.body === 'string' ? raw.body : undefined,
    },
  };
}
