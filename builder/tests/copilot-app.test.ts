import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPILOT_CLOSE_SCRIPT, copilotAppExe, copilotLeft, withCopilotAppClosed, withCopilotAppClosedAsync, type CopilotAppControl, type CopilotOpenState } from '../src/tools/copilot-app.js';
import { readJournal } from '../src/journal.js';
import { registerCopilot } from '../src/tools/register-copilot.js';
import { makeTempRepo, pushEnv, removeTemp, worktreeRoot } from './helpers.js';

vi.mock('../src/tools/run-script.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/tools/run-script.js')>()),
  runRepoScript: vi.fn(async () => ({ code: 0, timedOut: false, stdout: 'Added minicpm-v-4.7-fast. backup data.db.backup-20261212-030000\n', stderr: '' })),
}));

/** A Copilot app that is open in the tray (2026-12-11 on the Surface) and closes when asked, unless told not to. */
function fakeApp(start: CopilotOpenState, closes = true) {
  let state: CopilotOpenState = start;
  const calls: string[] = [];
  const control: CopilotAppControl = {
    openState: () => state,
    close: () => { calls.push('close'); if (closes) { state = false; return 0; } return 1; },
    reopen: () => { calls.push('reopen'); state = true; return true; },
  };
  return { control, calls, state: () => state };
}

describe('withCopilotAppClosed', () => {
  it('closes an open app, makes the change, and opens it again', () => {
    const app = fakeApp(true);
    const seen: CopilotOpenState[] = [];
    const done = withCopilotAppClosed(() => { seen.push(app.state()); return 'changed'; }, app.control);
    expect(done).toEqual({ ok: true, value: 'changed', closed: true, reopened: true });
    expect(seen).toEqual([false]);
    expect(app.calls).toEqual(['close', 'reopen']);
  });

  it('never makes the change while the app is still open or its state is unknown', async () => {
    let ran = 0;
    const stuck = fakeApp(true, false);
    expect(withCopilotAppClosed(() => ++ran, stuck.control)).toMatchObject({ ok: false, problem: expect.stringMatching(/did not close/) });
    expect(stuck.calls).toEqual(['close']);
    expect(await withCopilotAppClosedAsync(async () => ++ran, fakeApp('unknown').control)).toMatchObject({ ok: false });
    expect(ran).toBe(0);
  });

  it('leaves a closed app closed, and reopens after a change that throws', async () => {
    const closed = fakeApp(false);
    expect(withCopilotAppClosed(() => 1, closed.control)).toEqual({ ok: true, value: 1, closed: false, reopened: false });
    expect(closed.calls).toEqual([]);
    const open = fakeApp(true);
    await expect(withCopilotAppClosedAsync(async () => { throw new Error('script failed'); }, open.control)).rejects.toThrow('script failed');
    expect(open.calls).toEqual(['close', 'reopen']);
  });
});

describe('the close script', () => {
  it('is the same script as the app\'s "Close Copilot for me"', () => {
    const text = fs.readFileSync(path.join(worktreeRoot(), 'app', 'electron', 'copilotApp.ts'), 'utf8');
    const literal = /COPILOT_CLOSE_SCRIPT = (\[[\s\S]*?\])\.join\('; '\)/.exec(text)?.[1];
    expect(literal).toBeTruthy();
    const appLines = new Function(`return ${literal};`)() as string[];
    expect(appLines.join('; ')).toBe(COPILOT_CLOSE_SCRIPT);
    expect(copilotLeft('left=0')).toBe(0);
    expect(copilotLeft('nothing')).toBeNull();
  });

  it('reopens only a real program file in the Copilot install folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-gh-'));
    expect(copilotAppExe(dir)).toBeNull();
    fs.mkdirSync(path.join(dir, 'github.exe'));
    expect(copilotAppExe(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, 'GitHub Copilot.exe'), '');
    expect(copilotAppExe(dir)).toBe(path.join(dir, 'GitHub Copilot.exe'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('register_copilot with the Copilot app open in the tray', () => {
  let root = '';
  let home = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'su-builder-home-'));
    fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
    fs.writeFileSync(path.join(home, '.copilot', 'data.db'), 'db', 'utf8');
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    restore = pushEnv({ SURFACE_ULTRA_REPO: root });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restore();
    removeTemp(root);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('closes Copilot, registers, journals it, and opens Copilot again (every build failed here on 2026-12-11)', async () => {
    const app = fakeApp(true);
    const result = await registerCopilot('qwen3.8-27b-fast', app.control);
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/closed for this and has been opened again/);
    expect(app.calls).toEqual(['close', 'reopen']);
    expect(readJournal().find((e) => e.tool === 'register_copilot')).toMatchObject({ result: 'ok' });
  });

  it('changes nothing and says what to do when Copilot will not close', async () => {
    const app = fakeApp(true, false);
    const result = await registerCopilot('qwen3.8-27b-fast', app.control);
    expect(result).toMatchObject({ ok: false, detail: expect.stringMatching(/did not close\. Quit it fully/) });
    expect(readJournal().some((e) => e.tool === 'register_copilot')).toBe(false);
  });
});
