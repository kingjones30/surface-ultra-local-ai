import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { channelAllowed } from '../electron/features/ids';
import { parseLoopbackCall } from '../electron/features/local/parse';
import { scriptInvocation } from '../electron/scriptArgs';
import { sanitizeSettings } from '../electron/settingsSanitize';
import { downloadUrlAllowed } from '../electron/netAllow';
import { deletableTarget, pathRejected, realFileInside, settingsFolderProblem } from '../electron/pathGuard';
import { redactSecrets } from '../electron/redact';
import { acceptUpdate, isDowngrade } from '../electron/updatePolicy';
import { externalOpenAllowed, navigationAllowed, permissionGranted, safeHttpUrl } from '../electron/windowPolicy';
import { extractZipFile, packStoredZip, zipEntryAllowed } from '../electron/zipSafe';
import { SafeText } from '../src/components/SafeText';
import { MarkdownView } from '../src/features/chat/MarkdownView';

const ID = '11111111-1111-4111-8111-111111111111';
const saved = {
  modelsDir: 'D:\\models',
  engineDir: 'D:\\engine',
  routerPort: 9930,
  theme: 'dark' as const,
  updateChannel: 'stable' as const,
  lastUpdateCheckAt: null,
  copilotConnected: false,
  modelModes: {},
  keepInTray: true,
};

describe('window policy', () => {
  const dev = { packaged: false };
  const packaged = { packaged: true, appRoot: 'C:\\SuperUltra\\resources\\app' };

  it('keeps navigation on the app page', () => {
    expect(navigationAllowed('http://127.0.0.1:5173/src/main.tsx', dev)).toBe(true);
    expect(navigationAllowed('http://127.0.0.1:5174/', dev)).toBe(false);
    expect(navigationAllowed('https://example.com/', dev)).toBe(false);
    expect(navigationAllowed('file:///C:/SuperUltra/resources/app/dist/index.html', packaged)).toBe(true);
    expect(navigationAllowed('file:///C:/Windows/win.ini', packaged)).toBe(false);
    expect(navigationAllowed('file:///C:/SuperUltra/resources/app/../../../Windows/win.ini', packaged)).toBe(false);
  });

  it('opens only allow-listed https addresses from the window', () => {
    expect(externalOpenAllowed('https://github.com/kingjones30/surface-ultra-local-ai')).toBe(true);
    expect(externalOpenAllowed('https://developer.nvidia.com/tensorrt/download')).toBe(true);
    expect(externalOpenAllowed('https://user:pass@github.com/x')).toBe(false);
    expect(externalOpenAllowed('http://github.com/x')).toBe(false);
    expect(externalOpenAllowed('javascript:alert(1)')).toBe(false);
    expect(externalOpenAllowed('file:///C:/Windows/win.ini')).toBe(false);
  });

  it('confirms only public http(s) links', () => {
    expect(safeHttpUrl('https://example.com/docs')).toMatch(/^https:\/\/example.com\/docs/);
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('file:///C:/Windows/win.ini')).toBeNull();
    expect(safeHttpUrl('http://127.0.0.1/secret')).toBeNull();
    expect(safeHttpUrl('http://localhost/secret')).toBeNull();
    expect(safeHttpUrl('https://user:pass@example.com/')).toBeNull();
  });

  it('grants the microphone only to the app origin', () => {
    expect(permissionGranted('media', { requestingUrl: 'http://127.0.0.1:5173/', mediaTypes: ['audio'] }, dev)).toBe(true);
    expect(permissionGranted('media', { requestingUrl: 'http://127.0.0.1:5173/', mediaTypes: ['video'] }, dev)).toBe(false);
    expect(permissionGranted('media', { requestingUrl: 'https://example.com/', mediaTypes: ['audio'] }, dev)).toBe(false);
    expect(permissionGranted('geolocation', { requestingUrl: 'http://127.0.0.1:5173/', mediaTypes: ['audio'] }, dev)).toBe(false);
    expect(permissionGranted('media', { requestingUrl: 'file:///C:/SuperUltra/resources/app/dist/index.html', mediaType: 'audio' }, packaged)).toBe(true);
  });
});

