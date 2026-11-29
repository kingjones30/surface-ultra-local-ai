import * as http from 'http';

export class ServiceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface EmbedResult {
  vectors: Float32Array[];
  dim: number;
  model: string | null;
  backend: string | null;
}

export function parseEmbeddings(body: unknown): { vectors: Float32Array[]; model: string | null; backend: string | null } {
  if (!body || typeof body !== 'object') throw new Error('The embedding service returned something that was not JSON.');
  const obj = body as { data?: unknown; model?: unknown; backend?: unknown };
  if (!Array.isArray(obj.data)) throw new Error('The embedding service did not return vectors.');
  const rows = [...obj.data].sort((a, b) => Number((a as { index?: number }).index ?? 0) - Number((b as { index?: number }).index ?? 0));
  const vectors: Float32Array[] = [];
  for (const row of rows) {
    const embedding = (row as { embedding?: unknown }).embedding;
    if (!Array.isArray(embedding) || embedding.some((n) => typeof n !== 'number' || !Number.isFinite(n as number))) {
      throw new Error('The embedding service returned a vector that was not numbers.');
    }
    vectors.push(Float32Array.from(embedding as number[]));
  }
  return {
    vectors,
    model: typeof obj.model === 'string' ? obj.model : null,
    backend: typeof obj.backend === 'string' ? obj.backend : null,
  };
}

function errorDetail(status: number, body: string): string {
  try {
    const json = JSON.parse(body) as { detail?: unknown };
    if (typeof json.detail === 'string' && json.detail.trim()) return json.detail;
    if (json.detail) return JSON.stringify(json.detail);
  } catch { /* plain text below */ }
  const text = body.trim();
  return text ? `The services answered ${status}: ${text.slice(0, 300)}` : `The services answered ${status}.`;
}

function postJson(port: number, pathname: string, payload: unknown, timeoutMs: number): Promise<{ status: number; body: string }> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(new Error('The services port is not valid.'));
  const data = Buffer.from(JSON.stringify(payload), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(data.length) },
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('The services did not answer in time.')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

/** Default embedder: the request does not name a model. */
export async function embedOnLoopback(port: number, texts: string[], inputType: 'document' | 'query'): Promise<EmbedResult> {
  const res = await postJson(port, '/v1/embeddings', { input: texts, input_type: inputType }, 300000);
  let json: unknown = null;
  try { json = JSON.parse(res.body); } catch { json = null; }
  if (res.status !== 200) throw new ServiceError(res.status, errorDetail(res.status, res.body));
  const parsed = parseEmbeddings(json);
  if (parsed.vectors.length !== texts.length) throw new Error('The embedding service returned a different number of vectors than texts.');
  const dim = parsed.vectors[0]?.length ?? 0;
  if (!dim || parsed.vectors.some((vector) => vector.length !== dim)) throw new Error('The embedding service returned vectors of different sizes.');
  return { ...parsed, dim };
}
