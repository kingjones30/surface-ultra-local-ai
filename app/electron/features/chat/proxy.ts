import { errorText, formatRouterHttpError, isAbortError } from './http';

export interface ModelsPayload {
  ok: boolean;
  status: number;
  source: '/models' | '/v1/models' | null;
  body: string;
  error: string | null;
}

function routerUrl(port: number, pathname: string): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The router port is not set.');
  return `http://127.0.0.1:${port}${pathname}`;
}

async function tryGet(port: number, pathname: '/models' | '/v1/models'): Promise<ModelsPayload> {
  try {
    const res = await fetch(routerUrl(port, pathname), { signal: AbortSignal.timeout(5000) });
    const body = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      source: pathname,
      body,
      error: res.ok ? null : formatRouterHttpError(res.status, body),
    };
  } catch (error) {
    const timedOut = isAbortError(error);
    return {
      ok: false,
      status: 0,
      source: null,
      body: '',
      error: timedOut ? `The router did not answer on port ${port}.` : `The router is not answering on port ${port}.`,
    };
  }
}

export async function fetchRouterModelList(port: number): Promise<ModelsPayload> {
  const first = await tryGet(port, '/models');
  if (first.ok) return first;
  const second = await tryGet(port, '/v1/models');
  if (second.ok) return second;
  if (first.status === 0 && second.status === 0) return second.error ? second : first;
  return first.status ? first : second;
}

export async function postChatStream(
  port: number,
  body: unknown,
  signal: AbortSignal,
  write: (chunk: string) => void,
): Promise<void> {
  const json = JSON.stringify(body);
  if (json.length > 20_000_000) throw new Error('That message is too large to send.');
  let res: Response;
  try {
    res = await fetch(routerUrl(port, '/v1/chat/completions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: json,
      signal,
    });
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw error;
    throw new Error(`The router is not answering on port ${port}.`, { cause: error });
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(formatRouterHttpError(res.status, text));
  }
  if (!res.body) throw new Error('The router returned an empty stream.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    if (text) write(text);
  }
  const tail = decoder.decode();
  if (tail) write(tail);
}

export function streamFailure(error: unknown, port: number): string {
  if (isAbortError(error)) return '';
  const message = errorText(error);
  if (/failed to fetch|ECONNREFUSED|network/i.test(message)) return `The router is not answering on port ${port}.`;
  return message || `The router is not answering on port ${port}.`;
}
