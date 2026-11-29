import { invoke, bridge } from '../../bridge';
import { cspAllowsLoopback, metaContentSecurityPolicy } from './csp';
import { formatRouterHttpError, friendlyRouterError, isAbortError, snapshotFromBody, type ModelSnapshot } from './protocol';

interface StreamEvent {
  id?: string;
  text?: string;
  done?: boolean;
  error?: string;
  aborted?: boolean;
}

interface ModelsIpc {
  ok: boolean;
  status: number;
  source: '/models' | '/v1/models' | null;
  body: string;
  error: string | null;
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

async function readResponseError(res: Response): Promise<Error> {
  const text = await res.text();
  return new Error(formatRouterHttpError(res.status, text));
}

export async function streamDirect(port: number, body: unknown, signal: AbortSignal, onText: (chunk: string) => void): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw error;
    throw new Error(friendlyRouterError(error, port));
  }
  if (!res.ok) throw await readResponseError(res);
  if (!res.body) throw new Error('The router returned an empty stream.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    if (text) onText(text);
  }
  const tail = decoder.decode();
  if (tail) onText(tail);
}

async function streamViaMain(body: unknown, signal: AbortSignal, onText: (chunk: string) => void): Promise<void> {
  const api = bridge;
  if (!api) throw new Error('Available in the installed app.');
  const id = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      off();
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const off = api.on('chat:stream', (payload) => {
      const event = payload as StreamEvent;
      if (!event || event.id !== id) return;
      if (typeof event.text === 'string' && event.text) onText(event.text);
      if (event.aborted) finish(abortError());
      else if (event.error) finish(new Error(event.error));
      else if (event.done) finish();
    });
    const onAbort = () => {
      void invoke('chat:abort', id).catch(() => undefined);
      finish(abortError());
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    void invoke<{ ok: boolean; error?: string }>('chat:complete', { id, body }).then((res) => {
      if (!res.ok) finish(new Error(res.error || 'The reply could not be started.'));
    }).catch((error) => finish(error instanceof Error ? error : new Error(String(error))));
  });
}

export async function streamCompletion(options: {
  port: number;
  body: unknown;
  signal: AbortSignal;
  onText: (chunk: string) => void;
  live: boolean;
}): Promise<void> {
  if (!options.live) throw new Error('Available in the installed app.');
  const direct = cspAllowsLoopback(metaContentSecurityPolicy(), options.port);
  if (direct) {
    try {
      await streamDirect(options.port, options.body, options.signal, options.onText);
      return;
    } catch (error) {
      if (options.signal.aborted || isAbortError(error) || !isBlocked(error)) throw error;
    }
  }
  await streamViaMain(options.body, options.signal, options.onText);
}

function isBlocked(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /failed to fetch|networkerror|network request failed/i.test(message);
}

async function fetchDirectModels(port: number, pathname: '/models' | '/v1/models'): Promise<{ blocked: boolean; status: number; body: string; error: string | null }> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { signal: AbortSignal.timeout(5000) });
    const body = await res.text();
    return { blocked: false, status: res.status, body, error: res.ok ? null : formatRouterHttpError(res.status, body) };
  } catch (error) {
    return { blocked: isBlocked(error) || error instanceof TypeError, status: 0, body: '', error: friendlyRouterError(error, port) };
  }
}

export async function loadModels(port: number, live: boolean): Promise<ModelSnapshot> {
  if (!live) return { ok: false, error: null, source: null, models: [] };
  const direct = cspAllowsLoopback(metaContentSecurityPolicy(), port);
  if (direct) {
    const first = await fetchDirectModels(port, '/models');
    if (first.status === 200) return snapshotFromBody('/models', first.body);
    if (!first.blocked && first.status !== 0) {
      const second = await fetchDirectModels(port, '/v1/models');
      if (second.status === 200) return snapshotFromBody('/v1/models', second.body);
    }
    if (!first.blocked && first.status !== 0) {
      return { ok: false, error: first.error, source: '/models', models: [] };
    }
  }
  if (!bridge) return { ok: false, error: 'Available in the installed app.', source: null, models: [] };
  try {
    const res = await invoke<ModelsIpc>('chat:models');
    if (!res.ok || !res.body || !res.source) {
      return { ok: false, error: res.error || `The router is not answering on port ${port}.`, source: res.source, models: [] };
    }
    return snapshotFromBody(res.source, res.body);
  } catch (error) {
    return { ok: false, error: friendlyRouterError(error, port), source: null, models: [] };
  }
}
