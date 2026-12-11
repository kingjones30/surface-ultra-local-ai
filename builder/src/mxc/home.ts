import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Directory Copilot uses for configuration and session state.
 * `copilot help environment` names COPILOT_HOME. When it is unset, the CLI
 * uses `$HOME/.copilot`. COPILOT_CACHE_HOME is separate and is not moved by
 * COPILOT_HOME; on Windows its default is `%LOCALAPPDATA%\copilot`.
 */
export function copilotStateSource(): string {
  const override = process.env.COPILOT_HOME?.trim();
  if (override) return override;
  return path.join(os.homedir(), '.copilot');
}

export interface CopilotDirs {
  home: string;
  cache: string;
  localAppData: string;
  appData: string;
  temp: string;
}

/**
 * Fresh, empty per-run directories inside the agent folder. Nothing is copied from the user's own Copilot home:
 * it can hold many gigabytes (models, plugins) plus chat history and tool sign-ins that the agent must not see.
 * The agent signs in with a token passed on the container stdin (see githubTokenFromHost). The launcher
 * puts that token in the child environment. It is not part of the container request.
 */
export function prepareCopilotDirs(agentDir: string): CopilotDirs {
  const dirs: CopilotDirs = {
    home: path.join(agentDir, 'copilot-home'),
    cache: path.join(agentDir, 'copilot-cache'),
    localAppData: path.join(agentDir, 'localappdata'),
    appData: path.join(agentDir, 'appdata'),
    temp: path.join(agentDir, 'tmp'),
  };
  for (const dir of [agentDir, dirs.home, dirs.cache, dirs.localAppData, dirs.appData, dirs.temp]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dirs;
}

/** Removes the per-run directories (and the files that held the broker token) after an attempt. */
export function cleanupCopilotDirs(agentDir: string, dirs: CopilotDirs, extraFiles: string[] = []): void {
  for (const dir of [dirs.home, dirs.cache, dirs.localAppData, dirs.appData, dirs.temp]) {
    if (path.resolve(dir).startsWith(path.resolve(agentDir))) fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const file of extraFiles) {
    if (path.resolve(file).startsWith(path.resolve(agentDir))) fs.rmSync(file, { force: true });
  }
}

/**
 * The GitHub token the agent uses: COPILOT_GITHUB_TOKEN only. The app sets it from its Sign in with GitHub (the
 * Copilot CLI's own sign-in, the access Copilot CLI has anyway); a fine-grained token with just the Copilot
 * Requests permission is narrower. GH_TOKEN and GITHUB_TOKEN are deliberately not read: they are often broad personal
 * tokens (repo, workflow scopes) that an agent must never hold. It is passed on the container stdin, never written
 * to disk.
 */
export const AGENT_TOKEN_VARIABLE = 'COPILOT_GITHUB_TOKEN';

export function githubTokenFromHost(): string | undefined {
  const value = process.env[AGENT_TOKEN_VARIABLE]?.trim();
  return value ? value : undefined;
}

/**
 * What a child needs to run process.execPath as Node. The packaged app runs this CLI as its own Electron binary
 * with ELECTRON_RUN_AS_NODE=1, so process.execPath is `Super Ultra.exe`; without the variable, the contained
 * Copilot launcher (`<execPath> -e ...`) starts the desktop app instead and crashes in the container. node.exe
 * needs nothing.
 */
export function nodeModeEnvironment(versions: NodeJS.ProcessVersions = process.versions): Record<string, string> {
  return versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
}

export function containerEnvironment(dirs: CopilotDirs, pathEntries: string[], extra: Record<string, string> = {}): Record<string, string> {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error('SystemRoot is not set. MXC on Windows rejects a request without it.');
  const env: Record<string, string> = {
    SystemRoot: systemRoot,
    windir: systemRoot,
    SystemDrive: process.env.SystemDrive || systemRoot.slice(0, 2),
    COMSPEC: path.join(systemRoot, 'System32', 'cmd.exe'),
    PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
    PATH: pathEntries.filter(Boolean).join(path.delimiter),
    LOCALAPPDATA: dirs.localAppData,
    APPDATA: dirs.appData,
    USERPROFILE: path.dirname(dirs.home),
    HOME: path.dirname(dirs.home),
    HOMEDRIVE: process.env.HOMEDRIVE || process.env.SystemDrive || 'C:',
    HOMEPATH: '\\',
    TEMP: dirs.temp,
    TMP: dirs.temp,
    COPILOT_HOME: dirs.home,
    COPILOT_CACHE_HOME: dirs.cache,
    COPILOT_AUTO_UPDATE: 'false',
    ...nodeModeEnvironment(),
  };
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}
