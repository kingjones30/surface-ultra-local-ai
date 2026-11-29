// Pure readers for nvidia-smi CSV, the router /models list, and the AI services /health body.
// A missing reading stays null. Nothing here fills in a number.

export interface GpuReading {
  name: string | null;
  driver: string | null;
  utilization: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  temperatureC: number | null;
  powerW: number | null;
  /** Set when the whole query failed. Field notes explain a single missing reading. */
  unavailable: string | null;
  notes: {
    utilization?: string;
    memory?: string;
    temperature?: string;
    power?: string;
    name?: string;
    driver?: string;
  };
}

export interface RouterLoading {
  id: string;
  /** 0–100 when /models included a progress number. Null when the router did not say. */
  percent: number | null;
  stage: string | null;
}

export interface RouterView {
  reachable: boolean;
  healthy: boolean;
  error: string | null;
  loaded: { id: string; state: 'loaded' | 'sleeping' }[];
  loading: RouterLoading | null;
}

export interface ServicesView {
  running: boolean;
  error: string | null;
  npuReady: boolean | null;
  npuError: string | null;
  loaded: string[];
}

export interface MonitorSample {
  at: number;
  gpu: GpuReading;
  router: RouterView & { memoryBytes: number | null; memoryReason: string | null };
  services: ServicesView;
  disk: {
    freeBytes: number | null;
    freeReason: string | null;
    folderBytes: number | null;
    folderReason: string | null;
  };
}

const NA = /^(?:\[?\s*n\/?a\s*\]?|\[?\s*not supported\s*\]?|\[?\s*insufficient permissions\s*\]?|\[?\s*unknown error\s*\]?)$/i;

export function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; }
        else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function isNaToken(text: string): boolean {
  return text.length === 0 || NA.test(text);
}

/** nvidia-smi numbers are plain or have a unit suffix. Grouping commas are thousands. */
export function parseMetric(raw: string): number | null {
  const text = raw.trim();
  if (isNaToken(text)) return null;
  const stripped = text.replace(/%/g, '').replace(/\b(mib|gib|mb|gb|w|c)\b/gi, '').replace(/°/g, '').trim();
  if (isNaToken(stripped)) return null;
  const grouped = stripped.match(/^(\d{1,3}(?:,\d{3})+)(\.\d+)?$/);
  const normalized = grouped ? `${grouped[1].replace(/,/g, '')}${grouped[2] ?? ''}` : stripped.replace(',', '.');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function metricNote(raw: string, label: string): string {
  const text = raw.trim();
  if (isNaToken(text)) return `nvidia-smi did not report ${label}.`;
  return `nvidia-smi returned "${text}" for ${label}, which is not a number.`;
}

const FIELD_KEY = {
  'utilization.gpu': 'utilization',
  'memory.used': 'memoryUsedMiB',
  'memory.total': 'memoryTotalMiB',
  'temperature.gpu': 'temperatureC',
  'power.draw': 'powerW',
  name: 'name',
  driver_version: 'driver',
} as const;

type FieldName = keyof typeof FIELD_KEY;

function emptyGpu(unavailable: string | null): GpuReading {
  return {
    name: null, driver: null, utilization: null, memoryUsedMiB: null, memoryTotalMiB: null,
    temperatureC: null, powerW: null, unavailable, notes: {},
  };
}

/** First CSV row wins. `fields` is the --query-gpu list, in order. */
export function parseNvidiaSmiCsv(text: string, fields: readonly string[]): GpuReading {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const data = lines.find((line) => line.includes(',') && !line.toLowerCase().startsWith('failed') && !fields.every((field, index) => splitCsv(line)[index]?.toLowerCase() === field.toLowerCase()));
  if (!data) {
    const reason = lines.find((line) => !line.toLowerCase().startsWith('failed')) ?? lines[0];
    return emptyGpu(reason ? reason : 'nvidia-smi returned nothing.');
  }
  const parts = splitCsv(data);
  const reading = emptyGpu(null);
  const notes = reading.notes;
  fields.forEach((field, index) => {
    const key = FIELD_KEY[field as FieldName];
    if (!key) return;
    const raw = parts[index] ?? '';
    if (key === 'name' || key === 'driver') {
      if (isNaToken(raw)) notes[key] = `nvidia-smi did not report ${key === 'name' ? 'a graphics card name' : 'a driver version'}.`;
      else reading[key] = raw;
      return;
    }
    const value = parseMetric(raw);
    if (value === null) {
      const label = key === 'utilization' ? 'utilization' : key === 'memoryUsedMiB' ? 'memory used' : key === 'memoryTotalMiB' ? 'memory total' : key === 'temperatureC' ? 'temperature' : 'power';
      const noteKey = key === 'memoryUsedMiB' || key === 'memoryTotalMiB' ? 'memory' : key === 'temperatureC' ? 'temperature' : key === 'powerW' ? 'power' : 'utilization';
      const note = metricNote(raw, label);
      notes[noteKey] = notes[noteKey] ? `${notes[noteKey]} ${note}` : note;
      return;
    }
    reading[key] = value;
  });
  if (parts.length < fields.length) {
    reading.unavailable = null;
  }
  return reading;
}

/** llama.cpp uses 0–1. A number already above 1 and at most 100 is a percent. Anything else is not progress. */
export function progressPercent(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  if (n >= 0 && n <= 1) return Math.round(n * 100);
  if (n > 1 && n <= 100) return Math.round(n);
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function loadProgress(status: unknown): { percent: number | null; stage: string | null } {
  if (!isRecord(status)) return { percent: null, stage: null };
  const progress = status.progress;
  if (typeof progress === 'number' || typeof progress === 'string') {
    return { percent: progressPercent(progress), stage: null };
  }
  if (!isRecord(progress)) return { percent: null, stage: null };
  const stage = typeof progress.current === 'string' && progress.current.trim() ? progress.current : null;
  if ('value' in progress) {
    const percent = progressPercent(progress.value);
    if (percent !== null || progress.value !== undefined) return { percent, stage };
  }
  if (typeof progress.done === 'number' && typeof progress.total === 'number' && progress.total > 0) {
    return { percent: progressPercent(progress.done / progress.total), stage };
  }
  let done = 0;
  let total = 0;
  let files = 0;
  for (const entry of Object.values(progress)) {
    if (!isRecord(entry) || typeof entry.done !== 'number' || typeof entry.total !== 'number') continue;
    if (entry.total <= 0) return { percent: null, stage };
    done += entry.done;
    total += entry.total;
    files += 1;
  }
  if (files === 0 || total <= 0) return { percent: null, stage };
  return { percent: progressPercent(done / total), stage };
}

function modelStatus(entry: unknown): Record<string, unknown> | null {
  if (!isRecord(entry) || !isRecord(entry.status)) return null;
  return entry.status;
}

export function parseRouterModels(body: unknown, healthOk: boolean): RouterView {
  const data = isRecord(body) && Array.isArray(body.data) ? body.data : null;
  if (!data) {
    return { reachable: healthOk, healthy: healthOk, error: healthOk ? 'The router /models list was not a model list.' : null, loaded: [], loading: null };
  }
  const loaded: RouterView['loaded'] = [];
  let loading: RouterLoading | null = null;
  for (const entry of data) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) continue;
    const status = modelStatus(entry);
    const value = typeof status?.value === 'string' ? status.value : '';
    if (value === 'loaded' || value === 'sleeping') loaded.push({ id: entry.id, state: value });
    if (value === 'loading' && !loading) {
      const progress = loadProgress(status);
      loading = { id: entry.id, percent: progress.percent, stage: progress.stage };
    }
  }
  return { reachable: true, healthy: healthOk, error: null, loaded, loading };
}

