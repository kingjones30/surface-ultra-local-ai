// Five-minute sample window for the monitor sparklines. Samples exist only while the page is visible.

export const MONITOR_WINDOW_MS = 5 * 60 * 1000;

export interface GpuSample {
  at: number;
  utilization: number | null;
  memoryUsedMiB: number | null;
  temperatureC: number | null;
  powerW: number | null;
}

export function trimWindow(samples: GpuSample[], now: number, windowMs = MONITOR_WINDOW_MS): GpuSample[] {
  return samples.filter((sample) => Number.isFinite(sample.at) && sample.at <= now && now - sample.at <= windowMs);
}

let memory: GpuSample[] = [];

export function resetHistory(): void {
  memory = [];
}

export function remember(sample: GpuSample, now = sample.at): GpuSample[] {
  memory = trimWindow([...memory, sample], now);
  return memory;
}

export function remembered(now = Date.now()): GpuSample[] {
  memory = trimWindow(memory, now);
  return memory;
}

export function numericSeries(samples: GpuSample[], key: keyof Omit<GpuSample, 'at'>): number[] {
  const out: number[] = [];
  for (const sample of samples) {
    const value = sample[key];
    if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
  }
  return out;
}
