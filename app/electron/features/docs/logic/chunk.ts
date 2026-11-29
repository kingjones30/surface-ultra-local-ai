import type { DraftChunk, TextPart } from './types';

export interface TokenSpan { start: number; end: number }
export interface RawChunk { text: string; start: number; end: number }

export interface ChunkOptions {
  targetTokens?: number;
  overlapTokens?: number;
  maxTokens?: number;
}

export const CHUNK_TARGET_TOKENS = 800;
export const CHUNK_OVERLAP_TOKENS = 100;
/** The default NPU embedder (Nemotron-3-Embed-1B) rejects inputs over 512 tokens. */
export const CHUNK_MAX_TOKENS = 480;

/** Over-split words so a chunk stays under the embedder's real tokenizer. */
export function approximateTokenSpans(text: string): TokenSpan[] {
  const spans: TokenSpan[] = [];
  const re = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const word = match[0];
    const at = match.index;
    if (word.length <= 4) spans.push({ start: at, end: at + word.length });
    else {
      for (let i = 0; i < word.length; i += 4) {
        spans.push({ start: at + i, end: at + Math.min(word.length, i + 4) });
      }
    }
  }
  return spans;
}

export function chunkText(text: string, opts: ChunkOptions = {}): RawChunk[] {
  const target = opts.targetTokens ?? CHUNK_TARGET_TOKENS;
  const max = opts.maxTokens ?? target;
  const size = Math.max(1, Math.min(target, max));
  const overlap = Math.max(0, Math.min(opts.overlapTokens ?? CHUNK_OVERLAP_TOKENS, size - 1));
  const step = Math.max(1, size - overlap);
  const spans = approximateTokenSpans(text);
  if (!spans.length) return [];
  const chunks: RawChunk[] = [];
  for (let i = 0; i < spans.length; i += step) {
    const slice = spans.slice(i, i + size);
    if (!slice.length) break;
    const start = slice[0].start;
    const end = slice[slice.length - 1].end;
    const body = text.slice(start, end).trim();
    if (body) chunks.push({ text: body, start, end });
    if (i + size >= spans.length) break;
  }
  return chunks;
}

export function chunkDocument(parts: TextPart[], opts?: ChunkOptions): DraftChunk[] {
  const ranges: { page: number | null; start: number; end: number }[] = [];
  let combined = '';
  for (const part of parts) {
    const piece = part.text.trim();
    if (!piece) continue;
    if (combined.length) combined += '\n\n';
    const start = combined.length;
    combined += piece;
    ranges.push({ page: part.page, start, end: combined.length });
  }
  return chunkText(combined, opts).map((chunk) => {
    const hit = ranges.filter((range) => range.end > chunk.start && range.start < chunk.end);
    const page = hit[0]?.page ?? null;
    const pageEnd = hit.length ? hit[hit.length - 1].page : page;
    return { text: chunk.text, page, pageEnd };
  });
}
