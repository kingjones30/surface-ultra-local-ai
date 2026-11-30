import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { senderAllowed } from '../electron/ipcSender';
import { navigationAllowed } from '../electron/windowPolicy';

const appRoot = 'C:\\Program Files\\Super Ultra\\resources\\app.asar';
const packaged = (url: string) => navigationAllowed(url, { packaged: true, appRoot });
const appPage = 'file:///C:/Program%20Files/Super%20Ultra/resources/app.asar/dist/index.html';

describe('IPC sender check', () => {
  it('accepts the app page in the top frame', () => {
    expect(senderAllowed({ senderFrame: { url: appPage, parent: null } }, packaged)).toBe(true);
    expect(senderAllowed({ senderFrame: { url: 'http://127.0.0.1:5173/', parent: null } }, (u) => navigationAllowed(u, { packaged: false }))).toBe(true);
  });

  it('refuses a dropped HTML file, a remote page, a child frame and a missing frame', () => {
    expect(senderAllowed({ senderFrame: { url: 'file:///C:/Users/me/Downloads/report.html', parent: null } }, packaged)).toBe(false);
    expect(senderAllowed({ senderFrame: { url: 'file:///C:/Program%20Files/Super%20Ultra/resources/app.asar/../../../Users/me/x.html', parent: null } }, packaged)).toBe(false);
    expect(senderAllowed({ senderFrame: { url: 'https://evil.example/', parent: null } }, packaged)).toBe(false);
    expect(senderAllowed({ senderFrame: { url: appPage, parent: { url: appPage } } }, packaged)).toBe(false);
    expect(senderAllowed({ senderFrame: null }, packaged)).toBe(false);
    expect(senderAllowed({}, packaged)).toBe(false);
    expect(senderAllowed(null, packaged)).toBe(false);
    expect(senderAllowed({ senderFrame: { url: 'http://127.0.0.1:5173/', parent: null } }, packaged)).toBe(false);
  });

  it('is wired into every IPC handler and listener, and the window ignores stray drops', () => {
    const registry = fs.readFileSync(path.resolve(__dirname, '../electron/features/registry.ts'), 'utf8');
    expect(registry).toMatch(/ipc\.handle = [\s\S]*senderAllowed\(event, senderUrlAllowed\)[\s\S]*SENDER_REFUSED/);
    expect(registry).toMatch(/ipc\.on = [\s\S]*senderAllowed\(event, senderUrlAllowed\)/);
    const main = fs.readFileSync(path.resolve(__dirname, '../electron/main.ts'), 'utf8');
    expect(main).toContain('registerAll(ipcMain, host, (url) => navigationAllowed(url, navOptions()))');
    const entry = fs.readFileSync(path.resolve(__dirname, '../src/main.tsx'), 'utf8');
    expect(entry).toContain("window.addEventListener('dragover', (event) => event.preventDefault())");
    expect(entry).toContain("window.addEventListener('drop', (event) => event.preventDefault())");
  });
});
