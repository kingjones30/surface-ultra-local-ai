import { loopbackFetch } from '../../lib/loopback';
import { formatRouterHttpError, friendlyRouterError, isAbortError, snapshotFromBody, type ModelSnapshot } from './protocol';

interface TextBody {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  body: ReadableStream<Uint8Array> | null;
}

async function readResponseError(res: TextBody): Promise<Error> {
  const text = await res.text();
  return new Error(formatRouterHttpError(res.status, text));
}

export async function streamCompletion(options: {
  port: number;
  body: unknown;
  signal: AbortSignal;
  onText: (chunk: string) => void;
  live: boolean;
}): Promise<void> {
  if (!options.live) throw new Error('Available in the installed app.');
  let res: TextBody;
  try {
    res = await loopbackFetch(`http://127.0.0.1:${options.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted || isAbortError(error)) throw error;
    throw new Error(friendlyRouterError(error, options.port));
  }
  if (!res.ok) throw await readResponseError(res);
  if (!res.body) throw new Error('The router returned an empty stream.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    if (text) options.onText(text);
  }
  const tail = decoder.decode();
  if (tail) options.onText(tail);
}

async function fetchModels(port: number, pathname: '/models' | '/v1/models'): Promise<{ status: number; body: string; error: string | null }> {
  try {
    const res = await loopbackFetch(`http://127.0.0.1:${port}${pathname}`, { signal: AbortSignal.timeout(5000) });
    const body = await res.text();
    return { status: res.status, body, error: res.ok ? null : formatRouterHttpError(res.status, body) };
  } catch (error) {
    return { status: 0, body: '', error: friendlyRouterError(error, port) };
  }
}

export async function loadModels(port: number, live: boolean): Promise<ModelSnapshot> {
  if (!live) return { ok: false, error: null, source: null, models: [] };
  const first = await fetchModels(port, '/models');
  if (first.status === 200) return snapshotFromBody('/models', first.body);
  if (first.status !== 0) {
    const second = await fetchModels(port, '/v1/models');
    if (second.status === 200) return snapshotFromBody('/v1/models', second.body);
    return { ok: false, error: second.error || first.error, source: '/models', models: [] };
  }
  return { ok: false, error: first.error, source: null, models: [] };
}
