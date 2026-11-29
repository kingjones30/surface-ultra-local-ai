/** True when the page policy allows the renderer to call the router on this port.
 *  No policy means the browser is not restricting connect-src.
 */
export function cspAllowsLoopback(policy: string | null | undefined, port: number): boolean {
  if (policy == null || policy.trim() === '') return true;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const directives = parseDirectives(policy);
  const list = directives['connect-src'] ?? directives['default-src'];
  if (!list || list.length === 0) return true;
  return list.some((source) => sourceAllowsLoopback(source, port));
}

export function metaContentSecurityPolicy(): string | null {
  if (typeof document === 'undefined') return null;
  const metas = document.querySelectorAll('meta[http-equiv]');
  for (const meta of metas) {
    if (meta.getAttribute('http-equiv')?.toLowerCase() === 'content-security-policy') {
      return meta.getAttribute('content');
    }
  }
  return null;
}

function parseDirectives(policy: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    out[tokens[0].toLowerCase()] = tokens.slice(1);
  }
  return out;
}

function sourceAllowsLoopback(source: string, port: number): boolean {
  const token = source.trim().toLowerCase();
  if (token === '*' || token === 'http:' || token === 'http://*') return true;
  if (token === 'http://127.0.0.1:*') return true;
  const match = /^http:\/\/127\.0\.0\.1(?::(\d+))?$/.exec(token);
  if (!match) return false;
  if (!match[1]) return false;
  return Number(match[1]) === port;
}
