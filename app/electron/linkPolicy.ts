/** https hosts the window may hand to the system browser. Anything else is denied. */
export const EXTERNAL_HOSTS = [
  'github.com',
  'www.github.com',
  'huggingface.co',
  'www.huggingface.co',
  'developer.nvidia.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
] as const;

const HOSTS = new Set<string>(EXTERNAL_HOSTS);

/** Window opens never stay in the app. Allow-listed https URLs are opened outside. */
export function externalOpenAllowed(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;
  return HOSTS.has(parsed.hostname.toLowerCase());
}

const BLOCKED_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\[::1\])$/i;

/** A link the user confirmed. http(s) only, no local or file targets. */
export function safeHttpUrl(value: string): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\0\\]/.test(value)) return null;
  let parsed: URL;
  try { parsed = new URL(value); } catch { return null; }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || BLOCKED_HOST.test(host) || host.endsWith('.local') || host.endsWith('.localhost')) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return null;
  if (!host.includes('.')) return null;
  return parsed.toString();
}
