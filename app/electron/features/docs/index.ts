import { app, dialog, type IpcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { Host } from '../../host';
import { embedOnLoopback } from './embed';
import { docKind } from './extract';
import { addDocument, copyOriginal, retrievePassages, type DocProgress } from './ingest';
import { MAX_DOCUMENT_BYTES } from './logic/limits';
import type { StoredFile } from './logic/types';
import { createCollection, listCollections, loadCollection, removeCollection, renameCollection } from './store';
import { readableUserFile } from '../../pathGuard';

export const prefixes = ['docs'] as const;

const MAX_BYTES = MAX_DOCUMENT_BYTES;
const busy = new Set<string>();

function docsRoot(productName: string): string {
  const local = process.env.LOCALAPPDATA?.trim()
    ? process.env.LOCALAPPDATA
    : path.join(app.getPath('home'), 'AppData', 'Local');
  return path.join(local, productName.trim() || 'Super Ultra', 'docs');
}

function asBuffer(data: unknown): Buffer | null {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  return null;
}

function summary(data: ReturnType<typeof listCollections>[number]) {
  return {
    id: data.id,
    name: data.name,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    dim: data.dim,
    chunks: data.chunks.length,
    files: data.files,
  };
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function register(ipc: IpcMain, ctx: Host) {
  const root = () => docsRoot(ctx.brand.productName);
  const embed = async (texts: string[], inputType: 'document' | 'query') => {
    const health = await ctx.servicesHealth();
    if (!health.running || !health.servicesPort) throw new Error(health.error || 'The services are not running.');
    return embedOnLoopback(health.servicesPort, texts, inputType);
  };
  const progress = (payload: DocProgress) => ctx.send('docs:progress', payload);

  async function indexFile(collectionId: string, filePath: string, fileId?: string): Promise<{ file?: StoredFile; error?: string }> {
    const opened = readableUserFile(filePath);
    if (!opened.ok) return { error: opened.error };
    filePath = opened.path;
    const name = path.basename(filePath);
    if (!docKind(name)) return { error: `${name}: use a PDF, Word, Markdown, text, or HTML file.` };
    let size = 0;
    try { size = fs.statSync(filePath).size; } catch (e) { return { error: message(e) }; }
    if (size > MAX_BYTES) return { error: `${name} is larger than 80 MB, so it was not read.` };
    const bytes = fs.readFileSync(filePath);
    const file = await addDocument({
      root: root(), collectionId, name, sourcePath: filePath, bytes, fileId,
      embed, onProgress: progress,
    });
    return { file, error: file.error ?? undefined };
  }

  async function locked<T>(id: string, fn: () => Promise<T>): Promise<T | { ok: false; error: string }> {
    if (busy.has(id)) return { ok: false, error: 'This collection is still being read. Wait for it to finish.' };
    busy.add(id);
    try { return await fn(); }
    finally { busy.delete(id); }
  }

  ipc.handle('docs:info', () => ({ root: root() }));
  ipc.handle('docs:list', () => ({ collections: listCollections(root()).map(summary) }));
  ipc.handle('docs:create', (_event, name: string) => {
    try { return { ok: true, collection: summary(createCollection(root(), String(name ?? ''))) }; }
    catch (e) { return { ok: false, error: message(e) }; }
  });
  ipc.handle('docs:rename', (_event, id: string, name: string) => {
    try { return { ok: true, collection: summary(renameCollection(root(), String(id), String(name ?? ''))) }; }
    catch (e) { return { ok: false, error: message(e) }; }
  });
  ipc.handle('docs:delete', (_event, id: string) => {
    const key = String(id);
    if (busy.has(key)) return { ok: false, error: 'This collection is still being read. Wait for it to finish.' };
    try { removeCollection(root(), key); return { ok: true }; }
    catch (e) { return { ok: false, error: message(e) }; }
  });
  ipc.handle('docs:pick', async (_event, id: string) => {
    const picked = await dialog.showOpenDialog({
      title: 'Add documents',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'md', 'markdown', 'txt', 'html', 'htm'] }],
    });
    if (picked.canceled || !picked.filePaths.length) return { ok: true, cancelled: true, files: [], errors: [] };
    return locked(String(id), async () => {
      const files: StoredFile[] = [];
      const errors: string[] = [];
      for (const filePath of picked.filePaths) {
        const result = await indexFile(String(id), filePath);
        if (result.file) files.push(result.file);
        if (result.error && result.file?.status !== 'error') errors.push(result.error);
        if (result.file?.status === 'error' && result.file.error) errors.push(result.file.error);
      }
      return { ok: true, cancelled: false, files, errors };
    });
  });
  ipc.handle('docs:add', async (_event, id: string, incoming: { name?: string; path?: string; data?: unknown }[]) => {
    const filesIn = Array.isArray(incoming) ? incoming : [];
    return locked(String(id), async () => {
      const files: StoredFile[] = [];
      const errors: string[] = [];
      for (const item of filesIn) {
        const name = String(item?.name ?? '');
        try {
          if (item?.path && typeof item.path === 'string') {
            const result = await indexFile(String(id), item.path);
            if (result.file) files.push(result.file);
            if (result.error && result.file?.status !== 'error') errors.push(result.error);
            continue;
          }
          const bytes = asBuffer(item?.data);
          if (!bytes) { errors.push(`${name || 'A file'} could not be read.`); continue; }
          if (!docKind(name)) { errors.push(`${name}: use a PDF, Word, Markdown, text, or HTML file.`); continue; }
          if (bytes.length > MAX_BYTES) { errors.push(`${name} is larger than 80 MB, so it was not read.`); continue; }
          const fileId = crypto.randomUUID();
          const stored = copyOriginal(root(), String(id), fileId, name, bytes);
          const file = await addDocument({
            root: root(), collectionId: String(id), name, sourcePath: stored, bytes, fileId,
            embed, onProgress: progress,
          });
          files.push(file);
        } catch (e) { errors.push(message(e)); }
      }
      return { ok: true, files, errors };
    });
  });
  ipc.handle('docs:reindex', async (_event, id: string, fileId: string) => locked(String(id), async () => {
    try {
      const { data } = loadCollection(root(), String(id));
      const file = data.files.find((item) => item.id === String(fileId));
      if (!file) return { ok: false, error: 'That file is not in this collection.' };
      if (!fs.existsSync(file.path)) return { ok: false, error: 'That file is no longer where it was saved.' };
      const result = await indexFile(String(id), file.path, file.id);
      return { ok: result.file?.status === 'ready', file: result.file, error: result.error };
    } catch (e) { return { ok: false, error: message(e) }; }
  }));
  ipc.handle('docs:ask', async (_event, id: string, question: string) => {
    const asked = String(question ?? '').trim();
    if (!asked) return { ok: false, error: 'Type a question first.' };
    try {
      const found = await retrievePassages({
        root: root(),
        collectionId: String(id),
        question: asked,
        embed,
        rerank: (query, documents) => ctx.servicesRerank(query, documents),
      });
      return { ok: true, ...found };
    } catch (e) { return { ok: false, error: message(e) }; }
  });
}
