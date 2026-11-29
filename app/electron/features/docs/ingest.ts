import * as fs from 'fs';
import * as path from 'path';
import { ServiceError, type EmbedResult } from './embed';
import { extractBuffer } from './extract';
import { CHUNK_MAX_TOKENS, CHUNK_OVERLAP_TOKENS, CHUNK_TARGET_TOKENS, chunkDocument } from './logic/chunk';
import { cosineTopK } from './logic/cosine';
import { mapRerank, type RerankRow } from './logic/rerank';
import type { CollectionData, DraftChunk, Passage, StoredChunk, StoredFile } from './logic/types';
import { collectionDir, loadCollection, saveCollection } from './store';

export const COSINE_K = 40;
export const RERANK_K = 6;

export type Embedder = (texts: string[], inputType: 'document' | 'query') => Promise<EmbedResult>;
export type Reranker = (query: string, documents: string[]) => Promise<{ ok: boolean; model?: string | null; backend?: string | null; results?: RerankRow[]; error?: string }>;

export interface DocProgress {
  collectionId: string;
  fileName: string;
  phase: 'reading' | 'embedding' | 'done' | 'error';
  pages: number | null;
  chunks: number;
  embedded: number;
  seconds: number;
  error?: string;
}

function elapsed(started: number): number {
  return Number(((Date.now() - started) / 1000).toFixed(2));
}

function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() || 'document';
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120);
  return cleaned || 'document';
}

async function embedPieces(embed: Embedder, pieces: DraftChunk[], onOne?: (done: number, totalEstimate: number) => void): Promise<{ chunks: DraftChunk[]; vectors: Float32Array; dim: number; model: string | null; backend: string | null }> {
  const pending = pieces.map((piece) => ({ ...piece, depth: 0 }));
  const out: DraftChunk[] = [];
  const vecs: Float32Array[] = [];
  let dim = 0;
  let model: string | null = null;
  let backend: string | null = null;
  while (pending.length) {
    const item = pending.shift();
    if (!item) break;
    onOne?.(out.length, out.length + pending.length + 1);
    try {
      const result = await embed([item.text], 'document');
      const vector = result.vectors[0];
      if (!vector?.length) throw new Error('The embedding service returned an empty vector.');
      if (dim && vector.length !== dim) throw new Error('The embedding service changed vector size mid-file.');
      dim = vector.length;
      model = result.model;
      backend = result.backend;
      out.push({ text: item.text, page: item.page, pageEnd: item.pageEnd });
      vecs.push(vector);
    } catch (e) {
      const tooLong = e instanceof ServiceError && e.status === 400 && item.depth < 3 && item.text.length > 80;
      if (!tooLong) throw e;
      const mid = Math.floor(item.text.length / 2);
      const left = item.text.slice(0, mid).trim();
      const right = item.text.slice(mid).trim();
      if (right) pending.unshift({ ...item, text: right, depth: item.depth + 1 });
      if (left) pending.unshift({ ...item, text: left, depth: item.depth + 1 });
    }
  }
  const flat = new Float32Array(vecs.length * dim);
  vecs.forEach((vector, index) => flat.set(vector, index * dim));
  return { chunks: out, vectors: flat, dim, model, backend };
}

function replaceFile(data: CollectionData, vectors: Float32Array, fileId: string, chunks: StoredChunk[], fresh: Float32Array, dim: number): Float32Array {
  const keep: number[] = [];
  data.chunks.forEach((chunk, index) => { if (chunk.fileId !== fileId) keep.push(index); });
  const oldDim = data.dim ?? dim;
  const kept = new Float32Array(keep.length * oldDim);
  if (oldDim && vectors.length >= data.chunks.length * oldDim) {
    keep.forEach((src, dst) => kept.set(vectors.subarray(src * oldDim, (src + 1) * oldDim), dst * oldDim));
  }
  const merged = new Float32Array(kept.length + fresh.length);
  merged.set(kept, 0);
  merged.set(fresh, kept.length);
  data.chunks = [...keep.map((index) => data.chunks[index]), ...chunks];
  data.dim = data.chunks.length ? dim || oldDim : data.dim;
  return merged;
}

