/**
 * Only the app's own top-level page may call the main process. A page that is not the app (a dropped
 * HTML file, a link that slipped past the navigation guard) or a frame inside the app gets nothing,
 * even though the preload bridge would be present in it.
 */
export type SenderUrlCheck = (url: string) => boolean;

interface FrameLike { url?: unknown; parent?: unknown }

export function senderAllowed(event: unknown, check: SenderUrlCheck): boolean {
  if (!event || typeof event !== 'object') return false;
  const frame = (event as { senderFrame?: FrameLike | null }).senderFrame;
  if (!frame || typeof frame !== 'object') return false;
  if (frame.parent) return false;
  if (typeof frame.url !== 'string' || !frame.url) return false;
  return check(frame.url);
}

export const SENDER_REFUSED = 'Refused: this request did not come from the Super Ultra window.';
