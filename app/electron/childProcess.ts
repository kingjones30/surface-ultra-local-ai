import * as fs from 'fs';
import * as path from 'path';

/**
 * How the app starts other programs.
 *
 * - Windows tools run by their full System32 path. A bare name is searched in the current folder first
 *   (libuv mirrors CreateProcess), so a `powershell.exe` sitting in a Downloads folder could run instead.
 * - Programs found on PATH (python, uv, winget) run with the app's own folder as the current folder.
 * - Children never inherit tokens, keys or passwords from the app's environment. Copilot Build Mode gets
 *   `COPILOT_GITHUB_TOKEN` only, because Copilot needs it to sign in.
 */

function systemRoot(): string {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.win32.isAbsolute(root) ? root : 'C:\\Windows';
}

export function toolPath(command: string): string {
  const name = command.toLowerCase().replace(/\.exe$/, '');
  const system32 = path.win32.join(systemRoot(), 'System32');
  switch (name) {
    case 'powershell': return path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    case 'cmd': return path.win32.join(system32, 'cmd.exe');
    case 'taskkill': return path.win32.join(system32, 'taskkill.exe');
    case 'tasklist': return path.win32.join(system32, 'tasklist.exe');
    case 'where': return path.win32.join(system32, 'where.exe');
    case 'nvidia-smi': return path.win32.join(system32, 'nvidia-smi.exe');
    case 'explorer': return path.win32.join(systemRoot(), 'explorer.exe');
    case 'winget': {
      const local = process.env.LOCALAPPDATA;
      return local && path.win32.isAbsolute(local) ? path.win32.join(local, 'Microsoft', 'WindowsApps', 'winget.exe') : command;
    }
    default: return command;
  }
}

function isFile(file: string): boolean {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/**
 * The full path of a program on PATH, so it can be started by that path. Like the builder's spawn('copilot'), only
 * .com and .exe files count on Windows. Unlike a bare name, it never picks up a file in the current folder: relative
 * PATH entries are skipped.
 */
export function findOnPath(
  name: string,
  opts: { env?: Record<string, string | undefined>; platform?: NodeJS.Platform; exists?: (file: string) => boolean } = {},
): string | null {
  if (!/^[\w-]+$/.test(name)) return null;
  const env = opts.env ?? process.env;
  const win = (opts.platform ?? process.platform) === 'win32';
  const exists = opts.exists ?? isFile;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const list = key ? env[key] ?? '' : '';
  for (const raw of list.split(win ? ';' : ':')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    const absolute = win ? /^([A-Za-z]:[\\/]|\\\\[^\\])/.test(dir) : dir.startsWith('/');
    if (!absolute) continue;
    for (const ext of win ? ['.com', '.exe'] : ['']) {
      const full = win ? path.win32.join(dir, name + ext) : path.posix.join(dir, name);
      if (exists(full)) return full;
    }
  }
  return null;
}

/** A folder only the installer writes to: the app's own install folder. */
export function safeCwd(): string {
  return path.dirname(process.execPath);
}

const SECRET_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PWD_?KEY|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?|AUTH|PAT|COOKIE|SESSION_?KEY)($|_)/i;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

/** The environment without anything that looks like a secret, except the names in `keep`. */
export function withoutSecrets(base: Record<string, string | undefined>, keep: readonly string[] = []): Record<string, string | undefined> {
  const kept = new Set(keep.map((name) => name.toUpperCase()));
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (isSecretName(name) && !kept.has(name.toUpperCase())) continue;
    env[name] = value;
  }
  return env;
}

export function childEnv(): Record<string, string | undefined> {
  return withoutSecrets(process.env);
}