describe('loopback allow-list', () => {
  it('allows the router and voice paths the screens use', () => {
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:9930/models' }).ok).toBe(true);
    expect(parseLoopbackCall({ id: ID, method: 'POST', url: 'http://127.0.0.1:9930/v1/chat/completions', body: '{}' }).ok).toBe(true);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:9940/v1/audio/voices?model=supertonic-3' }).ok).toBe(true);
  });

  it('rejects other hosts, ports, methods, and paths', () => {
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'file:///C:/Windows/win.ini' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:1234/models' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'PUT', url: 'http://127.0.0.1:9930/models' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'POST', url: 'http://127.0.0.1:9940/v1/audio/speech', body: '{}' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:9930/models/../secret' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:9930/models?x=1' }).ok).toBe(false);
    expect(parseLoopbackCall({ id: ID, method: 'GET', url: 'http://127.0.0.1:9930/%2e%2e/secret' }).ok).toBe(false);
  });
});

describe('path jail', () => {
  it('rejects traversal, devices, shares, and Windows', () => {
    expect(pathRejected('C:\\models\\a.gguf:Zone.Identifier')).toBe('ads');
    expect(pathRejected('\\\\server\\share\\a.gguf')).toBe('unc');
    expect(pathRejected('\\\\?\\C:\\models\\a.gguf')).toBe('device-ns');
    expect(pathRejected('C:\\models\\CON.gguf')).toBe('device');
    expect(settingsFolderProblem('C:\\Windows\\System32')).toMatch(/Windows/);
    expect(settingsFolderProblem('\\\\server\\share\\models')).toMatch(/network/i);
    expect(sanitizeSettings({ ...saved, modelsDir: 'C:\\Windows\\models' }).ok).toBe(false);
    expect(sanitizeSettings({ ...saved, engineDir: '\\\\server\\share\\engine' }).ok).toBe(false);
    expect(sanitizeSettings({ ...saved, modelsDir: 'C:\\Program Files\\models' }, { installDirs: ['C:\\Program Files\\Super Ultra'] }).ok).toBe(true);
    expect(sanitizeSettings({ ...saved, modelsDir: 'C:\\Program Files\\Super Ultra\\models' }, { installDirs: ['C:\\Program Files\\Super Ultra'] }).ok).toBe(false);
    expect('error' in scriptInvocation('Setup-NPU.ps1', ['-TensorRtZip', 'C:\\Windows\\trt.zip'])).toBe(true);
    expect('error' in scriptInvocation('Setup-NPU.ps1', ['-TensorRtZip', '\\\\server\\share\\trt.zip'])).toBe(true);
  });

  it('does not delete through a junction or a parent path', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-jail-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'su-out-'));
    const models = path.join(root, 'models');
    fs.mkdirSync(models);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    fs.writeFileSync(path.join(models, 'ok.gguf'), 'model');
    const escaped = deletableTarget(path.join(models, '..', 'secret.txt'), models, []);
    expect(escaped.ok).toBe(false);
    const inside = deletableTarget(path.join(models, 'ok.gguf'), models, []);
    expect(inside.ok).toBe(true);
    try {
      fs.symlinkSync(outside, path.join(models, 'link'), 'junction');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') return;
      throw error;
    }
    const through = realFileInside(models, path.join(models, 'link', 'secret.txt'));
    expect(through.ok).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });
});

