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

/** Same rule as the app (app/electron/childProcess.ts): a variable name that looks like a token, key or password. */
const SECRET_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PWD_?KEY|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?|AUTH|PAT|COOKIE|SESSION_?KEY)($|_)/i;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

/**
 * Environment for a program the builder starts that is not Copilot: the repo scripts, and the router or
 * services they leave running. No tokens or keys (the app hands the builder COPILOT_GITHUB_TOKEN for Copilot
 * only), and no ELECTRON_RUN_AS_NODE: the packaged app sets it so its own binary runs this CLI as Node, and a
 * child that inherits it starts any Electron program as plain Node. SURFACE_ULTRA_* settings pass through.
 */
export function scriptEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || isSecretName(name) || name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') continue;
    env[name] = value;
  }
  return env;
}
