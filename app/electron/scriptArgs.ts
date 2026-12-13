import { folderForbidden } from './pathGuard';

const SCRIPTS: Record<string, { switches: string[]; values: string[] }> = {
  'Start-Local-Models.ps1': { switches: ['-PresetsOnly'], values: [] },
  'Stop-Local-Models.ps1': { switches: [], values: [] },
  'Build-LlamaCpp.ps1': { switches: [], values: [] },
  'Install-Startup.ps1': { switches: ['-Remove'], values: [] },
  'Add-Copilot-Provider.ps1': { switches: ['-Remove'], values: ['-Recipe'] },
  'Add-Hermes-Provider.ps1': { switches: ['-Remove'], values: ['-Default'] },
  'Setup-NPU.ps1': { switches: ['-AllModels'], values: ['-TensorRtZip'] },
  'Start-AI-Services.ps1': { switches: [], values: [] },
  'Stop-AI-Services.ps1': { switches: [], values: [] },
};

function valueOk(flag: string, value: string): string | null {
  if (!value.trim() || value.length > 1024 || /[\0\r\n]/.test(value) || value.startsWith('-')) return 'A script argument was not valid.';
  if ((flag === '-Recipe' || flag === '-Default') && !/^[\w.-]+$/.test(value)) return 'That recipe id is not valid.';
  if (flag === '-TensorRtZip') {
    if (!value.toLowerCase().endsWith('.zip') || value.includes('..') || folderForbidden(value)) return 'That zip path is not allowed.';
  }
  return null;
}

/** Allow only the flags each script documents. Paths may contain spaces. */
export function scriptInvocation(name: unknown, args: unknown): { name: string; args: string[] } | { error: string } {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(SCRIPTS, name)) return { error: 'That script is not available.' };
  if (args == null) return { name, args: [] };
  if (!Array.isArray(args)) return { error: 'Script arguments were not valid.' };
  const spec = SCRIPTS[name];
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (typeof token !== 'string') return { error: 'Script arguments were not valid.' };
    if (spec.switches.includes(token)) { out.push(token); continue; }
    if (spec.values.includes(token)) {
      const value = args[i + 1];
      if (typeof value !== 'string') return { error: 'A script argument was not valid.' };
      const problem = valueOk(token, value);
      if (problem) return { error: problem };
      out.push(token, value);
      i += 1;
      continue;
    }
    return { error: 'That script argument is not allowed.' };
  }
  return { name, args: out };
}