describe('downloads and updates', () => {
  it('allows GitHub and Hugging Face, and the test loopback', () => {
    expect(downloadUrlAllowed('https://huggingface.co/org/repo/resolve/main/file.gguf')).toBe(true);
    expect(downloadUrlAllowed('https://raw.githubusercontent.com/kingjones30/surface-ultra-local-ai/main/recipes/catalog.json')).toBe(true);
    expect(downloadUrlAllowed('http://127.0.0.1:9/file')).toBe(true);
    expect(downloadUrlAllowed('https://example.com/file')).toBe(false);
    expect(downloadUrlAllowed('file:///C:/Windows/win.ini')).toBe(false);
  });

  it('refuses a downgrade and a publisher that is not Myron Jones', () => {
    expect(isDowngrade('1.2.0', '1.1.9')).toBe(true);
    expect(isDowngrade('1.2.0', '1.2.0')).toBe(false);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.1.0', signingOn: false, publisherSubject: null }).ok).toBe(false);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.3.0', signingOn: true, publisherSubject: 'CN=Other' }).ok).toBe(false);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.3.0', signingOn: true, publisherSubject: 'CN=Myron Jones' }).ok).toBe(true);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.3.0', signingOn: false, publisherSubject: null }).ok).toBe(true);
  });

  it('refuses a zip entry that leaves the destination', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-zip-'));
    const dest = path.join(root, 'engine');
    expect(zipEntryAllowed('../evil.txt')).toBe(false);
    expect(zipEntryAllowed('sub/llama-server.exe')).toBe(true);
    fs.writeFileSync(path.join(root, 'bad.zip'), packStoredZip([{ name: '../evil.txt', data: Buffer.from('no') }]));
    expect(() => extractZipFile(path.join(root, 'bad.zip'), dest)).toThrow(/escapes/);
    expect(fs.existsSync(path.join(root, 'evil.txt'))).toBe(false);
    fs.writeFileSync(path.join(root, 'good.zip'), packStoredZip([{ name: 'llama-server.exe', data: Buffer.from('ok') }]));
    extractZipFile(path.join(root, 'good.zip'), dest);
    expect(fs.readFileSync(path.join(dest, 'llama-server.exe'), 'utf8')).toBe('ok');
  });
});

describe('secrets stay out of text the user can see', () => {
  it('redacts tokens and does not record a crash dump', () => {
    const line = 'Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz hf_token=hf_abcdefghijklmnop';
    const clean = redactSecrets(line);
    expect(clean).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(clean).not.toContain('hf_abcdefghijklmnop');
    expect(clean).toContain('[redacted]');
    const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.ts'), 'utf8');
    const host = fs.readFileSync(path.join(__dirname, '..', 'electron', 'host.ts'), 'utf8');
    expect(main).not.toContain('crashReporter');
    expect(host).toContain('redactSecrets');
    expect(host).not.toContain('Expand-Archive');
    expect(host).not.toContain('openPath');
    expect(channelAllowed('chat:export')).toBe(false);
  });
});

describe('hostile model text', () => {
  const hostile = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '[click](javascript:alert(1))',
    '[local](file:///C:/Windows/win.ini)',
    '[loop](http://127.0.0.1/secret)',
    '<svg><script>alert(1)</script></svg>',
    'x'.repeat(8000),
  ].join('\n\n');

  it('renders chat markdown as text and keeps links off the page', () => {
    const html = renderToStaticMarkup(<MarkdownView text={hostile} />);
    expect(html).not.toMatch(/<(script|img|svg|iframe|a|object)\b/i);
    expect(html).not.toMatch(/\shref=/i);
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('javascript:alert(1)');
    expect(html).toContain('file:///C:/Windows/win.ini');
    const link = renderToStaticMarkup(<MarkdownView text="[docs](https://github.com/kingjones30/surface-ultra-local-ai)" />);
    expect(link).not.toContain('<a ');
    expect(link).toContain('ext-link');
    expect(link).not.toContain('href=');
  });

  it('renders document and voice text as text', () => {
    const html = renderToStaticMarkup(<SafeText text={hostile} />);
    expect(html).not.toMatch(/<(script|img|svg|iframe|a|object)\b/i);
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('x'.repeat(100));
  });
});
