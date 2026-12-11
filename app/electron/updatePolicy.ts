export const PUBLISHER_NAME = 'King Jones';

interface SemVer { core: [number, number, number]; pre: string[] }

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemVer(version: string): SemVer | null {
  const m = SEMVER.exec(version.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** Semver precedence (semver.org section 11): -1 when a < b, 0 when equal, 1 when a > b. */
export function compareVersions(a: string, b: string): number | null {
  const left = parseSemVer(a);
  const right = parseSemVer(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1;
  }
  // A release sorts above any pre-release of the same version.
  if (!left.pre.length && !right.pre.length) return 0;
  if (!left.pre.length) return 1;
  if (!right.pre.length) return -1;
  const len = Math.max(left.pre.length, right.pre.length);
  for (let i = 0; i < len; i += 1) {
    const x = left.pre[i];
    const y = right.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const dx = BigInt(x);
      const dy = BigInt(y);
      if (dx !== dy) return dx < dy ? -1 : 1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1; // numeric identifiers sort below alphanumeric ones
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** True when `next` is older than `current`, or either version cannot be compared. */
export function isDowngrade(current: string, next: string): boolean {
  const order = compareVersions(next, current);
  return order === null || order < 0;
}

/**
 * The signer's common name must be exactly "King Jones". A subject such as
 * "CN=Not King Jones Inc" or one that only mentions the name in another field does not pass.
 */
export function publisherIsKingJones(subject: string | null | undefined): boolean {
  if (typeof subject !== 'string') return false;
  for (const part of splitDistinguishedName(subject)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1).replace(/""/g, '"');
    if (key === 'CN') return value === PUBLISHER_NAME;
  }
  return false;
}

/** Splits "CN=a, O=\"b, c\", C=US" on commas outside quotes. */
function splitDistinguishedName(subject: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of subject) {
    if (ch === '"') quoted = !quoted;
    if (ch === ',' && !quoted) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  return parts;
}

export function acceptUpdate(input: {
  currentVersion: string;
  nextVersion: string;
  signingOn: boolean;
  publisherSubject: string | null;
}): { ok: true } | { ok: false; error: string } {
  if (isDowngrade(input.currentVersion, input.nextVersion)) {
    return { ok: false, error: 'Refusing to install an older version.' };
  }
  if (input.signingOn && !publisherIsKingJones(input.publisherSubject)) {
    return { ok: false, error: 'Refusing an update that is not signed by King Jones.' };
  }
  return { ok: true };
}

/** How often a running app looks for a new version again after the check at start. */
export const UPDATE_CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * True when a periodic tick should check for a new version: never while a check, a download or a ready update is
 * in hand, and at most once per UPDATE_CHECK_EVERY_MS. A last check in the future (the clock moved back) counts as due.
 */
export function dueForUpdateCheck(status: string, lastCheckedAt: string | null, now: number): boolean {
  if (status === 'checking' || status === 'available' || status === 'downloading' || status === 'downloaded') return false;
  if (!lastCheckedAt) return true;
  const last = Date.parse(lastCheckedAt);
  if (!Number.isFinite(last) || last > now) return true;
  return now - last >= UPDATE_CHECK_EVERY_MS;
}

/** Download progress as a whole percent from 0 to 100, or null when electron-updater gives no number. */
export function downloadPercent(percent: unknown): number | null {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return null;
  return Math.max(0, Math.min(100, Math.floor(percent)));
}

/**
 * One short line for an update failure. electron-updater's HttpError message carries the whole HTTP response
 * after the first line ("Headers: {...}", set-cookie included); none of that reaches Settings or the log.
 */
export function updateErrorText(error: unknown, source: string): string {
  const status = typeof error === 'object' && error !== null && 'statusCode' in error
    ? Number((error as { statusCode: unknown }).statusCode)
    : NaN;
  if (status === 404) return `No public release feed at ${source} yet.`;
  const raw = error instanceof Error ? error.message : String(error);
  // A repository with no published release yet: a state, not a fault.
  if (/No published versions on GitHub/i.test(raw)) return `No release is published at ${source} yet.`;
  const first = raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? 'Update check failed.';
  const line = Number.isFinite(status) && status > 0 && !first.startsWith(String(status)) ? `${status} ${first}` : first;
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}
