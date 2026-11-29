/** Document policy for the window. Loopback is not in connect-src: the main process calls local services. */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
].join('; ');

export function cspBlocksLoopback(policy: string): boolean {
  return policy.includes("connect-src 'self'") && !policy.includes('127.0.0.1');
}
