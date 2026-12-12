import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import {
  parseNvidiaSmiCsv, parseRouterMemory, parseRouterModels, parseServicesHealth,
  type GpuReading, type MonitorSample, type RouterView, type ServicesView,
} from './parse';
import { runCaptured } from './proc';

export const prefixes = ['monitor'] as const;

const GPU_FIELDS = ['utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw', 'name', 'driver_version'];

function httpGetJson(urlStr: string, timeoutMs: number): Promise<{ status: number; json: unknown } | { error: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { status: number; json: unknown } | { error: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const url = new URL(urlStr);
      if (url.hostname !== '127.0.0.1') { done({ error: 'Only this PC is queried.' }); return; }
      const req = http.get({ hostname: '127.0.0.1', port: url.port, path: url.pathname + url.search, timeout: timeoutMs }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try { done({ status: res.statusCode ?? 0, json: JSON.parse(body) as unknown }); }
          catch { done({ error: `The answer from port ${url.port} was not JSON.` }); }
        });
      });
      req.on('timeout', () => { req.destroy(); done({ error: 'No answer in time.' }); });
      req.on('error', (err) => done({ error: err.message }));
    } catch (err) {
      done({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

async function directoryBytes(dir: string): Promise<{ bytes: number | null; reason: string | null }> {
  let rootStat: fs.Stats;
  try { rootStat = await fs.promises.lstat(dir); }
  catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { bytes: null, reason: 'The models folder is not there yet.' };
    return { bytes: null, reason: 'The models folder could not be read.' };
  }
  if (!rootStat.isDirectory()) return { bytes: null, reason: 'The models path is not a folder.' };
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop() as string;
    let names: string[];
    try { names = await fs.promises.readdir(current); }
    catch { return { bytes: null, reason: 'A folder inside the models folder could not be listed.' }; }
    for (const name of names) {
      const full = path.join(current, name);
      let st: fs.Stats;
      try { st = await fs.promises.lstat(full); }
      catch { return { bytes: null, reason: 'A file in the models folder could not be measured.' }; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(full);
      else if (st.isFile()) total += st.size;
    }
  }
  return { bytes: total, reason: null };
}

async function readGpu(): Promise<GpuReading> {
  const result = await runCaptured('nvidia-smi', [`--query-gpu=${GPU_FIELDS.join(',')}`, '--format=csv,noheader,nounits'], 8000);
  if (result.error && /ENOENT/i.test(result.error) && !result.stdout.trim()) {
    const missing = parseNvidiaSmiCsv('', GPU_FIELDS);
    missing.unavailable = 'nvidia-smi is not on PATH, so the graphics card could not be read.';
    return missing;
  }
  const text = result.stdout.trim() ? result.stdout : `${result.stderr}\n${result.error ?? ''}`.trim();
  const reading = parseNvidiaSmiCsv(text, GPU_FIELDS);
  if (!text) reading.unavailable = result.error || 'nvidia-smi returned nothing.';
  return reading;
}

function routerMemoryScript(pid: number): string {
  return [
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    'if (-not $p) { Write-Output "MISSING"; exit 0 }',
    'Write-Output ("ROOT|{0}|{1}" -f $p.ProcessName, [int64]$p.WorkingSet64)',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { Write-Output ("CHILD|{0}|{1}|{2}" -f $_.ProcessId, $_.Name, $_.WorkingSetSize) }`,
  ].join('; ');
}

export async function routerMemory(repoRoot: string): Promise<{ bytes: number | null; reason: string | null }> {
  const pidFile = path.join(repoRoot, 'config', 'router.pid');
  let raw: string;
  try { raw = fs.readFileSync(pidFile, 'utf8').trim(); }
  catch { return { bytes: null, reason: 'The router did not record a process id.' }; }
  if (!/^\d+$/.test(raw)) return { bytes: null, reason: 'The saved router process id is not a number.' };
  const result = await runCaptured('powershell.exe', ['-NoProfile', '-Command', routerMemoryScript(Number(raw))], 8000);
  if (result.error && !result.stdout.trim()) return { bytes: null, reason: 'The router process memory could not be read.' };
  return parseRouterMemory(result.stdout);
}

async function sample(ctx: Host): Promise<MonitorSample> {
  const settings = ctx.loadSettings();
  const base = `http://127.0.0.1:${settings.routerPort}`;
  const [gpu, health, models, memory, servicesHealth, folder] = await Promise.all([
    readGpu(),
    httpGetJson(`${base}/health`, 4000),
    httpGetJson(`${base}/models`, 4000),
    routerMemory(ctx.repoRoot()),
    ctx.servicesHealth().catch((err: unknown) => ({ running: false, error: err instanceof Error ? err.message : String(err), raw: null })),
    directoryBytes(settings.modelsDir),
  ]);

  let freeBytes: number | null = null;
  let freeReason: string | null = null;
  try {
    if (!settings.modelsDir) throw new Error('empty');
    const st = await fs.promises.statfs(path.parse(settings.modelsDir).root);
    const bytes = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(bytes) || bytes < 0) freeReason = 'Free space on the models drive could not be read.';
    else freeBytes = bytes;
  } catch {
    freeReason = settings.modelsDir ? 'Free space on the models drive could not be read.' : 'The models folder is not set.';
  }

  const healthy = !('error' in health) && health.status === 200 && typeof health.json === 'object' && health.json !== null && (health.json as { status?: string }).status === 'ok';
  let router: RouterView;
  if ('error' in models && 'error' in health) {
    router = { reachable: false, healthy: false, error: health.error, loaded: [], loading: null };
  } else if ('error' in models) {
    router = { reachable: healthy, healthy, error: models.error, loaded: [], loading: null };
  } else {
    router = parseRouterModels(models.json, healthy);
    if (!healthy && !router.error) router = { ...router, healthy: false, error: 'error' in health ? health.error : 'The router health check did not answer ok.' };
  }

  const svc = servicesHealth as { running?: boolean; error?: string; raw?: unknown };
  let services: ServicesView;
  if (!svc.running) {
    services = { running: false, error: svc.error || 'Voice and search is not running.', npuReady: null, npuError: null, loaded: [] };
  } else {
    const parsed = parseServicesHealth(svc.raw);
    services = { running: true, error: null, npuReady: parsed.npuReady, npuError: parsed.npuError, loaded: parsed.loaded };
  }

  return {
    at: Date.now(),
    gpu,
    router: { ...router, memoryBytes: memory.bytes, memoryReason: memory.reason },
    services,
    disk: { freeBytes, freeReason, folderBytes: folder.bytes, folderReason: folder.reason },
  };
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('monitor:sample', () => sample(ctx));
}
