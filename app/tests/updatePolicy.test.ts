import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { acceptUpdate, compareVersions, downloadPercent, dueForUpdateCheck, isDowngrade, publisherIsKingJones, UPDATE_CHECK_EVERY_MS, updateErrorText } from '../electron/updatePolicy';

describe('update policy', () => {
  it('orders versions the way semver and electron-updater do, including nightlies', () => {
    expect(compareVersions('1.0.6-nightly.20261130.57', '1.0.5')).toBe(1);
    expect(compareVersions('1.0.6-nightly.20261130.57', '1.0.6')).toBe(-1);
    expect(compareVersions('1.0.6-nightly.20261130.58', '1.0.6-nightly.20261130.57')).toBe(1);
    expect(compareVersions('1.0.6-nightly.20261201.1', '1.0.6-nightly.20261130.99')).toBe(1);
    expect(compareVersions('1.0.10', '1.0.9')).toBe(1);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    expect(compareVersions('not a version', '1.0.0')).toBeNull();
  });

  it('refuses downgrades, including a pre-release of the version already installed', () => {
    expect(isDowngrade('1.2.0', '1.1.9')).toBe(true);
    expect(isDowngrade('1.2.0', '1.2.0')).toBe(false);
    expect(isDowngrade('1.0.6', '1.0.6-nightly.20261130.57')).toBe(true);
    expect(isDowngrade('1.0.6-nightly.20261130.57', '1.0.6')).toBe(false);
    expect(isDowngrade('1.0.0', 'garbage')).toBe(true);
  });

  it('accepts only the exact signer name King Jones', () => {
    expect(publisherIsKingJones('CN=King Jones, O=King Jones, L=Seattle, S=Washington, C=US')).toBe(true);
    expect(publisherIsKingJones('CN="King Jones", C=US')).toBe(true);
    expect(publisherIsKingJones('CN=Not King Jones Inc, C=US')).toBe(false);
    expect(publisherIsKingJones('CN=King Jones Labs')).toBe(false);
    expect(publisherIsKingJones('CN=Mallory, O=King Jones')).toBe(false);
    expect(publisherIsKingJones('O="CN=King Jones", CN=Mallory')).toBe(false);
    expect(publisherIsKingJones('')).toBe(false);
    expect(publisherIsKingJones(null)).toBe(false);
  });

  it('a signed app installs only King Jones updates; an unsigned app still refuses downgrades', () => {
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.3.0', signingOn: true, publisherSubject: 'CN=Not King Jones Inc' }).ok).toBe(false);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.3.0', signingOn: true, publisherSubject: 'CN=King Jones, C=US' }).ok).toBe(true);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.1.0', signingOn: false, publisherSubject: null }).ok).toBe(false);
    expect(acceptUpdate({ currentVersion: '1.2.0', nextVersion: '1.3.0', signingOn: false, publisherSubject: null }).ok).toBe(true);
  });

  it('reduces an update failure to one line, never the HTTP headers or cookies', () => {
    // The shape builder-util-runtime's createHttpError produces: status line, description, then every header.
    const headers = 'Headers: {\n  "set-cookie": [\n    "_gh_sess=SESSIONVALUE; path=/; HttpOnly"\n  ]\n}';
    const notFound = Object.assign(new Error(`404 Not Found\n"method: GET url: https://github.com/o/r/releases.atom"\n${headers}`), { statusCode: 404 });
    expect(updateErrorText(notFound, 'github.com/o/r')).toBe('No public release feed at github.com/o/r yet.');
    const serverError = Object.assign(new Error(`500 Internal Server Error\n${headers}`), { statusCode: 500 });
    expect(updateErrorText(serverError, 'github.com/o/r')).toBe('500 Internal Server Error');
    // electron-updater's logger is handed a string (`Error: ${e.stack}`), not the error object.
    expect(updateErrorText(`Error: HttpError: 404 Not Found\n${headers}`, 'x')).toBe('Error: HttpError: 404 Not Found');
    // The repository exists but has no release yet (measured on the packaged app on 2026-12-01).
    expect(updateErrorText(new Error('No published versions on GitHub'), 'github.com/o/r')).toBe('No release is published at github.com/o/r yet.');
    expect(updateErrorText('Error: Error: No published versions on GitHub\n    at stack', 'github.com/o/r')).toBe('No release is published at github.com/o/r yet.');
    for (const text of [updateErrorText(notFound, 'x'), updateErrorText(serverError, 'x')]) expect(text).not.toContain('SESSIONVALUE');
    expect(updateErrorText(new Error('x'.repeat(500)), 's').length).toBeLessThanOrEqual(203);
    const host = fs.readFileSync(path.resolve(__dirname, '../electron/host.ts'), 'utf8');
    expect(host).not.toMatch(/status: 'error', error: (redactSecrets\()?String\(e\)/);
    expect(host).toContain('autoUpdater.logger = {');
  });

  it('records the publisher for update checks only when the build is really signed', () => {
    // A publisher in app-update.yml makes electron-updater demand that signature. Writing it for an unsigned
    // build (signtoolOptions.publisherName) would make every unsigned update fail, so only Azure signing sets it.
    const config = fs.readFileSync(path.resolve(__dirname, '../electron-builder.config.cjs'), 'utf8');
    expect(config).not.toMatch(/signtoolOptions/);
    expect(config).toMatch(/signingConfigured\s*\?\s*\{\s*azureSignOptions:\s*\{\s*publisherName:\s*'King Jones'/);
    expect(config).toMatch(/npmRebuild:\s*false/);
  });

  it('looks for a new version again every few hours, never while one is on its way', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    const ago = (hours: number) => new Date(now - hours * 3600_000).toISOString();
    expect(UPDATE_CHECK_EVERY_MS).toBe(4 * 3600_000);
    expect(dueForUpdateCheck('none', null, now)).toBe(true);
    expect(dueForUpdateCheck('none', ago(3.9), now)).toBe(false);
    expect(dueForUpdateCheck('none', ago(4), now)).toBe(true);
    expect(dueForUpdateCheck('error', ago(5), now)).toBe(true);
    expect(dueForUpdateCheck('idle', 'not a date', now)).toBe(true);
    expect(dueForUpdateCheck('none', ago(-2), now)).toBe(true); // the clock moved back
    for (const busy of ['checking', 'available', 'downloading', 'downloaded']) expect(dueForUpdateCheck(busy, ago(48), now), busy).toBe(false);
  });

  it('reports download progress as a whole percent', () => {
    expect(downloadPercent(0)).toBe(0);
    expect(downloadPercent(41.99)).toBe(41);
    expect(downloadPercent(100)).toBe(100);
    expect(downloadPercent(100.4)).toBe(100);
    expect(downloadPercent(-3)).toBe(0);
    expect(downloadPercent(Number.NaN)).toBeNull();
    expect(downloadPercent(undefined)).toBeNull();
  });

  it('installs updates silently, on Restart or on quit, and only an update that passed the checks', () => {
    const host = fs.readFileSync(path.resolve(__dirname, '../electron/host.ts'), 'utf8');
    const main = fs.readFileSync(path.resolve(__dirname, '../electron/main.ts'), 'utf8');
    // Restart: no installer screens, the app reopens. Quit: no screens, no reopen.
    expect(host).toContain('autoUpdater.quitAndInstall(true, true);');
    expect(host).toContain('autoUpdater.quitAndInstall(true, false);');
    expect(host).not.toMatch(/quitAndInstall\(false/);
    // electron-updater's own install-on-quit stays off: it would also install a download this app refused.
    expect(host).toContain('autoUpdater.autoInstallOnAppQuit = false;');
    expect(host).not.toMatch(/autoInstallOnAppQuit = true/);
    const onQuit = host.slice(host.indexOf('function installUpdateOnQuit'));
    expect(onQuit.slice(0, onQuit.indexOf('quitAndInstall'))).toContain('readyUpdate().ok');
    expect(main).toMatch(/app\.on\('quit', \(_event, exitCode\) => \{ if \(exitCode === 0\) host\.installUpdateOnQuit\(\); \}\);/);
    // The check at start is followed by the periodic one.
    expect(host).toMatch(/setInterval\(\(\) => \{\s*if \(dueForUpdateCheck\(/);
  });

  it('builds a three-screen installer with the app art, crisp at high display scaling', async () => {
    const { createRequire } = await import('module');
    const config = createRequire(__filename)('../electron-builder.config.cjs') as { nsis: Record<string, unknown> };
    expect(config.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: false,
      include: 'build/installer.nsh',
      installerSidebar: 'build/installerSidebar.bmp',
      uninstallerSidebar: 'build/installerSidebar.bmp',
      installerHeader: 'build/installerHeader.bmp',
      runAfterFinish: true,
    });
    // NSIS takes 24-bit BMP files: the sidebar at 2x its 164 x 314 slot, the header at 2x 150 x 57.
    const bmp = (name: string) => {
      const b = fs.readFileSync(path.resolve(__dirname, '../build', name));
      return { magic: b.toString('ascii', 0, 2), width: b.readInt32LE(18), height: Math.abs(b.readInt32LE(22)), bits: b.readUInt16LE(28) };
    };
    expect(bmp('installerSidebar.bmp')).toEqual({ magic: 'BM', width: 328, height: 628, bits: 24 });
    expect(bmp('installerHeader.bmp')).toEqual({ magic: 'BM', width: 300, height: 114, bits: 24 });
    const nsh = fs.readFileSync(path.resolve(__dirname, '../build/installer.nsh'), 'utf8');
    expect(nsh).toMatch(/^ManifestDPIAware true$/m);
    expect(nsh).toContain('StrCpy $isForceCurrentInstall "1"');
    expect(nsh).toContain('!insertmacro MUI_PAGE_WELCOME');
    // The welcome page is skipped for in-app updates.
    expect(nsh).toMatch(/\$\{if\} \$\{isUpdated\}[\s\S]*?Abort/);
  });

  it('names the installer without spaces, so the uploaded asset is the file latest.yml names', async () => {
    const { createRequire } = await import('module');
    const config = createRequire(__filename)('../electron-builder.config.cjs') as { nsis: { artifactName: string } };
    expect(config.nsis.artifactName).toBe('Super-Ultra-Setup-${version}.${ext}');
    expect(config.nsis.artifactName).not.toMatch(/\s/);
  });

  it('never packs a previous build into the next one', async () => {
    const { createRequire } = await import('module');
    const config = createRequire(__filename)('../electron-builder.config.cjs') as { files: string[]; directories: { output: string } };
    expect(config.directories.output).toBe('dist');
    expect(config.files).toContain('!dist/win-*-unpacked{,/**}');
    expect(config.files).toContain('!dist/*.{exe,blockmap,yml,yaml,7z,zip,msi,appx}');
  });

  it('never signs the executables that ship inside third-party packages', async () => {
    const stage = path.resolve(__dirname, '../.builder-stage/node_modules/@microsoft/mxc-sdk');
    const { createRequire } = await import('module');
    const config = createRequire(__filename)('../electron-builder.config.cjs') as { win: { signExts: string[] } };
    expect(Array.isArray(config.win.signExts)).toBe(true);
    for (const pattern of config.win.signExts) expect(pattern).toMatch(/^!(\\|\/)[^\\/]+\.exe$/i);
    if (fs.existsSync(stage)) {
      expect(config.win.signExts).toContain('!\\wxc-exec.exe');
      expect(config.win.signExts).toContain('!\\OpenConsole.exe');
      expect(config.win.signExts).not.toContain('!\\Super Ultra.exe');
    }
  });
});
