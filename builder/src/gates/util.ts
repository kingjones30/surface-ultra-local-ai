// Shared helpers for the measured gates. A gate records what it observed; it does not ask the model whether it passed.
import type { GateId, GateResult, GateStatus } from '../types.js';

export function errorText(e: unknown): string {
  if (e instanceof Error) {
    const cause = e.cause instanceof Error ? e.cause.message : '';
    return cause && !e.message.includes(cause) ? `${e.message}: ${cause}` : e.message;
  }
  return String(e);
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function n1(n: number): string {
  return n.toFixed(1);
}

export function clip(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}...`;
}

export interface JsonResponse {
  status: number;
  json: unknown;
}

/** OpenAI-compatible JSON call. `timeoutMs` aborts the request; a non-JSON body comes back as `json: null`. */
export async function requestJson(
  url: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<JsonResponse> {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  const res = await fetch(url, {
    method: init.method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    body,
    signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
  });
  const raw = await res.text();
  let json: unknown = null;
  if (raw) {
    try { json = JSON.parse(raw) as unknown; } catch { json = null; }
  }
  return { status: res.status, json };
}

export function messageText(message: unknown): string {
  if (!isRecord(message)) return '';
  const content = message.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (isRecord(part) && typeof part.text === 'string') return part.text;
      return '';
    }).join('').trim();
  }
  return '';
}

/** llama.cpp reports a reused prefix as `usage.prompt_tokens_details.cached_tokens` or `timings.cache_n`. */
export function cachedTokens(body: unknown): number | null {
  if (!isRecord(body)) return null;
  const usage = isRecord(body.usage) ? body.usage : undefined;
  const details = usage && isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : undefined;
  if (details && details.cached_tokens !== undefined && details.cached_tokens !== null) {
    const n = Number(details.cached_tokens);
    return Number.isFinite(n) ? n : null;
  }
  const timings = isRecord(body.timings) ? body.timings : undefined;
  if (timings && timings.cache_n !== undefined && timings.cache_n !== null) {
    const n = Number(timings.cache_n);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function promptTokens(body: unknown): number | null {
  if (!isRecord(body) || !isRecord(body.usage)) return null;
  if (body.usage.prompt_tokens === undefined || body.usage.prompt_tokens === null) return null;
  const n = Number(body.usage.prompt_tokens);
  return Number.isFinite(n) ? n : null;
}

export function modelRows(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return [];
  return body.data.filter(isRecord);
}

/** Router model state. `null` means the id is not listed. */
export function modelState(body: unknown, id: string): string | null {
  const row = modelRows(body).find((m) => m.id === id);
  if (!row) return null;
  const status = row.status;
  if (typeof status === 'string') return status;
  if (isRecord(status) && typeof status.value === 'string') return status.value;
  return 'listed';
}

export function gateResult(
  id: GateId,
  status: GateStatus,
  measured: GateResult['measured'],
  threshold: GateResult['threshold'],
  detail: string,
  startedMs: number,
): GateResult {
  return { id, status, measured, threshold, detail, durationMs: Date.now() - startedMs };
}
