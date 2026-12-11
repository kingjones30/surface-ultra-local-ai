import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { busyLabel } from '../src/copy/shell';
import { engineProgressText } from '../src/features/engine/useEngine';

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
    expect(engineProgressText(null)).toBeNull();
  });

  it('opens Logs only for scripts whose log is their only progress', () => {
    const app = src('App.tsx');
    expect(app).toContain('if (options?.log) setLogOpen(true);');
    expect(app).not.toMatch(/setBusy\(label\);\s*setLogOpen\(true\);/);
    // Connect to Copilot and the engine download show progress on their own page.
    expect(src('features/copilot/Copilot.tsx')).not.toContain('{ log: true }');
    expect(src('features/engine/Engine.tsx')).toContain("run('build', () => invoke('script:run', 'Build-LlamaCpp.ps1', []), { log: true })");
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