export async function addDocument(opts: {
  root: string;
  collectionId: string;
  name: string;
  sourcePath: string;
  bytes: Buffer;
  embed: Embedder;
  onProgress?: (progress: DocProgress) => void;
  fileId?: string;
}): Promise<StoredFile> {
  const started = Date.now();
  const loaded = loadCollection(opts.root, opts.collectionId);
  const data = loaded.data;
  const existing = opts.fileId
    ? data.files.find((file) => file.id === opts.fileId)
    : data.files.find((file) => file.path === opts.sourcePath);
  const fileId = existing?.id ?? crypto.randomUUID();
  const report = (patch: Partial<DocProgress>) => opts.onProgress?.({
    collectionId: opts.collectionId,
    fileName: opts.name,
    phase: 'reading',
    pages: null,
    chunks: 0,
    embedded: 0,
    seconds: elapsed(started),
    ...patch,
  });
  const fail = (message: string, pages: number | null): StoredFile => {
    const file: StoredFile = {
      id: fileId,
      name: opts.name,
      path: opts.sourcePath,
      status: 'error',
      error: message,
      pages,
      chunks: data.chunks.filter((chunk) => chunk.fileId === fileId).length,
      seconds: elapsed(started),
      updatedAt: new Date().toISOString(),
    };
    const others = data.files.filter((item) => item.id !== fileId);
    data.files = [...others, file];
    data.updatedAt = file.updatedAt;
    saveCollection(opts.root, data, loaded.vectors);
    report({ phase: 'error', pages, chunks: file.chunks, seconds: file.seconds, error: message });
    return file;
  };
  try {
    report({ phase: 'reading' });
    const extracted = await extractBuffer(opts.name, opts.bytes);
    const joined = extracted.parts.map((part) => part.text).join('').trim();
    if (!joined) return fail('No text found in this file.', extracted.pages);
    const drafts = chunkDocument(extracted.parts, { targetTokens: CHUNK_TARGET_TOKENS, overlapTokens: CHUNK_OVERLAP_TOKENS, maxTokens: CHUNK_MAX_TOKENS });
    if (!drafts.length) return fail('No text found in this file.', extracted.pages);
    report({ phase: 'embedding', pages: extracted.pages, chunks: drafts.length, embedded: 0 });
    const embedded = await embedPieces(opts.embed, drafts, (done, total) => {
      report({ phase: 'embedding', pages: extracted.pages, chunks: total, embedded: done });
    });
    if (data.dim && embedded.dim !== data.dim) return fail('The embedding size does not match this collection. Re-index the other files before adding this one.', extracted.pages);
    const stored: StoredChunk[] = embedded.chunks.map((chunk) => ({
      id: crypto.randomUUID(),
      fileId,
      fileName: opts.name,
      page: chunk.page,
      pageEnd: chunk.pageEnd,
      text: chunk.text,
    }));
    const vectors = replaceFile(data, loaded.vectors, fileId, stored, embedded.vectors, embedded.dim);
    const file: StoredFile = {
      id: fileId,
      name: opts.name,
      path: opts.sourcePath,
      status: 'ready',
      error: null,
      pages: extracted.pages,
      chunks: stored.length,
      seconds: elapsed(started),
      updatedAt: new Date().toISOString(),
    };
    data.files = [...data.files.filter((item) => item.id !== fileId), file];
    data.updatedAt = file.updatedAt;
    data.dim = embedded.dim;
    saveCollection(opts.root, data, vectors);
    report({ phase: 'done', pages: file.pages, chunks: file.chunks, embedded: file.chunks, seconds: file.seconds });
    return file;
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e), null);
  }
}

export function copyOriginal(root: string, collectionId: string, fileId: string, name: string, bytes: Buffer): string {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(fileId)) throw new Error('That file id is not valid.');
  const dir = path.join(collectionDir(root, collectionId), 'originals', fileId);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, safeName(name));
  fs.writeFileSync(dest, bytes);
  return dest;
}

export async function retrievePassages(opts: {
  root: string;
  collectionId: string;
  question: string;
  embed: Embedder;
  rerank: Reranker;
}): Promise<{ passages: Passage[]; embedModel: string | null; embedBackend: string | null; rerankModel: string | null; rerankBackend: string | null }> {
  const { data, vectors } = loadCollection(opts.root, opts.collectionId);
  if (!data.chunks.length || !data.dim) throw new Error('This collection has no passages yet. Add a document that contains text.');
  const embedded = await opts.embed([opts.question], 'query');
  if (embedded.dim !== data.dim || !embedded.vectors[0]) throw new Error('The embedding size does not match this collection. Re-index it.');
  const top = cosineTopK(embedded.vectors[0], vectors, data.dim, COSINE_K);
  if (!top.length) throw new Error('No passages matched.');
  const ranked = await opts.rerank(opts.question, top.map((row) => data.chunks[row.index].text));
  if (!ranked.ok || !ranked.results) throw new Error(ranked.error || 'The services did not re-rank these passages.');
  const picked = mapRerank(top.map((row) => row.index), ranked.results, RERANK_K);
  const passages = picked.map((row, index) => {
    const chunk = data.chunks[row.chunkIndex];
    return {
      n: index + 1,
      chunkId: chunk.id,
      fileName: chunk.fileName,
      page: chunk.page,
      pageEnd: chunk.pageEnd,
      text: chunk.text,
      score: Number.isFinite(row.score) ? row.score : null,
    };
  });
  if (!passages.length) throw new Error('No passages matched.');
  return { passages, embedModel: embedded.model, embedBackend: embedded.backend, rerankModel: ranked.model ?? null, rerankBackend: ranked.backend ?? null };
}
