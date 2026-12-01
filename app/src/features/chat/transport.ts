import { loopbackFetch } from '../../lib/loopback';
import { applyPropsVision, formatRouterHttpError, friendlyRouterError, isAbortError, readPropsVision, snapshotFromBody, type ModelSnapshot } from './protocol';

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
    throw new Error(friendlyRouterError(error, options.port), { cause: error });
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

async function fetchProps(port: number): Promise<unknown | null> {
  try {
    const res = await loopbackFetch(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return JSON.parse(await res.text()) as unknown;
  } catch {
    return null;
  }
}

export async function loadModels(port: number, live: boolean): Promise<ModelSnapshot> {
  if (!live) return { ok: false, error: null, source: null, models: [] };
  const first = await fetchModels(port, '/models');
  let snap: ModelSnapshot;
  if (first.status === 200) snap = snapshotFromBody('/models', first.body);
  else if (first.status !== 0) {
    const second = await fetchModels(port, '/v1/models');
    if (second.status === 200) snap = snapshotFromBody('/v1/models', second.body);
    else return { ok: false, error: second.error || first.error, source: '/models', models: [] };
  } else {
    return { ok: false, error: first.error, source: null, models: [] };
  }
  if (!snap.ok || !snap.models.some((model) => model.vision === null)) return snap;
  const propsVision = readPropsVision(await fetchProps(port));
  return { ...snap, models: applyPropsVision(snap.models, propsVision) };
}
