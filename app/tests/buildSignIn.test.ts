import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { parseGateResult } from '../electron/buildEvents';
import { buildCliArgs, builderChildEnv } from '../electron/buildLaunch';
import { copilotCli } from '../electron/buildRun';
import { loginFailure } from '../electron/copilotLogin';
import { DEVICE_PAGE, SIGNIN_SETTINGS, loginFromCopilotConfig, loginPrompt, looksLikeToken, redactTokens } from '../electron/copilotSignIn';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const fine = `github_pat_${'A'.repeat(22)}_${'b'.repeat(59)}`;
const oauth = `gho_${'x'.repeat(36)}`;

describe('Build with Copilot sign-in', () => {
  it('reads the code and page that copilot login --device-code prints', () => {
    // Copilot CLI 1.0.124 with no terminal (Jones 2, 2026-12-11), code changed.
    expect(loginPrompt('To authenticate, visit https://github.com/login/device and enter code AB12-CD34')).toEqual({ url: 'https://github.com/login/device', code: 'AB12-CD34' });
    expect(loginPrompt('Waiting for authorization...')).toEqual({});
    // Only github.com pages are opened.
    expect(loginPrompt('visit https://evil.example/login/device and enter code AB12-CD34')).toEqual({ code: 'AB12-CD34' });
    expect(DEVICE_PAGE).toBe('https://github.com/login/device');
  });

  it('takes the sign-in out of the private Copilot home', () => {
    // The shape Copilot CLI 1.0.124 wrote with storeTokenPlaintext (Jones 2, 2026-12-11), token replaced.
    const config = [
      '// User settings belong in settings.json.',
      '// This file is managed automatically.',
      JSON.stringify({
        authTokens: { 'https://github.com:octo:github': { token: oauth }, 'https://github.com:octo': { token: oauth } },
        loggedInUsers: [{ host: 'https://github.com', login: 'octo', kind: 'githubDotCom' }],
        lastLoggedInUser: { host: 'https://github.com', login: 'octo' },
      }, null, 2),
    ].join('\n');
    expect(loginFromCopilotConfig(config)).toEqual({ token: oauth, login: 'octo' });
    // Signed in to Credential Manager instead (no authTokens), or nothing at all: nothing to take.
    expect(loginFromCopilotConfig(JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'octo' } }))).toBeNull();
    expect(loginFromCopilotConfig('')).toBeNull();
    expect(loginFromCopilotConfig(JSON.stringify({ authTokens: { 'https://github.com:octo': { token: 'ghp_classic' } }, lastLoggedInUser: { host: 'https://github.com', login: 'octo' } }))).toBeNull();
    expect(JSON.parse(SIGNIN_SETTINGS)).toEqual({ storeTokenPlaintext: true });
    expect(looksLikeToken(fine)).toBe(true);
    expect(looksLikeToken(`ghp_${'x'.repeat(36)}`)).toBe(false);
  });

  it('runs the sign-in in a private home with no inherited tokens, and deletes that home', () => {
    const login = read('electron/copilotLogin.ts');
    expect(login).toContain("spawn(exe, ['login', '--device-code'], {");
    expect(login).toContain('env: { ...childEnv(), COPILOT_HOME: home }');
    expect(login).toContain("fs.rmSync(home, { recursive: true, force: true })");
    expect(login).toContain('stopPid(entry.proc.pid)');
    expect(login).not.toMatch(/log\([^)]*token/i);
    const run = read('electron/buildRun.ts');
    expect(run).toContain('clipboard.writeText(started.code);');
    expect(run).toContain('shell.openExternal(started.url)');
    expect(run).not.toContain('build:signin-save');
    expect(read('src/features/build/SignIn.tsx')).not.toMatch(/type="password"|personal-access-tokens/);
  });

  it('explains a sign-in that did not finish, without tokens', () => {
    expect(loginFailure(['Error: the device code has expired'])).toMatch(/expired/);
    expect(loginFailure(['access_denied'])).toMatch(/did not approve/);
    expect(loginFailure([])).toMatch(/did not finish/);
    expect(redactTokens(`token ${oauth} and ${fine}`)).toBe('token <token> and <token>');
  });

  it('refuses a real build with no sign-in before installing anything, and hands the token only to the builder', () => {
    const run = read('electron/buildRun.ts');
    // A local builder model and a script deploy need no sign-in; Copilot builds still refuse first.
    const refuse = run.indexOf('if (!request.dryRun && !request.script && !request.builderModel && !token) return { ok: false, error: SIGN_IN_FIRST, needsSignIn: true }');
    expect(refuse).toBeGreaterThan(0);
    expect(refuse).toBeLessThan(run.indexOf('await host.ensureEngine()'));
    // A script deploy sends nothing to GitHub, so no token is read for it, and it takes no model.
    expect(run).toContain('const token = scripted ? undefined : buildToken();');
    expect(run).toContain("if (scripted && (body.builderModel || body.model)) return { ok: false, error: 'A script deploy uses no model. Pick Script or a model, not both.' };");
    expect(run).toMatch(/builderChildEnv\(process\.env, \{\s+githubToken: token,/);
    const env = builderChildEnv({ PATH: 'p', GH_TOKEN: 'broad', COPILOT_GITHUB_TOKEN: 'old' }, { repoRoot: 'r', modelsDir: 'm', llamaServer: 'l', routerPort: 1, githubToken: fine });
    expect(env.COPILOT_GITHUB_TOKEN).toBe(fine);
    expect(env.GH_TOKEN).toBeUndefined();
    // The token is never written to the log.
    expect(run).not.toMatch(/log\([^)]*token/i);
  });

  it("uses the installed Copilot CLI, not VS Code's shim", () => {
    const run = read('electron/buildRun.ts');
    expect(run).toContain('const exe = copilotCli();');
    const local = 'C:\\Users\\u\\AppData\\Local';
    const installed = path.join(local, 'GitHubCopilotCLI', 'copilot.exe');
    const shim = `${local}\\Programs\\Microsoft VS Code\\bin\\copilot-shim`;
    const other = 'C:\\tools';
    const env = { LOCALAPPDATA: local, Path: `${shim};${other}` };
    expect(copilotCli(env, (f) => f === installed || f.startsWith(shim))).toBe(installed);
    const onPath = path.win32.join(other, 'copilot.exe');
    expect(copilotCli(env, (f) => f.startsWith(shim) || f.toLowerCase() === onPath.toLowerCase())?.toLowerCase()).toBe(onPath.toLowerCase());
    expect(copilotCli(env, (f) => f.startsWith(shim))).toBeNull();
  });

  it('stores the sign-in encrypted for the Windows user', () => {
    const store = read('electron/copilotSignInStore.ts');
    expect(store).toContain('safeStorage.encryptString');
    expect(store).toContain('safeStorage.decryptString');
    expect(store).not.toMatch(/writeFileSync\([^)]*JSON\.stringify\(value\)\s*\)/);
  });
});

describe('a speed below target is the user’s call', () => {
  it('reads a warn result and offers to tune speed', () => {
    const warn = parseGateResult({ id: 'speed', status: 'warn', measured: {}, threshold: {}, detail: 'slow', durationMs: 1 });
    expect(warn?.status).toBe('warn');
    expect(buildCliArgs({ recipe: 'r', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, dryRun: false, tuneSpeed: true })).toContain('--tune-speed');
    expect(buildCliArgs({ recipe: 'r', model: 'auto', maxAttempts: 5, timeBudgetMin: 90, dryRun: false })).not.toContain('--tune-speed');
    const page = read('src/features/build/Build.tsx');
    expect(page).toContain('{buildCopy.slow.keep}');
    expect(page).toContain('buildCopy.slow.tuneLocal');
    expect(page).toContain('buildCopy.slow.tune}');
    expect(page).toContain('await launch(false, true);');
  });
});
