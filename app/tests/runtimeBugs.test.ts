import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { builderChildEnv, scriptChildEnv } from '../electron/buildLaunch';
import { APP_CSP, cspBlocksLoopback, cspFor, devCsp } from '../electron/csp';
import { guardedResult } from '../electron/ipcGuard';
import { scriptInvocation } from '../electron/scriptArgs';
import { sanitizeSettings } from '../electron/settingsSanitize';
import { forgetPid, rememberPid, trackedPid } from '../electron/tracked';
import { wingetIdAllowed } from '../electron/wingetIds';
import { shortcutBlockedTarget } from '../src/lib/shortcut';
import { createTicker } from '../src/lib/ticker';
import { contrastRatio, paintForTheme } from '../src/theme/contrast';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function read(rel: string): string {
  return fs.readFileSync(path.join(appRoot, rel), 'utf8');
}
function walk(dir: string, out: string[]) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
}

describe('renderer does not call loopback itself', () => {
  it('has no fetch, XHR, or EventSource to 127.0.0.1 under src', () => {
    const files: string[] = [];
    walk(path.join(appRoot, 'src'), files);
    const bad = /fetch\s*\(\s*[`'"]http:\/\/127\.0\.0\.1|new\s+XMLHttpRequest|new\s+EventSource\s*\(/;
    const hits = files.filter((file) => bad.test(fs.readFileSync(file, 'utf8')));
    expect(hits).toEqual([]);
  });
});

describe('sidebar stays above the drawer shade', () => {
  it('gives the sidebar a higher z-index than the backdrop and keeps the footer in view', () => {
    const css = read('src/styles.css');
    const side = css.slice(css.indexOf('.side{'), css.indexOf('}', css.indexOf('.side{')));
    const backdrop = css.slice(css.indexOf('.backdrop{'), css.indexOf('}', css.indexOf('.backdrop{')));
    const sideZ = Number(side.match(/z-index:(\d+)/)?.[1]);
    const backdropZ = Number(backdrop.match(/z-index:(\d+)/)?.[1]);
    expect(sideZ).toBeGreaterThan(backdropZ);
    expect(side).toContain('overflow:hidden');
    expect(side).toContain('min-height:0');
    expect(css).toContain('.main{flex:1;min-width:0;');
  });
});

describe('nothing animates while the app rests', () => {
  it('lets the router light breathe a few times, never endlessly', () => {
    const css = read('src/styles.css');
    const uses = css.match(/animation:breathe[^;}]*/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).not.toContain('infinite');
  });
});

describe('script environment and arguments', () => {
  it('passes services settings and keeps spaces in paths', () => {
    const env = scriptChildEnv({}, {
      modelsDir: 'C:\\Program Files\\models',
      llamaServer: 'C:\\Program Files\\llama-server.exe',
      routerPort: 9930,
      servicesDir: 'C:\\Program Files\\services',
      servicesPort: 9940,
    });
    expect(env.SURFACE_ULTRA_MODELSDIR).toBe('C:\\Program Files\\models');
    expect(env.SURFACE_ULTRA_LLAMASERVER).toBe('C:\\Program Files\\llama-server.exe');
    expect(env.SURFACE_ULTRA_ROUTERPORT).toBe('9930');
    expect(env.SURFACE_ULTRA_SERVICESDIR).toBe('C:\\Program Files\\services');
    expect(env.SURFACE_ULTRA_SERVICESPORT).toBe('9940');
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(read('electron/host.ts')).toContain('scriptChildEnv(');
  });

  it('adds services settings to a build only when the caller has them', () => {
    const kept = builderChildEnv({ SURFACE_ULTRA_SERVICESDIR: 'D:\\keep services' }, {
      repoRoot: 'D:\\repo', modelsDir: 'D:\\models', llamaServer: 'D:\\llama-server.exe', routerPort: 9930,
    });
    expect(kept.SURFACE_ULTRA_SERVICESDIR).toBe('D:\\keep services');
    expect(kept.SURFACE_ULTRA_SERVICESPORT).toBeUndefined();
    const set = builderChildEnv({}, {
      repoRoot: 'D:\\repo', modelsDir: 'D:\\models', llamaServer: 'D:\\llama-server.exe', routerPort: 9930,
      servicesDir: 'D:\\Program Files\\services', servicesPort: 9940,
    });
    expect(set.SURFACE_ULTRA_SERVICESDIR).toBe('D:\\Program Files\\services');
    expect(set.SURFACE_ULTRA_SERVICESPORT).toBe('9940');
  });

  it('allows documented script flags and rejects the rest', () => {
    expect(scriptInvocation('Install-Startup.ps1', null)).toEqual({ name: 'Install-Startup.ps1', args: [] });
    expect(scriptInvocation('Install-Startup.ps1', ['-Remove'])).toEqual({ name: 'Install-Startup.ps1', args: ['-Remove'] });
    expect(scriptInvocation('Add-Copilot-Provider.ps1', ['-Recipe', 'gemma-4'])).toEqual({ name: 'Add-Copilot-Provider.ps1', args: ['-Recipe', 'gemma-4'] });
    const zip = scriptInvocation('Setup-NPU.ps1', ['-TensorRtZip', 'C:\\Program Files\\trt.zip']);
    expect(zip).toEqual({ name: 'Setup-NPU.ps1', args: ['-TensorRtZip', 'C:\\Program Files\\trt.zip'] });
    expect('error' in scriptInvocation('Format-Disk.ps1', [])).toBe(true);
    expect('error' in scriptInvocation('Start-Local-Models.ps1', ['-Force'])).toBe(true);
    expect('error' in scriptInvocation('Add-Copilot-Provider.ps1', ['-Recipe', '../x'])).toBe(true);
    expect('error' in scriptInvocation('Setup-NPU.ps1', ['-TensorRtZip', '-help'])).toBe(true);
  });
});

describe('validated IPC payloads', () => {
  const saved = {
    modelsDir: 'C:\\Program Files\\models',
    engineDir: 'C:\\Program Files\\engine',
    routerPort: 9930,
    theme: 'light' as const,
    updateChannel: 'stable' as const,
    lastUpdateCheckAt: null,
    copilotConnected: false,
    modelModes: {},
    keepInTray: true,
  };

  it('keeps a settings path that contains spaces and rejects a broken port', () => {
    expect(sanitizeSettings(saved)).toEqual({ ok: true, settings: saved });
    expect(sanitizeSettings({ ...saved, routerPort: 0 }).ok).toBe(false);
    expect(sanitizeSettings({ ...saved, modelsDir: 'C:\\bad\npath' }).ok).toBe(false);
    expect(sanitizeSettings(null).ok).toBe(false);
  });

  it('installs only the known winget ids', () => {
    expect(wingetIdAllowed('Git.Git')).toBe(true);
    expect(wingetIdAllowed('GitHub.CopilotApp')).toBe(true);
    expect(wingetIdAllowed('Evil.Package')).toBe(false);
    expect(wingetIdAllowed(1)).toBe(false);
  });

  it('turns a thrown handler into a clean result', async () => {
    await expect(guardedResult(() => { throw new Error('Engine SHA-256 mismatch.'); })).resolves.toEqual({ ok: false, error: 'Engine SHA-256 mismatch.' });
    await expect(guardedResult(() => ({ ok: true }))).resolves.toEqual({ ok: true });
  });
});

describe('process trees are stopped by pid', () => {
  it('does not kill a library repair or a copilot install by image name', () => {
    for (const rel of ['electron/features/library/index.ts', 'electron/features/copilot-center/index.ts']) {
      const source = read(rel);
      expect(source).not.toMatch(/process\.kill/);
      expect(source).toContain('stopPid(');
    }
  });

  it('remembers a pid and forgets that same pid', () => {
    rememberPid('script:test', 4242);
    expect(trackedPid('script:test')).toBe(4242);
    forgetPid('script:test', 1);
    expect(trackedPid('script:test')).toBe(4242);
    forgetPid('script:test', 4242);
    expect(trackedPid('script:test')).toBeUndefined();
    rememberPid('script:test', 0);
    expect(trackedPid('script:test')).toBeUndefined();
  });
});

describe('light theme contrast and typing shortcuts', () => {
  it('darkens bright brand colors on a white page and leaves the dark theme alone', () => {
    const brand = { accent: '#6E4BFF', accent2: '#22E0FF', accent3: '#FF4FA3' };
    const light = paintForTheme('light', brand);
    expect(contrastRatio(light.accent, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.accent2, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.accent3, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(paintForTheme('dark', brand)).toEqual(brand);
    expect(contrastRatio('#22E0FF', '#ffffff')).toBeLessThan(4.5);
  });

  it('ignores Ctrl+L while typing outside the composer', () => {
    expect(shortcutBlockedTarget('INPUT', false, false)).toBe(true);
    expect(shortcutBlockedTarget('TEXTAREA', false, false)).toBe(true);
    expect(shortcutBlockedTarget('TEXTAREA', false, true)).toBe(false);
    expect(shortcutBlockedTarget('DIV', true, false)).toBe(true);
    expect(shortcutBlockedTarget('BUTTON', false, false)).toBe(false);
  });
});

describe('one monitor timer', () => {
  it('does not start a second interval', () => {
    const ticks: number[] = [];
    let scheduled = 0;
    const ticker = createTicker(() => ticks.push(1), 2000, () => { scheduled += 1; return 7; }, () => undefined);
    expect(ticker.start()).toBe(true);
    expect(ticker.start()).toBe(false);
    expect(ticks).toEqual([1]);
    expect(scheduled).toBe(1);
    ticker.stop();
    expect(ticker.start()).toBe(true);
    expect(scheduled).toBe(2);
  });
});

describe('strict content security policy', () => {
  it('blocks loopback in the document and matches the packaged header', () => {
    expect(cspBlocksLoopback(APP_CSP)).toBe(true);
    expect(APP_CSP).not.toContain('127.0.0.1');
    expect(APP_CSP).not.toContain('unsafe-eval');
    expect(cspFor(true)).toBe(APP_CSP);
    expect(devCsp()).toContain('http://127.0.0.1:5173');
    expect(devCsp()).toContain('ws://127.0.0.1:5173');
    expect(devCsp()).not.toContain('unsafe-eval');
    const html = read('index.html');
    const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
    expect(meta?.[1]).toBe(APP_CSP);
    expect(html).not.toContain('127.0.0.1:5173');
    const main = read('electron/main.ts');
    expect(main).toContain('cspFor(app.isPackaged)');
    expect(main).toContain('webviewTag: false');
    expect(main).toContain("nodeIntegration: false");
    expect(main).toContain('sandbox: true');
  });
});
