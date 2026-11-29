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

function freeDiskGB(modelsDir: string): number | null {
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

async function queryMachine(): Promise<{ arm64: boolean; memoryGB: number | null }> {
  const command = [
    '$os = Get-CimInstance Win32_OperatingSystem',
    '$cs = Get-CimInstance Win32_ComputerSystem',
    '@{ arch = [string]$os.OSArchitecture; memoryBytes = [int64]$cs.TotalPhysicalMemory } | ConvertTo-Json -Compress',
  ].join('; ');
  const result = await runProcess('powershell.exe', ['-NoProfile', '-Command', command], 20_000);
  if (result.code !== 0 || result.timedOut) return { arm64: arm64FromEnvironment(), memoryGB: null };
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { arch?: unknown; memoryBytes?: unknown };
    const arm64 = typeof parsed.arch === 'string' && parsed.arch.length > 0
      ? /arm/i.test(parsed.arch)
      : arm64FromEnvironment();
    const bytes = typeof parsed.memoryBytes === 'number' ? parsed.memoryBytes : Number(parsed.memoryBytes);
    const memoryGB = Number.isFinite(bytes) && bytes > 0 ? round1(bytes / (1024 ** 3)) : null;
    return { arm64, memoryGB };
  } catch {
    return { arm64: arm64FromEnvironment(), memoryGB: null };
  }
}

async function queryGpu(): Promise<{ gpu: string | null; driver: string | null; gpuMemoryMiB: number | null }> {
  const result = await runProcess('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], 15_000);
  if (result.code !== 0 || result.timedOut) return { gpu: null, driver: null, gpuMemoryMiB: null };
  return parseNvidiaSmiCsv(result.stdout);
}

export async function checkPc(): Promise<PcInfo> {
  const settings = loadSettings();
  const [gpu, machine] = await Promise.all([queryGpu(), queryMachine()]);
  return {
    arm64: machine.arm64,
    gpu: gpu.gpu,
    driver: gpu.driver,
    gpuMemoryMiB: gpu.gpuMemoryMiB,
    freeDiskGB: freeDiskGB(settings.modelsDir),
    memoryGB: machine.memoryGB,
  };
}
