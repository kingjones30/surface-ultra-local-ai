import path from 'node:path';

/**
 * Windows tools run by their full System32 path. A bare name is looked up in the current folder first
 * (libuv mirrors CreateProcess), so a same-named program there could run instead. Other names are returned as given.
 */
export function toolPath(command: string): string {
  if (process.platform !== 'win32') return command;
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const system32 = path.win32.join(path.win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32');
  switch (command.toLowerCase().replace(/\.exe$/, '')) {
    case 'powershell': return path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    case 'cmd': return path.win32.join(system32, 'cmd.exe');
    case 'taskkill': return path.win32.join(system32, 'taskkill.exe');
    case 'tasklist': return path.win32.join(system32, 'tasklist.exe');
    case 'nvidia-smi': return path.win32.join(system32, 'nvidia-smi.exe');
    default: return command;
  }
}
