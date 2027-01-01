import * as path from 'path';
import type { IpcMain, WebContents } from 'electron';
import type { Host } from '../../host';
import { sanitizeCompletion } from './body';
import { nodeChatFs } from './files';
import { errorText, isAbortError } from './http';
import { fetchRouterModelList, postChatStream, streamFailure } from './proxy';
import { chatsFolderName, deleteChat, exportChatMarkdown, exportFileName, isChatId, listChats, openChat, readChat, renameChat, saveChat } from './store';

const streams = new Map<string, AbortController>();

function chatDirectory(ctx: Host): string {
  const folder = chatsFolderName(ctx.brand.productName);
  const root = process.env.LOCALAPPDATA;
  if (!root) throw new Error('LOCALAPPDATA is not set, so chats cannot be saved.');
  return path.join(root, folder, 'chats');
}

function storeOf(ctx: Host) {
  return nodeChatFs(chatDirectory(ctx));
}

function portOf(ctx: Host): number | null {
  const port = ctx.loadSettings().routerPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

function readRequest(payload: unknown): { id: string; body: ReturnType<typeof sanitizeCompletion> } | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as { id?: unknown; body?: unknown };
  if (typeof record.id !== 'string' || !isChatId(record.id)) return null;
  const body = sanitizeCompletion(record.body);
  if (!body) return null;
  return { id: record.id, body };
}

async function runStream(sender: WebContents, id: string, port: number, body: unknown, ctrl: AbortController) {
  const send = (payload: unknown) => {
    if (sender.isDestroyed()) {
      ctrl.abort();
      return;
    }
    sender.send('chat:stream', payload);
  };
  try {
    await postChatStream(port, body, ctrl.signal, (chunk) => send({ id, text: chunk }));
    send({ id, done: true });
  } catch (error) {
    if (ctrl.signal.aborted || isAbortError(error)) send({ id, done: true, aborted: true });
    else send({ id, done: true, error: streamFailure(error, port) || errorText(error) });
  } finally {
    streams.delete(id);
  }
}

export const prefixes = ['chat'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('chat:list', () => {
    try {
      return { ok: true as const, ...listChats(storeOf(ctx)) };
    } catch (error) {
      return { ok: false as const, chats: [], unreadable: [], error: errorText(error) };
    }
  });

  ipc.handle('chat:read', (_event, id: unknown) => {
    try {
      const chat = openChat(storeOf(ctx), String(id ?? ''));
      if (!chat) return { ok: false as const, error: 'That chat is not on this PC.' };
      return { ok: true as const, chat };
    } catch (error) {
      return { ok: false as const, error: errorText(error) };
    }
  });

  ipc.handle('chat:write', (_event, chat: unknown) => {
    try {
      return { ok: true as const, chat: saveChat(storeOf(ctx), chat) };
    } catch (error) {
      return { ok: false as const, error: errorText(error) };
    }
  });

  ipc.handle('chat:rename', (_event, id: unknown, title: unknown) => {
    try {
      return { ok: true as const, chat: renameChat(storeOf(ctx), String(id ?? ''), String(title ?? '')) };
    } catch (error) {
      return { ok: false as const, error: errorText(error) };
    }
  });

  ipc.handle('chat:delete', (_event, id: unknown) => {
    try {
      const removed = deleteChat(storeOf(ctx), String(id ?? ''));
      if (!removed) return { ok: false as const, error: 'That chat is not on this PC.' };
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, error: errorText(error) };
    }
  });

  ipc.handle('chat:export', (_event, id: unknown) => {
    try {
      const chat = readChat(storeOf(ctx), String(id ?? ''));
      if (!chat) return { ok: false as const, error: 'That chat is not on this PC.' };
      return { ok: true as const, markdown: exportChatMarkdown(chat), fileName: exportFileName(chat.title) };
    } catch (error) {
      return { ok: false as const, error: errorText(error) };
    }
  });

  ipc.handle('chat:models', async () => {
    const port = portOf(ctx);
    if (port === null) return { ok: false, status: 0, source: null, body: '', error: 'The router port is not set.' };
    return fetchRouterModelList(port);
  });

  ipc.handle('chat:complete', (event, payload: unknown) => {
    const parsed = readRequest(payload);
    if (!parsed || !parsed.body) return { ok: false as const, error: 'That chat request was not valid.' };
    const port = portOf(ctx);
    if (port === null) return { ok: false as const, error: 'The router port is not set.' };
    if (streams.has(parsed.id)) return { ok: false as const, error: 'That reply is already running.' };
    const ctrl = new AbortController();
    streams.set(parsed.id, ctrl);
    void runStream(event.sender, parsed.id, port, parsed.body, ctrl);
    return { ok: true as const };
  });

  ipc.handle('chat:abort', (_event, id: unknown) => {
    const ctrl = streams.get(String(id ?? ''));
    if (!ctrl) return { ok: false as const };
    ctrl.abort();
    return { ok: true as const };
  });
}
