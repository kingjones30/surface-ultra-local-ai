import * as http from 'http';
import type { LoopbackCall } from './parse';

const CHUNK = 32 * 1024;

/** How long a status or health call may wait for the response headers. */
export const ANSWER_WAIT_MS = 20_000;
/**
 * How long a chat call may wait for the response headers. A chat request that names a model the router has not
 * loaded waits while the router swaps models (12.8-54 s measured, see docs/model-swapping.md), and the scripts allow
 * a load up to 5 minutes, so this covers that with some margin. The user can press Stop at any time.
 */
export const MODEL_LOAD_WAIT_MS = 330_000;

class AnswerTimeout extends Error {}

export function headerWaitFor(call: Pick<LoopbackCall, 'method' | 'url'>): number {
  const { pathname } = new URL(call.url);
  return call.method === 'POST' && pathname === '/v1/chat/completions' ? MODEL_LOAD_WAIT_MS : ANSWER_WAIT_MS;
}

export function connectError(error: unknown, port: number): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof AnswerTimeout) return message;
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|socket hang up/i.test(message)) {
    return `Nothing is answering on port ${port}.`;
  }
  return message || `Nothing is answering on port ${port}.`;
}

function timeoutMessage(waitMs: number): string {
  return waitMs === MODEL_LOAD_WAIT_MS
    ? `The model did not start answering within ${Math.round(waitMs / 60_000 * 10) / 10} minutes. It may have failed to load: see Logs.`
    : 'The service did not answer in time.';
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
  const waitMs = headerWaitFor(call);
  req.setTimeout(waitMs, () => {
    if (!headersSent) req.destroy(new AnswerTimeout(timeoutMessage(waitMs)));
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
