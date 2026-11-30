import os from 'node:os';

const SECRET_NAME = /token|secret|password|passwd|authorization|api[-_]?key|proxy/i;

/**
 * Tool text the agent can see. Profile paths and secret-shaped environment values
 * are replaced. Values shorter than 12 characters are left, so ordinary numbers stay.
 */
export function redactToolOutput(text: string): string {
  let out = text;
  const homes = new Set<string>();
  const home = os.homedir();
  if (home.length >= 3) homes.add(home);
  const profile = process.env.USERPROFILE;
  if (profile && profile.length >= 3) homes.add(profile);
  for (const item of homes) {
    out = out.split(item).join('%USERPROFILE%');
    const slashed = item.replaceAll('\\', '/');
    if (slashed !== item) out = out.split(slashed).join('%USERPROFILE%');
  }
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer <redacted>');
  out = out.replace(/\b(token|password|secret|api[_-]?key)\b\s*[:=]\s*\S+/gi, '$1=<redacted>');
  for (const [key, value] of Object.entries(process.env)) {
    if (!value || value.length < 12 || !SECRET_NAME.test(key)) continue;
    out = out.split(value).join('<redacted>');
  }
  return out;
}
