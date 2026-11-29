import * as fs from 'fs';
import * as path from 'path';
import type { ChatFs } from './store';

/** Only an id we minted, plus `.json`, can be read or written in the chats folder. */
export function safeChatFile(dir: string, name: string): string | null {
  if (!/^[A-Za-z0-9-]{1,80}\.json$/.test(name)) return null;
  const root = path.resolve(dir);
  const full = path.resolve(root, name);
  if (full !== path.join(root, name)) return null;
  return full;
}

export function nodeChatFs(dir: string): ChatFs {
  fs.mkdirSync(dir, { recursive: true });
  return {
    list() {
      return fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
    },
    read(name) {
      const full = safeChatFile(dir, name);
      if (!full || !fs.existsSync(full)) return null;
      return fs.readFileSync(full, 'utf8');
    },
    write(name, text) {
      const full = safeChatFile(dir, name);
      if (!full) throw new Error('That chat name is not safe to save.');
      const tmp = `${full}.tmp`;
      fs.writeFileSync(tmp, text, 'utf8');
      try {
        fs.renameSync(tmp, full);
      } catch (error) {
        try { fs.unlinkSync(tmp); } catch { /* the original file is untouched */ }
        throw error;
      }
    },
    remove(name) {
      const full = safeChatFile(dir, name);
      if (!full) throw new Error('That chat name is not safe to delete.');
      if (fs.existsSync(full)) fs.unlinkSync(full);
    },
  };
}
