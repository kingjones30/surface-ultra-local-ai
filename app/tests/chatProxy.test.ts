import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'http';
import { fetchRouterModelList, postChatStream, streamFailure } from '../electron/features/chat/proxy';

const servers: http.Server[] = [];

function listen(server: http.Server): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('no port');
      resolve(address.port);
    });
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    if (server.listening) server.close(() => resolve());
    else resolve();
  })));
});

describe('router proxy', () => {
  it('prefers /models and falls back to /v1/models', async () => {
    const loaded = http.createServer((req, res) => {
      if (req.url === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'muse-glimmer-30b-fast', status: { value: 'loaded' } }] }));
        return;
      }
      res.writeHead(500);
      res.end('no');
    });
    const loadedPort = await listen(loaded);
    const first = await fetchRouterModelList(loadedPort);
    expect(first.ok).toBe(true);
    expect(first.source).toBe('/models');
    expect(first.body).toContain('loaded');

    const fallback = http.createServer((req, res) => {
      if (req.url === '/models') {
        res.writeHead(404);
        res.end('missing');
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen3.8-27b-fast' }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const fallbackPort = await listen(fallback);
    const second = await fetchRouterModelList(fallbackPort);
    expect(second.ok).toBe(true);
    expect(second.source).toBe('/v1/models');
    expect(second.body).toContain('qwen3.8-27b-fast');
  });

  it('streams chat chunks and surfaces the router error text', async () => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
          const body = JSON.parse(raw) as { model?: string };
          if (body.model === 'bad') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'unknown model' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"Hel');
          setTimeout(() => {
            res.write('lo"}}]}\n\ndata: [DONE]\n\n');
            res.end();
          }, 20);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const port = await listen(server);
    const parts: string[] = [];
    await postChatStream(port, {
      model: 'muse-glimmer-30b-fast',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
    }, new AbortController().signal, (chunk) => parts.push(chunk));
    expect(parts.join('')).toContain('Hello');
    expect(parts.join('')).toContain('[DONE]');

    await expect(postChatStream(port, {
      model: 'bad',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
    }, new AbortController().signal, () => undefined)).rejects.toThrow('unknown model');
  });

  it('stops a hanging stream when the caller aborts', async () => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
      req.on('close', () => { if (!res.writableEnded) res.end(); });
    });
    const port = await listen(server);
    const ctrl = new AbortController();
    const pending = postChatStream(port, {
      model: 'muse-glimmer-30b-fast',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
    }, ctrl.signal, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));
    ctrl.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(streamFailure(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }), port)).toBe('');
  });

  it('refuses a body that is too large before calling the router', async () => {
    await expect(postChatStream(9, {
      model: 'muse-glimmer-30b-fast',
      messages: [{ role: 'user', content: 'x'.repeat(20_000_000) }],
      stream: true,
    }, new AbortController().signal, () => undefined)).rejects.toThrow(/too large/);
  });
});
