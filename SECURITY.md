# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue for a security problem.

Include what you found, how to reproduce it, and which version of the app (Settings → Updates shows it) or which
script you used. You will get an answer, and a fix for a confirmed problem ships in the next nightly and weekly build.

## Supported versions

Only the newest stable (weekly) release and the newest nightly get security fixes.

## How the project is protected

- [docs/security.md](docs/security.md) covers what runs on your PC, what listens on the network (only `127.0.0.1`),
  what is stored, and every finding of the security reviews.
- [docs/build-with-copilot.md](docs/build-with-copilot.md#security-review) covers Copilot Build Mode: the Microsoft
  MXC container, the token-protected tool broker and the tool limits.
- [app/SECURITY.md](app/SECURITY.md) covers the desktop app: window sandbox, content security policy, what the app
  may open and download, and update checks.
- Release builds run on GitHub-hosted runners with actions pinned to commit SHAs. The build job has a read-only
  token; only a separate publish job that runs no project code can create a release. Signing credentials are only
  present in the step that signs.
