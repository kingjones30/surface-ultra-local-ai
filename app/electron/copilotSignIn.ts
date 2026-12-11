// Build with Copilot runs the GitHub Copilot CLI in a sealed sandbox with an empty home folder, so it cannot use the
// sign-in Copilot keeps on this PC. "Sign in with GitHub" runs the CLI's own device sign-in (`copilot login
// --device-code`: a code, then Authorize on github.com) with a private Copilot home whose settings keep the sign-in
// in a file instead of Windows Credential Manager (storeTokenPlaintext). The app moves it into its encrypted store
// at once and deletes that folder (copilotLogin.ts). The builder hands it to the sandbox on stdin
// (builder/src/mxc/home.ts), never on disk or in a command line.

/** settings.json for the private sign-in home: the CLI writes the sign-in to config.json there. */
export const SIGNIN_SETTINGS = '{ "storeTokenPlaintext": true }\n';

/** The page the device sign-in sends the user to, when the CLI's own line does not name one. */
export const DEVICE_PAGE = 'https://github.com/login/device';

const TOKEN = /^(github_pat_[A-Za-z0-9_]{30,}|gh[ou]_[A-Za-z0-9]{30,})$/;

/** GitHub sign-in tokens (gho_…, ghu_…) and fine-grained tokens (github_pat_…): what the Copilot CLI accepts. */
export function looksLikeToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value);
}

/**
 * The sign-in the CLI wrote to config.json in the private home. Measured with Copilot CLI 1.0.124 (2026-12-11):
 * comment lines, then { "authTokens": { "https://github.com:<login>:github": { "token": "…" },
 * "https://github.com:<login>": { "token": "…" } }, "lastLoggedInUser": { "host": "https://github.com", "login": "<login>" } }
 */
export function loginFromCopilotConfig(text: string): { token: string; login: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(text.split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line)).join('\n'));
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const config = value as { authTokens?: Record<string, { token?: unknown } | undefined>; lastLoggedInUser?: { host?: unknown; login?: unknown } };
  const host = typeof config.lastLoggedInUser?.host === 'string' ? config.lastLoggedInUser.host : '';
  const login = typeof config.lastLoggedInUser?.login === 'string' ? config.lastLoggedInUser.login : '';
  if (!host || !login || !config.authTokens || typeof config.authTokens !== 'object') return null;
  for (const key of [`${host}:${login}`, `${host}:${login}:github`]) {
    const token = config.authTokens[key]?.token;
    if (looksLikeToken(token)) return { token, login };
  }
  return null;
}

/**
 * The page and one-time code in a line of `copilot login --device-code`, e.g.
 * "To authenticate, visit https://github.com/login/device and enter code ABCD-1234". Only github.com pages count.
 */
export function loginPrompt(line: string): { url?: string; code?: string } {
  const out: { url?: string; code?: string } = {};
  const url = /https:\/\/github\.com\/[^\s'")]+/.exec(line)?.[0];
  if (url) out.url = url.replace(/[.,;:]+$/, '');
  const code = /\benter (?:the )?code:?\s+([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(line)?.[1];
  if (code) out.code = code.toUpperCase();
  return out;
}

/** Hides anything token-shaped before a sign-in line reaches the log or the page. */
export function redactTokens(line: string): string {
  return line.replace(/github_pat_[A-Za-z0-9_]{20,}|gh[opsu]_[A-Za-z0-9]{20,}/g, '<token>');
}
