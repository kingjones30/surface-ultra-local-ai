import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const main = fs.readFileSync(path.resolve(__dirname, '../electron/main.ts'), 'utf8');

describe('one copy of the app at a time', () => {
  it('takes the single-instance lock before it creates anything, and a second copy only quits', () => {
    const lock = main.indexOf('app.requestSingleInstanceLock()');
    expect(lock).toBeGreaterThan(-1);
    // Nothing that starts work runs at module level: the host, the IPC handlers and the quit handlers are all in start().
    const top = main.slice(0, main.indexOf('function '));
    expect(top).toMatch(/if \(!firstCopy\) app\.quit\(\);\s*else start\(\);/);
    expect(top).not.toContain('createHost()');
    expect(top).not.toContain('registerAll(');
    expect(top).not.toContain("app.on('before-quit'");
    const startFn = main.slice(main.indexOf('function start()'));
    for (const piece of ["app.on('second-instance', showOpenWindow)", 'createHost()', 'registerAll(', "app.on('before-quit'", "app.on('quit'", 'app.whenReady()']) {
      expect(startFn).toContain(piece);
    }
  });

  it('brings the open window forward on a second launch', () => {
    const show = main.slice(main.indexOf('function showOpenWindow()'), main.indexOf('function start()'));
    expect(show).toContain('BrowserWindow.getAllWindows()[0]');
    expect(show).toContain('if (win.isMinimized()) win.restore();');
    expect(show).toContain('win.focus()');
  });
});
