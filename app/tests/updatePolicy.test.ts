import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { acceptUpdate, compareVersions, isDowngrade, publisherIsKingJones, updateErrorText } from '../electron/updatePolicy';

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
