import * as http from 'http';
import type { LoopbackCall } from './parse';

const CHUNK = 32 * 1024;

export function connectError(error: unknown, port: number): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|timed out|did not answer|socket hang up/i.test(message)) {
    return `Nothing is answering on port ${port}.`;
  }
  return message || `Nothing is answering on port ${port}.`;
}

export interface LoopbackHandlers {
  onStatus: (status: number) => void;
  onChunk: (chunk: Buffer) => void;
  onDone: () => void;
  onError: (message: string) => void;
}

/**
 * Node HTTP to 127.0.0.1. No Origin header is set, so the router's browser CORS check does not apply.
 * Redirects are not followed.
 */
export function startLoopback(call: LoopbackCall, handlers: LoopbackHandlers): { abort: () => void } {
  const url = new URL(call.url);
  const port = Number(url.port);
  const body = call.body != null ? Buffer.from(call.body, 'utf8') : undefined;
  const headers: Record<string, string> = { ...call.headers };
  if (body) headers['Content-Length'] = String(body.length);
  let finished = false;
  let headersSent = false;
  let dropped = false;
  const fail = (error: unknown) => {
    if (finished) return;
    finished = true;
    handlers.onError(connectError(error, port));
  };
  const req = http.request({
    hostname: '127.0.0.1',
    port,
    path: `${url.pathname}${url.search}`,
    method: call.method,
    headers,
  }, (res) => {
    if (finished || dropped) { res.resume(); return; }
    headersSent = true;
    req.setTimeout(0);
    handlers.onStatus(res.statusCode ?? 0);
    res.on('data', (chunk: Buffer) => {
      if (finished || dropped) return;
      for (let i = 0; i < chunk.length; i += CHUNK) handlers.onChunk(chunk.subarray(i, i + CHUNK));
    });
    res.on('end', () => { if (!finished) { finished = true; handlers.onDone(); } });
    res.on('error', (error) => fail(error));
  });
  req.setTimeout(20000, () => {
    if (!headersSent) req.destroy(new Error('The service did not answer in time.'));
  });
  req.on('error', (error) => fail(error));
  if (body && body.length) req.write(body);
  req.end();
  return {
    abort() {
      dropped = true;
      req.destroy();
    },
  };
}
