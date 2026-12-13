import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { COPILOT_CLOSE_SCRIPT, copilotLeft } from '../electron/copilotApp';
import { busyLabel } from '../src/copy/shell';
import { engineProgressText, engineUpdateWords } from '../src/features/engine/useEngine';

const src = (rel: string) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');

describe('setup shows what is happening', () => {
  it('names the running action in plain words in the title bar', () => {
    expect(busyLabel('copilot')).toBe('Connecting your models to Copilot…');
    expect(busyLabel('engine')).toBe('Installing the AI engine…');
    expect(busyLabel('GitHub.CopilotApp')).toBe('Installing…');
    expect(busyLabel('something-new')).toBe('Working…');
  });

  it('turns engine progress into words and a bar value', () => {
    expect(engineProgressText({ phase: 'download', percent: 42, totalMB: 310 })).toEqual({ text: 'Downloading the AI engine: 42% of 310 MB', value: 42 });
    expect(engineProgressText({ phase: 'download', percent: null, totalMB: null })?.text).toBe('Downloading the AI engine…');
    expect(engineProgressText({ phase: 'check', percent: 100, totalMB: null })?.text).toMatch(/SHA-256/);
    expect(engineProgressText({ phase: 'unpack', percent: 100, totalMB: null })?.text).toMatch(/Unpacking/);
    expect(engineProgressText({ phase: 'switch', percent: 100, totalMB: null })?.text).toMatch(/swapping in the new one/);
    expect(engineProgressText(null)).toBeNull();
  });

  it('says what an engine update did, including when the engine did not start again', () => {
    expect(engineUpdateWords({ ok: true, tag: 'engine-12974-4', routerRestarted: true })).toBe('Engine updated to engine-12974-4 and started again.');
    expect(engineUpdateWords({ ok: true, tag: 'engine-12974-4', routerRestarted: false })).toBe('Engine updated to engine-12974-4.');
    expect(engineUpdateWords({ ok: true, tag: null, routerRestarted: false, restartFailed: true })).toMatch(/did not start again/);
    expect(engineUpdateWords({ ok: true, current: true })).toMatch(/already the newest/);
    expect(engineUpdateWords({ ok: false, error: 'A build is running and uses the engine.' })).toBe('The engine update did not finish: A build is running and uses the engine.');
    expect(engineUpdateWords({ ok: false, error: 'not-published' })).toMatch(/not published yet/);
    expect(engineUpdateWords(null)).toMatch(/current engine was kept/);
  });

  it('opens Logs only for scripts whose log is their only progress', () => {
    const app = src('App.tsx');
    expect(app).toContain('if (options?.log) setLogOpen(true);');
    expect(app).not.toMatch(/setBusy\(label\);\s*setLogOpen\(true\);/);
    // Connect to Copilot and the engine download show progress on their own page.
    expect(src('features/copilot/Copilot.tsx')).not.toContain('{ log: true }');
    expect(src('features/engine/Engine.tsx')).toContain("run('build', () => invoke('script:run', 'Build-LlamaCpp.ps1', []), { log: true })");
  });

  it('closes a GitHub Copilot that runs in the background with no window', () => {
    // Asks the window first, then ends what is left with its helper processes, and reports the count.
    expect(COPILOT_CLOSE_SCRIPT).toContain('CloseMainWindow()');
    expect(COPILOT_CLOSE_SCRIPT).toContain("'taskkill.exe') /PID $_.Id /T /F");
    expect(COPILOT_CLOSE_SCRIPT).toContain("$_.Path -like '*\\GitHub Copilot\\*'");
    expect(COPILOT_CLOSE_SCRIPT.indexOf('CloseMainWindow')).toBeLessThan(COPILOT_CLOSE_SCRIPT.indexOf('taskkill'));
    expect(copilotLeft('left=0')).toBe(0);
    expect(copilotLeft('left=2\r\nsome warning on stderr')).toBe(2);
    expect(copilotLeft('')).toBeNull();
  });

  it('connects in one click when Copilot is running, without passing the click event as "close first"', () => {
    const page = src('features/copilot/Copilot.tsx');
    expect(page).toContain('onClick={() => void connect(true)}>{copilotCopy.closeAndConnect}');
    expect(page).not.toMatch(/onClick=\{connect\}/);
    expect(page).toContain("if (closeFirst) await invoke<{ ok: boolean }>('copilot:close')");
  });

  it('offers the engine with the essentials, so setup never asks for llama-server.exe first', () => {
    const essentials = src('features/essentials/Essentials.tsx');
    expect(essentials).toContain('useEngine()');
    expect(essentials).toContain('engine.download()');
    // The folder of an engine the user already has is an advanced choice, behind "Other ways".
    const engine = src('features/engine/Engine.tsx');
    expect(engine.indexOf('engineCopy.otherWays')).toBeLessThan(engine.indexOf('engineCopy.haveTitle'));
  });
});
