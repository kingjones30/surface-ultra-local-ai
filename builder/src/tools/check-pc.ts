// Live PC check: NVIDIA GPU via nvidia-smi, OS architecture and memory via CIM, free disk via statfs.
import fs from 'node:fs';
import path from 'node:path';
import { loadSettings } from '../settings.js';
import type { PcInfo } from '../types.js';
import { runProcess } from './run-script.js';

export function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseNvidiaSmiCsv(text: string): { gpu: string | null; driver: string | null; gpuMemoryMiB: number | null } {
  const line = text.split(/\r?\n/).map((item) => item.trim()).find((item) => item.includes(',') && !item.toLowerCase().startsWith('failed'));
  if (!line) return { gpu: null, driver: null, gpuMemoryMiB: null };
  const parts = splitCsv(line);
  if (parts.length < 3) return { gpu: null, driver: null, gpuMemoryMiB: null };
  const memoryText = parts[2];
  const memoryMatch = /(\d+(?:\.\d+)?)/.exec(memoryText);
  const gpuMemoryMiB = memoryMatch && !/n\/a/i.test(memoryText) ? Math.round(Number(memoryMatch[1])) : null;
  return {
    gpu: parts[0] || null,
    driver: parts[1] || null,
    gpuMemoryMiB: gpuMemoryMiB !== null && Number.isFinite(gpuMemoryMiB) ? gpuMemoryMiB : null,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function existingPath(start: string): string {
  let cur = path.resolve(start);
  for (;;) {
    if (fs.existsSync(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
}

export function freeDiskGB(modelsDir: string): number | null {
  try {
    const st = fs.statfsSync(existingPath(modelsDir));
    const bytes = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    return round1(bytes / (1024 ** 3));
  } catch {
    return null;
  }
}

function arm64FromEnvironment(): boolean {
  const reported = (process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || '').toUpperCase();
  if (reported) return reported.includes('ARM64');
  return process.arch === 'arm64';
}

/** NVIDIA's RTX Spark shared-memory rule and the app's 3 GB reserve (app/src/lib/fit.ts, scripts/common.ps1). */
export function modelBudgetGB(gpuMemoryMiB: number | null, memoryBytes: number | null): number | null {
  if (gpuMemoryMiB === null || memoryBytes === null || !(gpuMemoryMiB > 0) || !(memoryBytes > 0)) return null;
  const dedicated = (gpuMemoryMiB * 1048576) / 1e9;
  const os = memoryBytes / 1e9;
  const shared = Math.min(Math.max(os - 16, 0.5 * os), 0.8 * os);
  return round1(dedicated + shared - 3);
}

const START_FAILURES: Record<number, string> = {
  0xC0000135: 'a DLL it needs is missing',
  0xC000007B: 'it or one of its DLLs is built for another kind of PC',
  0xC0000142: 'a DLL it needs failed to start',
  0xC0E90002: 'Windows Smart App Control blocked it. Turn Smart App Control Off in Windows Security › App & browser control › Smart App Control; downloading the engine again does not help',
  0xC0000005: 'it crashed',
};

/** The engine's version line, or why it did not start. */
export function describeEngine(found: boolean, run: { code: number | null; stdout: string; stderr: string; timedOut: boolean } | null): { version: string | null; problem: string | null } {
  if (!found) return { version: null, problem: 'llama-server.exe is not in the engine folder. The app installs it from Engine > Download.' };
  if (!run) return { version: null, problem: 'llama-server.exe could not be started.' };
  const line = `${run.stdout}\n${run.stderr}`.split(/\r?\n/).map((item) => item.trim()).find((item) => /^version:/i.test(item));
  const version = line ? line.replace(/^version:\s*/i, '') : null;
  if (run.timedOut) return { version, problem: 'llama-server.exe --version did not finish within 15 seconds.' };
  if (run.code === 0 || version) return { version, problem: null };
  const code = run.code === null ? null : run.code >>> 0;
  const why = code !== null && START_FAILURES[code] ? `: ${START_FAILURES[code]}` : '';
  return { version: null, problem: `llama-server.exe did not start (exit code ${code === null ? 'none' : `0x${code.toString(16).toUpperCase()}`})${why}.` };
}

async function queryEngine(exe: string): Promise<{ found: boolean; version: string | null; problem: string | null }> {
  let found = false;
  try { found = fs.statSync(exe).isFile(); } catch { found = false; }
  if (!found) return { found, ...describeEngine(false, null) };
  try {
    return { found, ...describeEngine(true, await runProcess(exe, ['--version'], 15_000)) };
  } catch {
    return { found, ...describeEngine(true, null) };
  }
}

async function queryMachine(): Promise<{ arm64: boolean; memoryGB: number | null; memoryBytes: number | null }> {
  const command = [
    '$os = Get-CimInstance Win32_OperatingSystem',
    '$cs = Get-CimInstance Win32_ComputerSystem',
    '@{ arch = [string]$os.OSArchitecture; memoryBytes = [int64]$cs.TotalPhysicalMemory } | ConvertTo-Json -Compress',
  ].join('; ');
  const result = await runProcess('powershell.exe', ['-NoProfile', '-Command', command], 20_000);
  if (result.code !== 0 || result.timedOut) return { arm64: arm64FromEnvironment(), memoryGB: null, memoryBytes: null };
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { arch?: unknown; memoryBytes?: unknown };
    const arm64 = typeof parsed.arch === 'string' && parsed.arch.length > 0
      ? /arm/i.test(parsed.arch)
      : arm64FromEnvironment();
    const bytes = typeof parsed.memoryBytes === 'number' ? parsed.memoryBytes : Number(parsed.memoryBytes);
    const ok = Number.isFinite(bytes) && bytes > 0;
    return { arm64, memoryGB: ok ? round1(bytes / (1024 ** 3)) : null, memoryBytes: ok ? bytes : null };
  } catch {
    return { arm64: arm64FromEnvironment(), memoryGB: null, memoryBytes: null };
  }
}

async function queryGpu(): Promise<{ gpu: string | null; driver: string | null; gpuMemoryMiB: number | null }> {
  const result = await runProcess('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], 15_000);
  if (result.code !== 0 || result.timedOut) return { gpu: null, driver: null, gpuMemoryMiB: null };
  return parseNvidiaSmiCsv(result.stdout);
}

export async function checkPc(): Promise<PcInfo> {
  const settings = loadSettings();
  const [gpu, machine, engine] = await Promise.all([queryGpu(), queryMachine(), queryEngine(settings.llamaServer)]);
  return {
    arm64: machine.arm64,
    gpu: gpu.gpu,
    driver: gpu.driver,
    gpuMemoryMiB: gpu.gpuMemoryMiB,
    freeDiskGB: freeDiskGB(settings.modelsDir),
    memoryGB: machine.memoryGB,
    modelBudgetGB: modelBudgetGB(gpu.gpuMemoryMiB, machine.memoryBytes),
    enginePath: settings.llamaServer,
    engineFound: engine.found,
    engineVersion: engine.version,
    engineProblem: engine.problem,
  };
}
