import { describe, expect, it, beforeEach } from 'vitest';
import {
  loadProgress, parseMetric, parseNvidiaSmiCsv, parseRouterMemory, parseRouterModels, parseServicesHealth, progressPercent, splitCsv, sumProcessTree,
} from '../electron/features/monitor/parse';
import { MONITOR_WINDOW_MS, numericSeries, remember, resetHistory, trimWindow, type GpuSample } from '../src/features/monitor/history';

const FIELDS = ['utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw', 'name', 'driver_version'];

describe('nvidia-smi CSV', () => {
  it('keeps quoted names that contain commas and reads the first GPU only', () => {
    const text = [
      '"NVIDIA GB10, Super", 580.88, 12, 1024, 16384, 41, 38.5',
      'Other, 1.0, 1, 2, 3, 4, 5',
    ].join('\n');
    const parts = splitCsv('"NVIDIA GB10, Super", 580.88');
    expect(parts).toEqual(['NVIDIA GB10, Super', '580.88']);
    const reading = parseNvidiaSmiCsv(text, ['name', 'driver_version', 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw']);
    expect(reading.name).toBe('NVIDIA GB10, Super');
    expect(reading.driver).toBe('580.88');
    expect(reading.utilization).toBe(12);
    expect(reading.memoryUsedMiB).toBe(1024);
    expect(reading.memoryTotalMiB).toBe(16384);
    expect(reading.temperatureC).toBe(41);
    expect(reading.powerW).toBe(38.5);
    expect(reading.unavailable).toBeNull();
  });

  it('leaves N/A and unsupported fields empty and says why', () => {
    const text = '7, [N/A], [Not Supported], N/A, [Insufficient Permissions], Card, 555.99\n';
    const reading = parseNvidiaSmiCsv(text, FIELDS);
    expect(reading.utilization).toBe(7);
    expect(reading.memoryUsedMiB).toBeNull();
    expect(reading.memoryTotalMiB).toBeNull();
    expect(reading.temperatureC).toBeNull();
    expect(reading.powerW).toBeNull();
    expect(reading.notes.memory).toMatch(/memory used/);
    expect(reading.notes.memory).toMatch(/memory total/);
    expect(reading.notes.temperature).toMatch(/temperature/);
    expect(reading.notes.power).toMatch(/power/);
    expect(reading.name).toBe('Card');
    expect(reading.driver).toBe('555.99');
    expect(parseMetric('[N/A]')).toBeNull();
    expect(parseMetric('1,024')).toBe(1024);
    expect(parseMetric('12,5')).toBe(12.5);
  });

  it('does not invent a reading from an empty or failed query', () => {
    expect(parseNvidiaSmiCsv('', FIELDS).unavailable).toBe('nvidia-smi returned nothing.');
    expect(parseNvidiaSmiCsv('Failed to initialize NVML', FIELDS).unavailable).toMatch(/Failed to initialize/);
    const header = parseNvidiaSmiCsv(`${FIELDS.join(', ')}\n3, 10, 20, 30, 40, Card, 1`, FIELDS);
    expect(header.utilization).toBe(3);
  });
});

describe('router and services readers', () => {
  it('treats 0–1 as a fraction and 2–100 as a percent', () => {
    expect(progressPercent(0)).toBe(0);
    expect(progressPercent(0.5)).toBe(50);
    expect(progressPercent(1)).toBe(100);
    expect(progressPercent(50)).toBe(50);
    expect(progressPercent(101)).toBeNull();
    expect(progressPercent('nope')).toBeNull();
    expect(loadProgress({ progress: { value: 0.5, current: 'weights' } })).toEqual({ percent: 50, stage: 'weights' });
    expect(loadProgress({ progress: { done: 1, total: 4 } })).toEqual({ percent: 25, stage: null });
    expect(loadProgress({ progress: { value: 'nope' } })).toEqual({ percent: null, stage: null });
  });

  it('lists loaded and sleeping models and one loading model without a fake percent', () => {
    const view = parseRouterModels({
      data: [
        { id: 'gemma', status: { value: 'loaded' } },
        { id: 'muse', status: { value: 'sleeping' } },
        { id: 'qwen', status: { value: 'loading' } },
        { id: 'skip', status: { value: 'unloaded' } },
      ],
    }, true);
    expect(view.loaded).toEqual([{ id: 'gemma', state: 'loaded' }, { id: 'muse', state: 'sleeping' }]);
    expect(view.loading).toEqual({ id: 'qwen', percent: null, stage: null });
    expect(view.healthy).toBe(true);
    expect(parseRouterModels({ nope: true }, false).reachable).toBe(false);
  });

  it('reads NPU ready and only the models that are actually loaded', () => {
    const parsed = parseServicesHealth({
      npu: {
        ready: false,
        error: 'not warmed',
        speech: { whisper: { loaded: true }, idle: { loaded: false } },
        models: { embed: { bge: { loaded_buckets: ['a'] }, cold: { loaded_buckets: [] } } },
      },
      cpu_models_loaded: { rerank: true, other: false },
    });
    expect(parsed.npuReady).toBe(false);
    expect(parsed.npuError).toBe('not warmed');
    expect(parsed.loaded).toEqual(['rerank', 'whisper', 'bge']);
    expect(parseServicesHealth(null)).toEqual({ npuReady: null, npuError: null, loaded: [] });
  });

  it('sums router memory only when the saved pid is llama-server', () => {
    expect(parseRouterMemory('MISSING')).toEqual({ bytes: null, reason: 'The saved router process is not running.' });
    expect(parseRouterMemory('ROOT|notepad|100')).toEqual({ bytes: null, reason: 'The saved process id is running, but it is not the model router.' });
    expect(parseRouterMemory('ROOT|llama-server|1000\nCHILD|9|helper|250\n')).toEqual({ bytes: 1250, reason: null });
    expect(parseRouterMemory('ROOT|llama-server|1000\nCHILD|9|helper|nope\n').reason).toMatch(/did not report/);
    expect(sumProcessTree([{ pid: 2, parent: 1, bytes: 10 }, { pid: 3, parent: 2, bytes: 5 }], 2)).toBe(15);
    expect(sumProcessTree([{ pid: 2, parent: 1, bytes: 10 }], 9)).toBeNull();
  });
});

describe('monitor history', () => {
  beforeEach(() => resetHistory());

  it('keeps five minutes and drops nulls from a sparkline series', () => {
    const now = 1_000_000;
    const old: GpuSample = { at: now - MONITOR_WINDOW_MS - 1, utilization: 1, memoryUsedMiB: 1, temperatureC: 1, powerW: 1 };
    const edge: GpuSample = { at: now - MONITOR_WINDOW_MS, utilization: 9, memoryUsedMiB: null, temperatureC: 40, powerW: 0 };
    const fresh: GpuSample = { at: now, utilization: null, memoryUsedMiB: 20, temperatureC: 41, powerW: null };
    expect(trimWindow([old, edge, fresh], now).map((sample) => sample.at)).toEqual([edge.at, fresh.at]);
    const kept = remember(old, now);
    expect(kept).toEqual([]);
    remember(edge, now);
    const series = remember(fresh, now);
    expect(series).toHaveLength(2);
    expect(numericSeries(series, 'utilization')).toEqual([9]);
    expect(numericSeries(series, 'memoryUsedMiB')).toEqual([20]);
    expect(numericSeries(series, 'powerW')).toEqual([0]);
  });
});
