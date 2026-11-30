const DOWNLOAD_HOST = /(^|\.)((huggingface\.co)|(hf\.co)|(githubusercontent\.com)|(github\.com))$/i;

/** https to GitHub or Hugging Face, or http loopback used by the download tests. */
export function downloadUrlAllowed(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1') return true;
  if (parsed.protocol !== 'https:') return false;
  return DOWNLOAD_HOST.test(parsed.hostname);
}

export function allowedRedirect(current: string, location: string): string | null {
  let next: string;
  try { next = new URL(location, current).toString(); } catch { return null; }
  return downloadUrlAllowed(next) ? next : null;
}
