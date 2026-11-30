import * as path from 'path';
export { EXTERNAL_HOSTS, externalOpenAllowed, safeHttpUrl } from './linkPolicy';

export interface NavOptions {
  packaged: boolean;
  /** Directory that contains the packaged page. Ignored while unpackaged. */
  appRoot?: string;
}

function filePath(url: URL): string {
  let pathname = decodeURIComponent(url.pathname);
  if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1);
  return pathname;
}

export function insideRoot(root: string, candidate: string): boolean {
  const base = path.resolve(root);
  const full = path.resolve(candidate);
  const rel = path.relative(base, full);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Top-level navigation stays on the app page. Dev may use only the Vite origin. */
export function navigationAllowed(url: string, opts: NavOptions): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (!opts.packaged) {
    return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port === '5173';
  }
  if (parsed.protocol !== 'file:' || !opts.appRoot) return false;
  return insideRoot(opts.appRoot, filePath(parsed));
}

export function isAppOrigin(url: string, opts: NavOptions): boolean {
  return navigationAllowed(url, opts);
}

export function permissionGranted(
  permission: string,
  details: { requestingUrl?: string; mediaTypes?: string[]; mediaType?: string },
  opts: NavOptions,
): boolean {
  const url = details.requestingUrl ?? '';
  if (!isAppOrigin(url, opts)) return false;
  if (permission !== 'media') return false;
  const types = details.mediaTypes ?? (details.mediaType ? [details.mediaType] : []);
  return types.length > 0 && types.every((type) => type === 'audio');
}
