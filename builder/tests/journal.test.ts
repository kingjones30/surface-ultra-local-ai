import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copilotAppControl, copilotAppOpenState } from '../src/tools/copilot-app.js';
import { appendEntry, journalHead, markResult, readJournal, rollback, rollbackFloor, setRollbackFloor, writeFileAtomic } from '../src/journal.js';
import { rollbackTool } from '../src/tools/rollback.js';
import { loadSettings } from '../src/settings.js';
import { makeTempRepo, pushEnv, removeTemp, worktreeRoot } from './helpers.js';

vi.mock('../src/tools/copilot-app.js', () => {
  const copilotAppOpenState = vi.fn((): boolean | 'unknown' => false);
  return {
    copilotAppOpenState,
    copilotAppControl: { openState: () => copilotAppOpenState(), close: vi.fn((): number | null => 1), reopen: vi.fn(() => true) },
  };
});

describe('journal', () => {
  let root = '';
  let outside = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-out-'));
    restore = pushEnv({ SURFACE_ULTRA_REPO: root });
    vi.mocked(copilotAppOpenState).mockReturnValue(false);
    vi.mocked(copilotAppControl.close).mockReset().mockReturnValue(1);
    vi.mocked(copilotAppControl.reopen).mockReset().mockReturnValue(true);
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

  it('writes state files over an existing file without leaving a partial copy', () => {
    const file = path.join(root, 'config', 'overrides.json');
    fs.writeFileSync(file, '{"old":true}\n', 'utf8');
    writeFileAtomic(file, '{"new":true}\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"new":true}\n');
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    writeFileAtomic(file, '{"newer":true}\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"newer":true}\n');
  });

  it('retries a rename another program briefly blocks, and never deletes the old file when it keeps failing', () => {
    // EPERM is what Windows answers while antivirus or a reader holds the destination open.
    const busy = () => { throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); };
    const file = path.join(root, 'config', 'journal-like.jsonl');
    fs.writeFileSync(file, 'old\n', 'utf8');
    const realRename = fs.renameSync;
    let blocked = 2;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (blocked-- > 0) busy();
      realRename(from, to);
    });
    try {
      writeFileAtomic(file, 'new\n');
      expect(spy).toHaveBeenCalledTimes(3);
      expect(fs.readFileSync(file, 'utf8')).toBe('new\n');

      spy.mockImplementation(busy);
      expect(() => writeFileAtomic(file, 'lost?\n')).toThrow(/EPERM/);
      expect(fs.readFileSync(file, 'utf8')).toBe('new\n');
      expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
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

    // Entry 2 was already restored by the first rollback: only entry 1 is reverted now.
    expect(rollback(0)).toBe(1);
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
    const home = path.join(outside, 'home');
    const spy = vi.spyOn(os, 'homedir').mockReturnValue(home);
    const db = path.join(home, '.copilot', 'data.db');
    const backup = path.join(home, '.copilot', 'data.db.backup-20261129-120000');
    fs.mkdirSync(path.dirname(db), { recursive: true });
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
    // The replaced database's WAL and shared-memory files must not survive: SQLite would replay them.
    fs.writeFileSync(`${db}-wal`, 'stale wal', 'utf8');
    fs.writeFileSync(`${db}-shm`, 'stale shm', 'utf8');
    expect(rollback(0)).toBe(1);
    expect(fs.readFileSync(db, 'utf8')).toBe('original');
    expect(fs.existsSync(backup)).toBe(true);
    expect(fs.existsSync(`${db}-wal`)).toBe(false);
    expect(fs.existsSync(`${db}-shm`)).toBe(false);
    spy.mockRestore();
  });

  it('closes a Copilot app left open in the tray, restores its database, and opens it again', () => {
    const home = path.join(outside, 'home');
    const spy = vi.spyOn(os, 'homedir').mockReturnValue(home);
    const db = path.join(home, '.copilot', 'data.db');
    const backup = path.join(home, '.copilot', 'data.db.backup-20261211-155906');
    fs.mkdirSync(path.dirname(db), { recursive: true });
    fs.writeFileSync(db, 'changed', 'utf8');
    fs.writeFileSync(backup, 'original', 'utf8');
    appendEntry('register_copilot', { recipe: 'minicpm-v-4.7-fast' }, [{ file: db, previous: backup }]);
    markResult(1, 'ok');

    vi.mocked(copilotAppOpenState).mockReturnValue(true);
    vi.mocked(copilotAppControl.close).mockImplementation(() => {
      vi.mocked(copilotAppOpenState).mockReturnValue(false);
      return 0;
    });
    expect(rollback(0)).toBe(1);
    expect(fs.readFileSync(db, 'utf8')).toBe('original');
    expect(copilotAppControl.close).toHaveBeenCalledTimes(1);
    expect(copilotAppControl.reopen).toHaveBeenCalledTimes(1);
    const done = readJournal().at(-1);
    expect(done?.args.ok).toBe(true);
    expect(done?.args.couldNotRestoreCopilot).toBe(false);
    spy.mockRestore();
  });

  it('does not close Copilot for a rollback that does not touch its database', () => {
    const file = path.join(root, 'config', 'note.txt');
    fs.writeFileSync(file, 'after\n', 'utf8');
    appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast' }, [{ file, previous: 'before\n' }]);
    vi.mocked(copilotAppOpenState).mockReturnValue(true);
    expect(rollback(0)).toBe(1);
    expect(copilotAppControl.close).not.toHaveBeenCalled();
    expect(copilotAppControl.reopen).not.toHaveBeenCalled();
  });

  it('does not restore a data.db that is not the Copilot database', () => {
    const db = path.join(outside, 'data.db');
    const backup = path.join(outside, 'data.db.backup-20261129-120000');
    fs.writeFileSync(db, 'changed', 'utf8');
    fs.writeFileSync(backup, 'original', 'utf8');
    appendEntry('register_copilot', { recipe: 'qwen3.8-27b-fast' }, [{ file: db, previous: backup }]);
    markResult(1, 'ok');
    expect(rollback(0)).toBe(0);
    expect(fs.readFileSync(db, 'utf8')).toBe('changed');
    expect(fs.readFileSync(backup, 'utf8')).toBe('original');
  });

  it('refuses rollback paths that leave the repo', () => {
    const escaped = path.join(outside, 'escaped.txt');
    fs.writeFileSync(escaped, 'keep', 'utf8');
    const note = path.join(root, 'config', 'note.txt');
    fs.writeFileSync(note, 'safe', 'utf8');
    const journal = path.join(loadSettings().stateDir, 'journal.jsonl');
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    const crafted = [
      { file: `${root}\\config\\..\\..\\${path.basename(outside)}\\escaped.txt`, previous: 'pwned' },
      { file: `${note}:secret`, previous: 'pwned' },
      { file: path.join(root, 'config', 'CON'), previous: 'pwned' },
      { file: path.join(root, 'config', 'NUL'), previous: 'pwned' },
      { file: '\\\\.\\NUL', previous: 'pwned' },
    ];
    const entry = {
      n: 1,
      at: '2026-11-29T00:00:00.000Z',
      tool: 'set_preset_value',
      args: {},
      undo: crafted,
      result: 'ok',
    };
    fs.writeFileSync(journal, `${JSON.stringify(entry)}\n`, 'utf8');
    expect(rollback(0)).toBe(0);
    expect(fs.readFileSync(escaped, 'utf8')).toBe('keep');
    expect(fs.readFileSync(note, 'utf8')).toBe('safe');
    expect(() => fs.readFileSync(`${note}:secret`)).toThrow();
    const link = path.join(root, 'config', 'alias');
    fs.symlinkSync(outside, link, 'junction');
    const linked = path.join(outside, 'notes.txt');
    fs.writeFileSync(linked, 'keep', 'utf8');
    const junctionEntry = {
      ...entry,
      undo: [{ file: path.join(link, 'notes.txt'), previous: 'pwned' }],
    };
    fs.writeFileSync(journal, `${JSON.stringify(junctionEntry)}\n`, 'utf8');
    expect(rollback(0)).toBe(0);
    expect(fs.readFileSync(linked, 'utf8')).toBe('keep');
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

  it('stops a router this build started before restoring files, and leaves any other running PID', () => {
    const scripts = path.join(root, 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    const realScripts = path.join(worktreeRoot(), 'scripts');
    fs.copyFileSync(path.join(realScripts, 'Stop-Local-Models.ps1'), path.join(scripts, 'Stop-Local-Models.ps1'));
    fs.copyFileSync(path.join(realScripts, 'common.ps1'), path.join(scripts, 'common.ps1'));
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-router-'));
    const exe = path.join(bin, 'llama-server.exe');
    try {
      fs.linkSync(process.execPath, exe);
    } catch {
      fs.copyFileSync(process.execPath, exe);
    }
    const preset = path.join(root, 'config', 'local-models.ini');
    fs.writeFileSync(preset, '; pid check\n', 'utf8');
    const started = spawn(exe, ['-e', 'setInterval(() => {}, 1000)', '--', '--models-preset', preset], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const other = spawn(exe, ['-e', 'setInterval(() => {}, 1000)', '--', '--models-preset', preset], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const startedPid = started.pid;
    const otherPid = other.pid;
    expect(startedPid).toBeTruthy();
    expect(otherPid).toBeTruthy();
    const stop = (pid: number | undefined) => {
      if (!pid) return;
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    };
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
      const pidFile = path.join(root, 'config', 'router.pid');
      const note = path.join(root, 'config', 'note.txt');
      fs.writeFileSync(pidFile, `${startedPid}\n`, 'utf8');
      fs.writeFileSync(note, 'changed', 'utf8');
      appendEntry('start_router', {}, [
        { file: pidFile, previous: null },
        { file: note, previous: 'before' },
      ]);
      expect(rollback(0)).toBe(1);
      expect(processAlive(startedPid!)).toBe(false);
      expect(fs.existsSync(pidFile)).toBe(false);
      expect(fs.readFileSync(note, 'utf8')).toBe('before');
      expect(String(readJournal().at(-1)?.args.note)).toMatch(/Stopped the router this build started/);

      fs.writeFileSync(pidFile, `${otherPid}\n`, 'utf8');
      fs.writeFileSync(note, 'changed-again', 'utf8');
      appendEntry('set_preset_value', { recipe: 'qwen3.8-27b-fast' }, [
        { file: pidFile, previous: null },
        { file: note, previous: 'kept' },
      ]);
      // Keep the earlier start_router entry. This rollback is not undoing that start.
      expect(rollback(2)).toBe(1);
      expect(processAlive(otherPid!)).toBe(true);
      expect(fs.readFileSync(pidFile, 'utf8').trim()).toBe(String(otherPid));
      expect(fs.readFileSync(note, 'utf8')).toBe('kept');
      expect(String(readJournal().at(-1)?.args.note)).toMatch(/did not start the running router/);
    } finally {
      stop(startedPid);
      stop(otherPid);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && ((startedPid && processAlive(startedPid)) || (otherPid && processAlive(otherPid)))) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          fs.rmSync(bin, { recursive: true, force: true });
          break;
        } catch {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        }
      }
    }
  }, 60_000);

  describe('rollback scope', () => {
    afterEach(() => setRollbackFloor(0));

    it("a failed build undoes only its own entries, never an earlier build's", () => {
      const preset = path.join(root, 'config', 'preset.txt');
      fs.writeFileSync(preset, 'P0', 'utf8');
      // An earlier, successful build.
      appendEntry('set_preset_value', { recipe: 'a' }, [{ file: preset, previous: 'P0' }]);
      fs.writeFileSync(preset, 'P1', 'utf8');
      markResult(1, 'ok');
      // This build starts: the floor is the journal head.
      setRollbackFloor(journalHead());
      expect(rollbackFloor()).toBe(1);
      appendEntry('set_preset_value', { recipe: 'a' }, [{ file: preset, previous: 'P1' }]);
      fs.writeFileSync(preset, 'P2', 'utf8');
      markResult(2, 'ok');

      expect(rollback()).toBe(1);
      expect(fs.readFileSync(preset, 'utf8')).toBe('P1');
      const note = readJournal().at(-1)?.args;
      expect(note?.toEntry).toBe(1);
      expect(note?.requested).toBe(0);
      expect(note?.revertedEntries).toEqual([2]);
      expect(String(note?.note)).toMatch(/Earlier builds' changes \(entries 1 to 1\) were kept/);
    });

    it("clamps the agent's rollback tool to the build's floor", () => {
      const preset = path.join(root, 'config', 'preset.txt');
      fs.writeFileSync(preset, 'P0', 'utf8');
      appendEntry('set_preset_value', { recipe: 'a' }, [{ file: preset, previous: 'P0' }]);
      fs.writeFileSync(preset, 'P1', 'utf8');
      markResult(1, 'ok');
      setRollbackFloor(journalHead());

      const result = rollbackTool(0);
      expect(result.reverted).toBe(0);
      expect(fs.readFileSync(preset, 'utf8')).toBe('P1');
    });

    it('never restores the same entry twice', () => {
      const preset = path.join(root, 'config', 'preset.txt');
      fs.writeFileSync(preset, 'P0', 'utf8');
      appendEntry('set_preset_value', { recipe: 'a' }, [{ file: preset, previous: 'P0' }]);
      fs.writeFileSync(preset, 'P1', 'utf8');
      markResult(1, 'ok');
      expect(rollback()).toBe(1);
      expect(fs.readFileSync(preset, 'utf8')).toBe('P0');
      // A later change, then another full rollback: entry 1 must not replay "P0" over newer work it never saw.
      appendEntry('set_preset_value', { recipe: 'a' }, [{ file: preset, previous: 'P0' }]);
      fs.writeFileSync(preset, 'P3', 'utf8');
      markResult(3, 'ok');
      expect(rollback()).toBe(1);
      expect(fs.readFileSync(preset, 'utf8')).toBe('P0');
      expect(readJournal().at(-1)?.args.revertedEntries).toEqual([3]);
    });

    it('the build loop sets the floor before it starts', () => {
      const deps = fs.readFileSync(path.join(worktreeRoot(), 'builder', 'src', 'loop', 'deps.ts'), 'utf8');
      const run = fs.readFileSync(path.join(worktreeRoot(), 'builder', 'src', 'loop', 'run.ts'), 'utf8');
      expect(deps).toContain('beginRun: () => setRollbackFloor(journalHead())');
      expect(run).toMatch(/const resolved = deps \?\? await createLoopDeps\(\);\s*resolved\.beginRun\?\.\(\);/);
    });
  });
});

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
