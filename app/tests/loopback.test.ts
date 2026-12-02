import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import { createStreamBook } from '../electron/features/local/book';
import { parseLoopbackCall } from '../electron/features/local/parse';
import { ANSWER_WAIT_MS, MODEL_LOAD_WAIT_MS, connectError, headerWaitFor, startLoopback } from '../electron/features/local/request';
import { loopbackFetch, type LoopbackDeps } from '../src/lib/loopback';

const ID = '11111111-1111-4111-8111-111111111111';
const servers: http.Server[] = [];

function listen(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer();
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server, port });
    });
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe('loopback proxy', () => {
  it('calls 127.0.0.1 from node with no Origin and forwards the body', async () => {
    const { server, port } = await listen();
    let origin: string | undefined = 'missing';
    let method = '';
    let got = '';
    server.on('request', (req, res) => {
      origin = req.headers.origin;
      method = req.method ?? '';
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        got = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: one\n\n');
        res.end('data: two\n\n');
      });
    });
    const parts: string[] = [];
    let status = 0;
    await new Promise<void>((resolve, reject) => {
      startLoopback({
        id: ID,
        method: 'POST',
        url: `http://127.0.0.1:${port}/v1/chat/completions`,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: '{"stream":true}',
      }, {
        onStatus: (code) => { status = code; },
        onChunk: (chunk) => parts.push(Buffer.from(chunk).toString('utf8')),
        onDone: () => resolve(),
        onError: (message) => reject(new Error(message)),
      });
    });
    expect(origin).toBeUndefined();
    expect(method).toBe('POST');
    expect(got).toBe('{"stream":true}');
    expect(status).toBe(200);
    expect(parts.join('')).toBe('data: one\n\ndata: two\n\n');
  });

  it('ends the open call when abort happens before headers', async () => {
    const { port } = await listen();
    const message = await new Promise<string>((resolve) => {
      const handle = startLoopback({
        id: ID, method: 'GET', url: `http://127.0.0.1:${port}/hang`, headers: {},
      }, {
        onStatus: () => undefined,
        onChunk: () => undefined,
        onDone: () => resolve('done'),
        onError: (error) => resolve(error),
      });
      handle.abort();
    });
    expect(message.length).toBeGreaterThan(0);
  });

  it('waits long enough for a model swap on chat calls, and 20 s on everything else', () => {
    // A swap measured up to 54 s on the RTX Spark N1X; the scripts allow a load up to 5 minutes.
    expect(headerWaitFor({ method: 'POST', url: 'http://127.0.0.1:9930/v1/chat/completions' })).toBe(MODEL_LOAD_WAIT_MS);
    expect(MODEL_LOAD_WAIT_MS).toBeGreaterThan(300_000);
    expect(headerWaitFor({ method: 'GET', url: 'http://127.0.0.1:9930/models' })).toBe(ANSWER_WAIT_MS);
    expect(headerWaitFor({ method: 'GET', url: 'http://127.0.0.1:9940/health' })).toBe(ANSWER_WAIT_MS);
    expect(ANSWER_WAIT_MS).toBe(20_000);
  });

  it('keeps a chat call open while the router is still loading the model', async () => {
    const { server, port } = await listen();
    // The router sends no headers until the requested model is loaded. 25 s is past the old 20 s limit.
    server.on('request', (req, res) => {
      req.resume();
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end('data: ready\n\n'); }, 25_000);
    });
    const body = await new Promise<string>((resolve, reject) => {
      const parts: string[] = [];
      startLoopback({
        id: ID, method: 'POST', url: `http://127.0.0.1:${port}/v1/chat/completions`,
        headers: { 'Content-Type': 'application/json' }, body: '{}',
      }, {
        onStatus: () => undefined,
        onChunk: (chunk) => parts.push(Buffer.from(chunk).toString('utf8')),
        onDone: () => resolve(parts.join('')),
        onError: (message) => reject(new Error(message)),
      });
    });
    expect(body).toBe('data: ready\n\n');
  }, 40_000);

  it('says a refused connection is not answering', () => {
    expect(connectError(new Error('connect ECONNREFUSED 127.0.0.1:9930'), 9930)).toBe('Nothing is answering on port 9930.');
  });

  it('rejects anything that is not http://127.0.0.1', () => {
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:9930/models' }).ok).toBe(true);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://example.com/models' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'https://127.0.0.1:9930/models' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://user:pass@127.0.0.1:9930/models' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'TRACE', url: 'http://127.0.0.1:9930/models' }).ok).toBe(false);
  });

  it('aborts a request that was cancelled before it started', () => {
    const book = createStreamBook();
    expect(book.cancel(ID)).toBe('pending');
    let aborted = false;
    expect(book.begin(ID, () => { aborted = true; })).toBe('cancelled');
    expect(aborted).toBe(true);
    expect(book.cancel('')).toBe('ignored');
  });
});

describe('renderer loopback client', () => {
  function deps(open: (id: string, emit: (event: unknown) => void) => unknown): { deps: LoopbackDeps; calls: string[] } {
    const calls: string[] = [];
    const listeners = new Map<string, (payload: unknown) => void>();
    return {
      calls,
      deps: {
        async invoke(channel, payload) {
          calls.push(channel);
          if (channel !== 'local:open') return { ok: true };
          const id = String((payload as { id?: string }).id);
          const emit = listeners.get(`local:event:${id}`);
          return open(id, (event) => emit?.(event));
        },
        on(channel, cb) {
          listeners.set(channel, cb);
          return () => listeners.delete(channel);
        },
      },
    };
  }

  it('keeps chunks that arrive before the open call resolves', async () => {
    const harness = deps((_id, emit) => {
      emit({ b64: btoa('hello') });
      emit({ done: true });
      return { ok: true, status: 200 };
    });
    const res = await loopbackFetch('http://127.0.0.1:9930/models', {}, harness.deps);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello');
  });

  it('returns an HTTP error body instead of throwing', async () => {
    const harness = deps((_id, emit) => {
      emit({ b64: btoa('nope') });
      emit({ done: true });
      return { ok: true, status: 403 };
    });
    const res = await loopbackFetch('http://127.0.0.1:9930/v1/models', {}, harness.deps);
    expect(res.ok).toBe(false);
    expect(await res.text()).toBe('nope');
  });

  it('aborts through local:abort and surfaces AbortError', async () => {
    const harness = deps(() => ({ ok: false, aborted: true, error: 'Stopped.' }));
    const signal = new AbortController();
    signal.abort();
    await expect(loopbackFetch('http://127.0.0.1:9930/v1/models', { signal: signal.signal }, harness.deps)).rejects.toMatchObject({ name: 'AbortError' });
    expect(harness.calls[0]).toBe('local:abort');
    expect(harness.calls).toContain('local:open');
  });
});
