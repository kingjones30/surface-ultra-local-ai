/** Document policy for the packaged window. Loopback is not in connect-src: the main process calls local services. */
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

/** Vite's dev server. Never used when the app is packaged. */
export const DEV_ORIGIN = 'http://127.0.0.1:5173';
export const DEV_WS = 'ws://127.0.0.1:5173';

/** Unpackaged Electron loads Vite. This policy allows that origin and its websocket, and nothing else remote. */
export function devCsp(): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${DEV_ORIGIN}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${DEV_ORIGIN}`,
    `font-src 'self' data: ${DEV_ORIGIN}`,
    `connect-src 'self' ${DEV_ORIGIN} ${DEV_WS}`,
    "media-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
  ].join('; ');
}

export function cspFor(packaged: boolean): string {
  return packaged ? APP_CSP : devCsp();
}

export function cspBlocksLoopback(policy: string): boolean {
  return policy.includes("connect-src 'self'") && !policy.includes('127.0.0.1');
}
