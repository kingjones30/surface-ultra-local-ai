// "Sign in with GitHub" for Build with Copilot: runs the Copilot CLI's own device sign-in in a private Copilot home,
// moves the result into the app's encrypted store and deletes that home. Owns that one child by PID.
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { childEnv, safeCwd } from './childProcess';
import { DEVICE_PAGE, SIGNIN_SETTINGS, loginFromCopilotConfig, loginPrompt, redactTokens } from './copilotSignIn';
import { saveSignIn } from './copilotSignInStore';
import { stopPid } from './features/monitor/proc';
import { forgetPid, rememberPid } from './tracked';

export type LoginStart = { ok: true; code: string; url: string } | { ok: false; error: string };
export type LoginEnd = { ok: true; login: string } | { ok: false; error: string; cancelled?: boolean };

const CODE_WAIT_MS = 30_000;
/** GitHub's device codes last 15 minutes. */
const LOGIN_WAIT_MS = 15 * 60_000;
const PID_KEY = 'copilot:signin';

interface Pending { proc: ChildProcess; code: string; url: string; cancelled: boolean; done: Promise<LoginEnd> }
let pending: Pending | null = null;

/** The code and page of a sign-in that is waiting for GitHub, so a reopened page can show them again. */
export function loginWaiting(): { code: string; url: string } | null {
  return pending?.code ? { code: pending.code, url: pending.url } : null;
}

function stop(entry: Pending | null): void {
  if (!entry) return;
  entry.cancelled = true;
  if (entry.proc.pid) stopPid(entry.proc.pid);
}

export function cancelLogin(): void {
  stop(pending);
}

export function waitForLogin(): Promise<LoginEnd> {
  return pending ? pending.done : Promise.resolve({ ok: false, error: 'No sign-in is running. Press Sign in with GitHub.' });
}

/** What a failed `copilot login` printed, as one sentence for the page. */
export function loginFailure(tail: string[]): string {
  const text = tail.join(' ');
  if (/expired/i.test(text)) return 'The sign-in code expired before it was approved. Press Sign in with GitHub for a new one.';
  if (/access[_ ]denied|denied|declined/i.test(text)) return 'GitHub did not approve the sign-in. Press Sign in with GitHub to try again.';
  const last = tail.slice(-2).join(' ').trim();
  return last ? `The sign-in did not finish: ${last}` : 'The sign-in did not finish. Press Sign in with GitHub to try again.';
}

/** Moves the sign-in the CLI wrote in the private home into the encrypted store. */
function keep(home: string, log: (line: string) => void): LoginEnd {
  let text = '';
  try { text = fs.readFileSync(path.join(home, 'config.json'), 'utf8'); } catch { /* checked below */ }
  const found = loginFromCopilotConfig(text);
  if (!found) return { ok: false, error: 'GitHub approved the sign-in, but Copilot CLI did not hand it over. Update it (Essentials, or "copilot update"), then sign in again.' };
  const saved = saveSignIn(found);
  if (!saved.ok) return saved;
  log(`Build with Copilot: signed in to GitHub as ${found.login}`);
  return { ok: true, login: found.login };
}

/**
 * Starts `copilot login --device-code` and resolves with the one-time code once the CLI prints it. The sign-in
 * itself finishes later (waitForLogin), after the user approves it on GitHub.
 */
export function startLogin(exe: string, log: (line: string) => void): Promise<LoginStart> {
  stop(pending);
  let home: string;
  try {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'super-ultra-signin-'));
    fs.writeFileSync(path.join(home, 'settings.json'), SIGNIN_SETTINGS);
  } catch (err) {
    return Promise.resolve({ ok: false, error: `Could not prepare the sign-in: ${(err as Error).message}` });
  }
  // childEnv() drops COPILOT_GITHUB_TOKEN, GH_TOKEN and GITHUB_TOKEN, which would otherwise stand in for a sign-in.
  const proc = spawn(exe, ['login', '--device-code'], {
    cwd: safeCwd(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...childEnv(), COPILOT_HOME: home } as NodeJS.ProcessEnv,
  });
  rememberPid(PID_KEY, proc.pid);
  const entry: Pending = { proc, code: '', url: '', cancelled: false, done: Promise.resolve({ ok: false, error: '' }) };
  pending = entry;

  let resolveStart: (value: LoginStart) => void = () => undefined;
  const started = new Promise<LoginStart>((resolve) => { resolveStart = resolve; });
  const tail: string[] = [];
  const detect = (text: string) => {
    const seen = loginPrompt(text);
    if (seen.url && !entry.url) entry.url = seen.url;
    if (seen.code && !entry.code) {
      entry.code = seen.code;
      if (!entry.url) entry.url = DEVICE_PAGE;
      resolveStart({ ok: true, code: entry.code, url: entry.url });
    }
  };
  const read = (stream: NodeJS.ReadableStream | null) => {
    let buf = '';
    stream?.setEncoding('utf8');
    stream?.on('data', (chunk: string | Buffer) => {
      buf += String(chunk);
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const raw of lines) {
        const line = redactTokens(raw.trim());
        if (!line) continue;
        tail.push(line);
        if (tail.length > 8) tail.shift();
        detect(line);
      }
      if (buf) detect(buf);
    });
  };
  read(proc.stdout);
  read(proc.stderr);

  const codeTimer = setTimeout(() => {
    if (entry.code) return;
    resolveStart({ ok: false, error: 'GitHub did not give a sign-in code within 30 seconds. Check the internet connection, then try again.' });
    stop(entry);
  }, CODE_WAIT_MS);
  const lifeTimer = setTimeout(() => stop(entry), LOGIN_WAIT_MS);

  entry.done = new Promise<LoginEnd>((resolve) => {
    let settled = false;
    const finish = (code: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(codeTimer);
      clearTimeout(lifeTimer);
      forgetPid(PID_KEY, proc.pid);
      let result: LoginEnd;
      if (error) result = { ok: false, error: `Could not run GitHub Copilot CLI: ${error}` };
      else if (entry.cancelled) result = { ok: false, cancelled: true, error: 'Sign-in stopped.' };
      else if (code !== 0) result = { ok: false, error: loginFailure(tail) };
      else result = keep(home, log);
      try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* temp folder; Windows clears it later */ }
      if (pending === entry) pending = null;
      resolveStart(result.ok ? { ok: false, error: 'The sign-in ended before GitHub gave a code.' } : result);
      resolve(result);
    };
    proc.on('error', (err) => finish(1, err.message));
    proc.on('close', (code) => finish(code));
  });
  return started;
}
