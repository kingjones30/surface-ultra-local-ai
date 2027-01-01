import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nodeChatFs, safeChatFile } from '../electron/features/chat/files';
import {
  createChat,
  deleteChat,
  exportChatMarkdown,
  exportFileName,
  listChats,
  openChat,
  readChat,
  renameChat,
  saveChat,
  summaryMatches,
  toSummary,
  writeChat,
  type ChatFs,
  type ChatMessage,
  type ChatRecord,
} from '../electron/features/chat/store';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ASSISTANT = '33333333-3333-4333-8333-333333333333';
const dirs: string[] = [];

function memoryFs(): ChatFs {
  const files = new Map<string, string>();
  return {
    list: () => [...files.keys()],
    read: (name) => (files.has(name) ? files.get(name)! : null),
    write: (name, text) => { files.set(name, text); },
    remove: (name) => { files.delete(name); },
  };
}

function message(partial: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage {
  return {
    content: '',
    reasoning: '',
    image: null,
    timings: null,
    finish: null,
    stopped: false,
    error: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

function sample(): ChatRecord {
  const chat = createChat({
    id: ID,
    modelId: 'muse-glimmer-30b-fast',
    title: 'New chat',
    now: '2026-01-01T00:00:00.000Z',
    settings: { systemPrompt: 'Be brief.', temperature: 1, maxTokens: null },
  });
  chat.messages = [
    message({
      id: USER,
      role: 'user',
      content: 'What is a tide?',
      image: { mediaType: 'image/png', dataUrl: 'data:image/png;base64,SECRETDATA' },
    }),
    message({
      id: ASSISTANT,
      role: 'assistant',
      content: 'A tide is the rise and fall of the sea.',
      reasoning: 'Recall the moon.',
      timings: {
        predictedPerSecond: 42.2,
        promptPerSecond: 100,
        predictedTokens: 9,
        promptTokens: 4,
        draftN: 3,
        draftAccepted: 2,
        cachedTokens: 120,
      },
    }),
  ];
  return chat;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('chat store', () => {
  it('saves, loads, renames, deletes, and exports without the image bytes', () => {
    const fsMem = memoryFs();
    const saved = writeChat(fsMem, sample());
    const loaded = readChat(fsMem, ID);
    expect(loaded).toEqual(saved);
    expect(loaded?.messages[0].image?.dataUrl).toContain('SECRETDATA');

    const renamed = renameChat(fsMem, ID, 'Tide notes', '2026-01-02T00:00:00.000Z');
    expect(renamed.title).toBe('Tide notes');
    expect(readChat(fsMem, ID)?.title).toBe('Tide notes');
    expect(listChats(fsMem).chats.map((chat) => chat.id)).toEqual([ID]);

    const markdown = exportChatMarkdown(renamed);
    expect(markdown).toContain('# Tide notes');
    expect(markdown).toContain('Model: muse-glimmer-30b-fast');
    expect(markdown).toContain('## System');
    expect(markdown).toContain('Be brief.');
    expect(markdown).toContain('Image attached.');
    expect(markdown).not.toContain('SECRETDATA');
    expect(markdown).toContain('### Thinking');
    expect(markdown).toContain('Recall the moon.');
    expect(markdown).toContain('42.2 tok/s generation');
    expect(markdown).toContain('2 accepted of 3 drafted');
    expect(exportFileName('Tide: notes')).toBe('Tide notes.md');

    const summary = toSummary(renamed);
    expect(summaryMatches(summary, 'moon')).toBe(true);
    expect(summaryMatches(summary, 'SECRETDATA')).toBe(false);

    expect(deleteChat(fsMem, ID)).toBe(true);
    expect(readChat(fsMem, ID)).toBeNull();
    expect(deleteChat(fsMem, ID)).toBe(false);
    expect(listChats(fsMem).chats).toEqual([]);
  });

  it('keeps what the native app wrote into a chat that is open here', () => {
    const fsMem = memoryFs();
    const count = () => listChats(fsMem).chats.length;
    const add = (chat: ChatRecord, id: string, content: string): ChatRecord => ({ ...chat, messages: [...chat.messages, message({ id, role: 'user', content })] });
    const copy = '44444444-4444-4444-8444-444444444444';
    saveChat(fsMem, sample());
    const open = openChat(fsMem, ID)!;
    const mine = add(open, '77777777-7777-4777-8777-777777777777', 'written here');
    saveChat(fsMem, mine);
    expect(count()).toBe(1);

    writeChat(fsMem, add(open, '88888888-8888-4888-8888-888888888888', 'written in the other app'));
    listChats(fsMem); // the list reads the file too, but the chat on the screen is still the old one
    const more = add(mine, '99999999-9999-4999-8999-999999999999', 'written here again');
    saveChat(fsMem, more, () => copy);
    expect(count()).toBe(2);
    expect(readChat(fsMem, ID)?.messages).toEqual(more.messages);
    expect(readChat(fsMem, copy)?.title).toBe('New chat (from the other app)');
    expect(readChat(fsMem, copy)?.messages.at(-1)?.content).toBe('written in the other app');

    saveChat(fsMem, open); // messages that were removed here do not come back as a chat
    expect(count()).toBe(2);
    writeChat(fsMem, add(open, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'new there'));
    saveChat(fsMem, add(openChat(fsMem, ID)!, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'goes on here'));
    expect(count()).toBe(2);
  });

  it('refuses a blank name and keeps an unreadable file out of the list', () => {
    const fsMem = memoryFs();
    writeChat(fsMem, sample());
    expect(() => renameChat(fsMem, ID, '   ')).toThrow(/Give the chat a name/);
    fsMem.write('44444444-4444-4444-8444-444444444444.json', '{');
    fsMem.write('notes.txt', 'skip me');
    const list = listChats(fsMem);
    expect(list.chats).toHaveLength(1);
    expect(list.unreadable).toEqual(['44444444-4444-4444-8444-444444444444']);
  });

  it('writes through the node folder and replaces the same file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-chat-'));
    dirs.push(dir);
    const store = nodeChatFs(dir);
    writeChat(store, sample());
    const loaded = readChat(store, ID);
    expect(loaded).not.toBeNull();
    writeChat(store, { ...loaded!, title: 'Second save' });
    expect(readChat(store, ID)?.title).toBe('Second save');
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(safeChatFile(dir, '../secret.json')).toBeNull();
    expect(safeChatFile(dir, `${ID}.json`)).toBe(path.join(path.resolve(dir), `${ID}.json`));
    deleteChat(store, ID);
    expect(fs.existsSync(path.join(dir, `${ID}.json`))).toBe(false);
  });
});
