// Build with Copilot runs the GitHub Copilot CLI in a sealed sandbox with an empty home folder, so it cannot use the
// sign-in that Copilot keeps on this PC. It signs in with a GitHub token instead: a fine-grained token with only the
// Copilot Requests permission, which is GitHub's way to sign the CLI in without a browser. The builder passes it to
// the sandbox on stdin (builder/src/mxc/home.ts), never on disk or in a command line.

/** GitHub's page for creating a fine-grained token. */
export const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

export type Checked<T> = ({ ok: true } & T) | { ok: false; error: string };

export function checkTokenShape(raw: unknown): Checked<{ token: string }> {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!token) return { ok: false, error: 'Paste the token from GitHub first.' };
  if (/^ghp_/.test(token)) {
    return { ok: false, error: 'That is a classic token, and GitHub Copilot does not take those. Create a fine-grained token with the Copilot Requests permission.' };
  }
  // Fine-grained tokens (github_pat_…) and GitHub sign-in tokens (gho_…, ghu_…) work with the Copilot CLI.
  if (!/^(github_pat_[A-Za-z0-9_]{30,}|gh[ou]_[A-Za-z0-9]{30,})$/.test(token)) {
    return { ok: false, error: 'That does not look like a GitHub token. Copy the whole token. It starts with github_pat_.' };
  }
  return { ok: true, token };
}

type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** Asks GitHub whose token it is. Only api.github.com sees the token. */
export async function whoIs(token: string, fetcher: Fetch = fetch as unknown as Fetch): Promise<Checked<{ login: string }>> {
  let res: Awaited<ReturnType<Fetch>>;
  try {
    res = await fetcher('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Super-Ultra' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { ok: false, error: 'Could not reach GitHub to check the token. Check the internet connection, then try again.' };
  }
  if (res.status === 401) {
    return { ok: false, error: 'GitHub did not accept this token. It may be cut short, expired or deleted. Create a new one and paste it again.' };
  }
  if (!res.ok) return { ok: false, error: `GitHub answered ${res.status} while checking the token. Try again in a minute.` };
  const body = await res.json().catch(() => null) as { login?: unknown } | null;
  const login = typeof body?.login === 'string' ? body.login : '';
  return login ? { ok: true, login } : { ok: false, error: 'GitHub accepted the token but did not say whose it is. Try again.' };
}
