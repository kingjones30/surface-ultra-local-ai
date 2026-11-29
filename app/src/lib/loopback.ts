import { bridge } from '../bridge';

export interface LoopbackInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface LoopbackDeps {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(channel: string, cb: (payload: unknown) => void): () => void;
}

export interface LoopbackResponse {
  status: number;
  ok: boolean;
  text(): Promise<string>;
  body: ReadableStream<Uint8Array>;
}

interface StreamEvent {
  b64?: string;
  done?: boolean;
  error?: string;
  aborted?: boolean;
}

interface OpenResult {
  ok?: boolean;
  status?: number;
  error?: string;
  aborted?: boolean;
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function defaultDeps(): LoopbackDeps {
  if (!bridge) throw new Error('Available in the installed app.');
  const api = bridge;
  return {
    invoke: (channel, payload) => api.invoke(channel, payload),
    on: (channel, cb) => api.on(channel, cb),
  };
}

/** Ask the main process to call 127.0.0.1. The window never opens that connection itself. */
export async function loopbackFetch(url: string, init: LoopbackInit = {}, deps: LoopbackDeps = defaultDeps()): Promise<LoopbackResponse> {
  const id = crypto.randomUUID();
  const channel = `local:event:${id}`;
  const queue: StreamEvent[] = [];
  let waiter: ((event: StreamEvent) => void) | null = null;
  let closed = false;
  const off = deps.on(channel, (payload) => {
    if (closed || !payload || typeof payload !== 'object') return;
    const event = payload as StreamEvent;
    if (waiter) {
      const resume = waiter;
      waiter = null;
      resume(event);
    } else queue.push(event);
  });
  const onAbort = () => {
    void deps.invoke('local:abort', { id }).catch(() => undefined);
  };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    off();
    init.signal?.removeEventListener('abort', onAbort);
  };
  if (init.signal?.aborted) await deps.invoke('local:abort', { id }).catch(() => undefined);
  else if (init.signal) init.signal.addEventListener('abort', onAbort, { once: true });

  let opened: OpenResult;
  try {
    opened = await deps.invoke('local:open', {
      id,
      method: init.method ?? 'GET',
      url,
      headers: init.headers ?? {},
      body: init.body,
    }) as OpenResult;
  } catch (error) {
    cleanup();
    throw error instanceof Error ? error : new Error(String(error));
  }
  if (!opened || opened.ok === false) {
    cleanup();
    if (opened?.aborted || init.signal?.aborted) throw abortError();
    throw new Error(opened?.error || 'The local service did not answer.');
  }

  const nextEvent = (): Promise<StreamEvent> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => { waiter = resolve; });
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const event = await nextEvent();
      if (typeof event.b64 === 'string' && event.b64) controller.enqueue(bytesFromBase64(event.b64));
      if (event.done || event.error || event.aborted) {
        cleanup();
        if (event.aborted) controller.error(abortError());
        else if (event.error) controller.error(new Error(event.error));
        else controller.close();
      }
    },
    cancel() {
      onAbort();
      cleanup();
    },
  });
  const status = typeof opened.status === 'number' ? opened.status : 0;
  return {
    status,
    ok: status >= 200 && status < 300,
    body,
    async text() {
      const reader = body.getReader();
      const decoder = new TextDecoder();
      let out = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) out += decoder.decode(value, { stream: true });
      }
      return out + decoder.decode();
    },
  };
}
