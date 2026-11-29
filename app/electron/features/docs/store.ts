import * as fs from 'fs';
import * as path from 'path';
import type { CollectionData } from './logic/types';

export function collectionDir(root: string, id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('That collection id is not valid.');
  const base = path.resolve(root);
  const dir = path.resolve(base, id);
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (!dir.startsWith(prefix)) throw new Error('That collection id is not valid.');
  return dir;
}

function vectorsToBuffer(data: Float32Array): Buffer {
  const copy = new Uint8Array(data.byteLength);
  copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return Buffer.from(copy.buffer);
}

function atomicWrite(file: string, data: Buffer): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, `${file}.bak`); } catch { /* the new file still replaces it */ }
  }
  fs.renameSync(tmp, file);
}

export function saveCollection(root: string, data: CollectionData, vectors: Float32Array): void {
  const dim = data.dim ?? 0;
  const expected = dim * data.chunks.length;
  if (dim > 0 && vectors.length !== expected) throw new Error('The index vectors do not match the passages.');
  const dir = collectionDir(root, data.id);
  fs.mkdirSync(dir, { recursive: true });
  atomicWrite(path.join(dir, 'chunks.json'), Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
  if (dim > 0) atomicWrite(path.join(dir, 'vectors.f32'), vectorsToBuffer(vectors));
}

export function loadCollection(root: string, id: string): { data: CollectionData; vectors: Float32Array } {
  const dir = collectionDir(root, id);
  const jsonPath = path.join(dir, 'chunks.json');
  if (!fs.existsSync(jsonPath)) throw new Error('That collection is not on this PC.');
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as CollectionData;
  const dim = data.dim ?? 0;
  const count = data.chunks?.length ?? 0;
  if (!dim || !count) return { data, vectors: new Float32Array(0) };
  const buf = fs.readFileSync(path.join(dir, 'vectors.f32'));
  if (buf.byteLength !== count * dim * 4) throw new Error('The index file does not match its passages. Re-index this collection.');
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return { data, vectors: new Float32Array(copy.buffer) };
}

export function listCollections(root: string): CollectionData[] {
  if (!fs.existsSync(root)) return [];
  const out: CollectionData[] = [];
  for (const name of fs.readdirSync(root)) {
    const jsonPath = path.join(root, name, 'chunks.json');
    if (!fs.existsSync(jsonPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as CollectionData;
      if (data.id !== name) continue;
      out.push(data);
    } catch { /* a broken folder is skipped, not invented */ }
  }
  out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name));
  return out;
}

export function createCollection(root: string, name: string, id: string = crypto.randomUUID()): CollectionData {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Type a name first.');
  const now = new Date().toISOString();
  const data: CollectionData = { id, name: trimmed, createdAt: now, updatedAt: now, dim: null, files: [], chunks: [] };
  saveCollection(root, data, new Float32Array(0));
  return data;
}

export function renameCollection(root: string, id: string, name: string): CollectionData {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Type a name first.');
  const { data, vectors } = loadCollection(root, id);
  data.name = trimmed;
  data.updatedAt = new Date().toISOString();
  saveCollection(root, data, vectors);
  return data;
}

export function removeCollection(root: string, id: string): void {
  const dir = collectionDir(root, id);
  if (!fs.existsSync(dir)) throw new Error('That collection is not on this PC.');
  fs.rmSync(dir, { recursive: true, force: true });
}