function pushLoaded(names: string[], name: unknown): void {
  if (typeof name !== 'string' || !name.trim()) return;
  if (!names.includes(name)) names.push(name);
}

/** Names that /health says are actually in memory. Compiled-but-idle models stay off the list. */
export function parseServicesHealth(body: unknown): { npuReady: boolean | null; npuError: string | null; loaded: string[] } {
  if (!isRecord(body)) return { npuReady: null, npuError: null, loaded: [] };
  const npu = isRecord(body.npu) ? body.npu : null;
  const npuReady = typeof npu?.ready === 'boolean' ? npu.ready : null;
  const npuError = typeof npu?.error === 'string' && npu.error.trim() ? npu.error : null;
  const loaded: string[] = [];
  const cpu = body.cpu_models_loaded;
  if (isRecord(cpu)) {
    for (const [name, on] of Object.entries(cpu)) if (on === true) pushLoaded(loaded, name);
  }
  const speech = npu && isRecord(npu.speech) ? npu.speech : null;
  if (speech) {
    for (const [name, info] of Object.entries(speech)) {
      if (isRecord(info) && info.loaded === true) pushLoaded(loaded, name);
    }
  }
  const models = npu && isRecord(npu.models) ? npu.models : null;
  if (models) {
    for (const group of Object.values(models)) {
      if (!isRecord(group)) continue;
      for (const [name, info] of Object.entries(group)) {
        if (isRecord(info) && Array.isArray(info.loaded_buckets) && info.loaded_buckets.length > 0) pushLoaded(loaded, name);
      }
    }
  }
  return { npuReady, npuError, loaded };
}

export interface ProcRow { pid: number; parent: number; bytes: number; name?: string }

/** Working set of a pid plus the processes it started. Null when that pid is not in the table. */
/** Lines from a query of one saved router pid: ROOT|name|bytes and CHILD|pid|name|bytes. */
export function parseRouterMemory(text: string): { bytes: number | null; reason: string | null } {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length || lines.some((line) => line === 'MISSING')) {
    return { bytes: null, reason: 'The saved router process is not running.' };
  }
  const root = lines.find((line) => line.startsWith('ROOT|'));
  if (!root) return { bytes: null, reason: 'The router process memory could not be read.' };
  const parts = root.split('|');
  const name = (parts[1] ?? '').toLowerCase();
  if (name !== 'llama-server') return { bytes: null, reason: 'The saved process id is running, but it is not the model router.' };
  const rootBytes = Number(parts[2]);
  if (!Number.isFinite(rootBytes) || rootBytes < 0) return { bytes: null, reason: 'The router process memory could not be read.' };
  let total = rootBytes;
  for (const line of lines) {
    if (!line.startsWith('CHILD|')) continue;
    const bytes = Number(line.split('|')[3]);
    if (!Number.isFinite(bytes) || bytes < 0) return { bytes: null, reason: 'A program started by the router did not report its memory.' };
    total += bytes;
  }
  return { bytes: total, reason: null };
}

export function sumProcessTree(rows: ProcRow[], root: number): number | null {
  if (!rows.some((row) => row.pid === root)) return null;
  const seen = new Set<number>();
  const walk = (pid: number): number => {
    if (seen.has(pid)) return 0;
    seen.add(pid);
    const self = rows.find((row) => row.pid === pid);
    const bytes = self && Number.isFinite(self.bytes) && self.bytes >= 0 ? self.bytes : 0;
    const kids = rows.filter((row) => row.parent === pid && row.pid !== pid);
    return bytes + kids.reduce((sum, kid) => sum + walk(kid.pid), 0);
  };
  return walk(root);
}
