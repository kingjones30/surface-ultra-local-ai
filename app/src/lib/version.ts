// Version and channel naming shared by the app and (by convention) the workflows.
// Workflows use the same shapes: nightly tags `nightly-<yyyymmdd>`, stable tags
// `v<version>`, engine tags `engine-<llama build>`.

export type UpdateChannel = 'stable' | 'nightly';

/** electron-builder / electron-updater channel file name for each channel. */
export function channelFileName(channel: UpdateChannel): string {
  return channel === 'nightly' ? 'nightly' : 'latest';
}

export function formatYyyymmdd(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function stripV(version: string): string {
  return version.trim().replace(/^v/i, '');
}

function assertBaseVersion(version: string): string {
  const base = stripV(version);
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(base)) {
    throw new Error(`Invalid base version: ${version}`);
  }
  return base;
}

/** `<package version>-nightly.<yyyymmdd>` used by the nightly workflow. */
export function nightlyVersion(baseVersion: string, date: Date): string {
  return `${assertBaseVersion(baseVersion)}-nightly.${formatYyyymmdd(date)}`;
}

export function nightlyTag(date: Date): string {
  return `nightly-${formatYyyymmdd(date)}`;
}

export function stableTag(version: string): string {
  return `v${assertBaseVersion(version)}`;
}

export function engineTag(llamaBuild: string | number): string {
  const build = String(llamaBuild).trim();
  if (!/^\d+$/.test(build)) throw new Error(`Invalid llama build: ${llamaBuild}`);
  return `engine-${build}`;
}

/** Bump the patch component, dropping any pre-release suffix. */
export function bumpPatch(version: string): string {
  const base = assertBaseVersion(version).split('-')[0];
  const parts = base.split('.').map(Number);
  parts[2] += 1;
  return parts.join('.');
}

const NIGHTLY_VERSION_RE = /^(\d+\.\d+\.\d+)-nightly\.(\d{8})$/;
const STABLE_VERSION_RE = /^(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?$/;

export function parseAppVersion(version: string): { base: string; channel: UpdateChannel; date: string | null } {
  const v = stripV(version);
  const nightly = NIGHTLY_VERSION_RE.exec(v);
  if (nightly) return { base: nightly[1], channel: 'nightly', date: nightly[2] };
  if (STABLE_VERSION_RE.test(v)) return { base: v.split('-')[0], channel: 'stable', date: null };
  throw new Error(`Invalid app version: ${version}`);
}
