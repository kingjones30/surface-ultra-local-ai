const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Syntax that must never be a models path, a document path, or a script path. No Node APIs. */
export function pathRejected(value: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return 'empty';
  if (value.length > 4096 || /[\0\r\n]/.test(value)) return 'control';
  const trimmed = value.trim();
  if (/^\\\\\?\\/i.test(trimmed) || /^\\\\\.\\/i.test(trimmed)) return 'device-ns';
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return 'unc';
  const withoutDrive = trimmed.replace(/^[A-Za-z]:/, '');
  if (withoutDrive.includes(':')) return 'ads';
  const parts = trimmed.split(/[\\/]+/);
  for (const part of parts) {
    if (DEVICE.test(part)) return 'device';
  }
  return null;
}

export function isDeviceName(part: string): boolean {
  return DEVICE.test(part);
}
