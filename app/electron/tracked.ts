import { stopPid } from './features/monitor/proc';

const pids = new Map<string, number>();

export function rememberPid(key: string, pid: number | undefined): void {
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) pids.set(key, pid);
}

export function forgetPid(key: string, pid: number | undefined): void {
  if (pids.get(key) === pid) pids.delete(key);
}

export function trackedPid(key: string): number | undefined {
  return pids.get(key);
}

export function trackedPids(): number[] {
  return [...pids.values()];
}

/** Stop one tracked process tree by its pid. Never by image name. */
export function stopTracked(key: string): boolean {
  const pid = pids.get(key);
  if (!pid) return false;
  pids.delete(key);
  stopPid(pid);
  return true;
}

export function stopAllTracked(): void {
  for (const pid of pids.values()) stopPid(pid);
  pids.clear();
}
