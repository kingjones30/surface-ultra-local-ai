export const SUPERTONIC_MODEL = 'supertonic-3';

export function voicesPath(): string {
  return `/v1/audio/voices?model=${encodeURIComponent(SUPERTONIC_MODEL)}`;
}

export function loopbackVoices(port: number): { hostname: '127.0.0.1'; port: number; path: string } {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The services port is not valid.');
  return { hostname: '127.0.0.1', port, path: voicesPath() };
}
