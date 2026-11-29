/** Prefer a downloaded model the router has already loaded. */
export function pickChatModel(downloadedIds: string[], loadedIds: string[]): string | null {
  if (!downloadedIds.length) return null;
  return loadedIds.find((id) => downloadedIds.includes(id)) ?? downloadedIds[0];
}
