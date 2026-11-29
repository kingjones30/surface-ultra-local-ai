import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copilotAppOpenState } from '../src/tools/copilot-app.js';
import { appendEntry, markResult, readJournal, rollback } from '../src/journal.js';
import { makeTempRepo, pushEnv, removeTemp } from './helpers.js';

vi.mock('../src/tools/copilot-app.js', () => ({
  copilotAppOpenState: vi.fn(() => false),
}));

describe('journal', () => {
  let root = '';
  let outside = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-out-'));
    restore = pushEnv({ SURFACE_ULTRA_REPO: root });
    vi.mocked(copilotAppOpenState).mockReturnValue(false);
  });

  afterEach(() => {
    restore();
    removeTemp(root);
    removeTemp(outside);
  });

  it('appends an entry and markResult updates it in place', () => {
    const file = path.join(root, 'config', 'note.txt');
    fs.writeFileSync(file, 'before\n', 'utf8');
    const entry = appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast', key: 'fit', value: 'off' }, [
      { file, previous: 'before\n' },
    ]);
    expect(entry.n).toBe(1);
    expect(entry.result).toBe('error');
    expect(readJournal()).toHaveLength(1);
    markResult(1, 'ok');
    const stored = readJournal();
    expect(stored).toHaveLength(1);
    expect(stored[0].result).toBe('ok');
    expect(stored[0].tool).toBe('set_preset_value');
    expect(stored[0].undo[0].previous).toBe('before\n');
  });

  it('restores files newest first and appends a note', () => {
    const first = path.join(root, 'config', 'first.txt');
    const second = path.join(root, 'config', 'second.txt');
    fs.writeFileSync(first, 'A0', 'utf8');
    fs.writeFileSync(second, 'B0', 'utf8');
    appendEntry('set_preset_value', { recipe: 'a' }, [{ file: first, previous: 'A0' }]);
    fs.writeFileSync(first, 'A1', 'utf8');
    markResult(1, 'ok');
    appendEntry('set_preset_value', { recipe: 'b' }, [{ file: second, previous: 'B0' }]);
    fs.writeFileSync(second, 'B1', 'utf8');
    markResult(2, 'ok');

    expect(rollback(1)).toBe(1);
    expect(fs.readFileSync(first, 'utf8')).toBe('A1');
    expect(fs.readFileSync(second, 'utf8')).toBe('B0');
    const midway = readJournal();
    expect(midway.at(-1)?.tool).toBe('rollback');
    expect(midway.at(-1)?.args.note).toMatch(/Restored 1 journal entry/);

    expect(rollback(0)).toBe(2);
    expect(fs.readFileSync(first, 'utf8')).toBe('A0');
    expect(fs.readFileSync(second, 'utf8')).toBe('B0');
  });

  it('deletes a file that the entry created and does not delete a model file', () => {
    const created = path.join(root, 'config', 'overrides.json');
    const model = path.join(root, 'config', 'weights.gguf.txt');
    appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast' }, [{ file: created, previous: null }]);
    fs.writeFileSync(created, '{}\n', 'utf8');
    appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast' }, [{ file: model, previous: null }]);
    fs.writeFileSync(model, 'weights', 'utf8');

    const reverted = rollback(1);
    expect(reverted).toBe(0);
    expect(fs.existsSync(model)).toBe(true);
    expect(fs.readFileSync(model, 'utf8')).toBe('weights');
    expect(fs.existsSync(created)).toBe(true);

    expect(rollback(0)).toBe(1);
    expect(fs.existsSync(created)).toBe(false);
    expect(fs.existsSync(model)).toBe(true);
    expect(String(readJournal().at(-1)?.args.note)).toMatch(/Skipped a model file/);
  });

  it('does not write a file outside the repo', () => {
    const file = path.join(outside, 'notes.txt');
    fs.writeFileSync(file, 'keep', 'utf8');
    appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast' }, [{ file, previous: 'old' }]);
    expect(rollback(0)).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe('keep');
    expect(String(readJournal().at(-1)?.args.note)).toMatch(/outside the repo/);
  });

  it('restores a Copilot database from its backup only when the app is closed', () => {
    const db = path.join(outside, 'data.db');
    const backup = path.join(outside, 'data.db.backup-20261129-120000');
    fs.writeFileSync(db, 'changed', 'utf8');
    fs.writeFileSync(backup, 'original', 'utf8');
    appendEntry('register_copilot', { recipe: 'qwen3.8-27b-fast' }, [{ file: db, previous: backup }]);
    markResult(1, 'ok');

    vi.mocked(copilotAppOpenState).mockReturnValue(true);
    expect(rollback(0)).toBe(0);
    expect(fs.readFileSync(db, 'utf8')).toBe('changed');
    expect(fs.readFileSync(backup, 'utf8')).toBe('original');
    const blocked = readJournal().at(-1);
    expect(blocked?.args.couldNotRestoreCopilot).toBe(true);
    expect(blocked?.args.ok).toBe(false);
    expect(String(blocked?.args.note)).toMatch(/Could not restore the Copilot database because the GitHub Copilot app is open/);

    vi.mocked(copilotAppOpenState).mockReturnValue(false);
    expect(rollback(0)).toBe(1);
    expect(fs.readFileSync(db, 'utf8')).toBe('original');
    expect(fs.existsSync(backup)).toBe(true);
  });

  it('continues rollback when one file in an entry cannot be restored', () => {
    const kept = path.join(root, 'config', 'kept.txt');
    const first = path.join(root, 'config', 'first.txt');
    const blocker = path.join(root, 'config', 'blocker');
    const second = path.join(blocker, 'child.txt');
    fs.writeFileSync(kept, 'K1', 'utf8');
    fs.writeFileSync(first, 'A1', 'utf8');
    fs.writeFileSync(blocker, 'not-a-directory', 'utf8');
    appendEntry('set_preset_value', { recipe: 'a' }, [{ file: kept, previous: 'K0' }]);
    markResult(1, 'ok');
    appendEntry('set_preset_value', { recipe: 'b' }, [
      { file: first, previous: 'A0' },
      { file: second, previous: 'B0' },
    ]);
    expect(rollback(0)).toBe(1);
    expect(fs.readFileSync(kept, 'utf8')).toBe('K0');
    expect(fs.readFileSync(first, 'utf8')).toBe('A0');
    const note = String(readJournal().at(-1)?.args.note);
    expect(readJournal().at(-1)?.tool).toBe('rollback');
    expect(note).toMatch(/Restored 1 journal entry/);
    expect(note).toMatch(/Could not restore child\.txt/);
  });

  it('restores a file whose path is longer than MAX_PATH', () => {
    let dir = path.join(root, 'config', 'deep');
    const segment = 'segment-name-'.repeat(8);
    while (path.join(dir, 'note.txt').length < 280) dir = path.join(dir, segment);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'note.txt');
    expect(file.length).toBeGreaterThan(260);
    fs.writeFileSync(file, 'before', 'utf8');
    appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast' }, [{ file, previous: 'before' }]);
    fs.writeFileSync(file, 'after', 'utf8');
    expect(rollback(0)).toBe(1);
    expect(fs.readFileSync(file, 'utf8')).toBe('before');
  });
});
