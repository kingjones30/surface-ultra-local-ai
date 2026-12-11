import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { parseGateResult } from '../electron/buildEvents';
import { buildCliArgs, builderChildEnv } from '../electron/buildLaunch';
import { copilotCli } from '../electron/buildRun';
import { checkTokenShape, TOKEN_PAGE, whoIs } from '../electron/copilotSignIn';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const fine = `github_pat_${'A'.repeat(22)}_${'b'.repeat(59)}`;

describe('Build with Copilot sign-in', () => {
  it('takes fine-grained and GitHub sign-in tokens, and explains anything else', () => {
    expect(checkTokenShape(`  ${fine}\n`)).toEqual({ ok: true, token: fine });
    expect(checkTokenShape(`gho_${'x'.repeat(36)}`).ok).toBe(true);
    const classic = checkTokenShape(`ghp_${'x'.repeat(36)}`);
    expect(classic.ok).toBe(false);
    if (!classic.ok) expect(classic.error).toMatch(/classic token/);
    expect(checkTokenShape('').ok).toBe(false);
    expect(checkTokenShape('github_pat_short').ok).toBe(false);
    expect(checkTokenShape(42).ok).toBe(false);
  });

  it('asks only api.github.com whose token it is', async () => {
    const seen: string[] = [];
    const ok = await whoIs(fine, async (url, init) => {
      seen.push(url);
      expect(init.headers.Authorization).toBe(`Bearer ${fine}`);
      return { ok: true, status: 200, json: async () => ({ login: 'octo' }) };
    });
    expect(ok).toEqual({ ok: true, login: 'octo' });
    expect(seen).toEqual(['https://api.github.com/user']);
    const refused = await whoIs(fine, async () => ({ ok: false, status: 401, json: async () => ({}) }));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/did not accept/);
    const offline = await whoIs(fine, async () => { throw new Error('ENOTFOUND'); });
    expect(offline.ok).toBe(false);
    if (!offline.ok) expect(offline.error).toMatch(/Could not reach GitHub/);
    expect(TOKEN_PAGE).toBe('https://github.com/settings/personal-access-tokens/new');
  });

  it('refuses a real build with no sign-in before installing anything, and hands the token only to the builder', () => {
    const run = read('electron/buildRun.ts');
    const refuse = run.indexOf('if (!request.dryRun && !token) return { ok: false, error: SIGN_IN_FIRST, needsSignIn: true }');
    expect(refuse).toBeGreaterThan(0);
    expect(refuse).toBeLessThan(run.indexOf('await host.ensureEngine()'));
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
    expect(page).toContain('{buildCopy.slow.tune}');
    expect(page).toContain('await launch(false, true);');
  });
});
