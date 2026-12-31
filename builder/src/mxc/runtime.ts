import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnContainer, getPlatformSupport, type ContainerRequest } from '@microsoft/mxc-sdk/v1';
import {
  buildCopilotArgs,
  buildHttpMcpConfig,
  formatCopilotCommand,
  MCP_CONFIG_FILENAME,
  PROVIDERS_CONFIG_FILENAME,
  redactSecret,
  type ProvidersConfig,
} from '../copilot/command.js';
import { countToolCalls, summarizeCopilotOutput, type CopilotRunResult } from '../copilot/driver.js';
import { startFilterProxy, type FilterProxy } from './filter-proxy.js';
import { COPILOT_EGRESS_HOSTS, resolveEgressCidrs } from './hosts.js';
import { cleanupCopilotDirs, containerEnvironment, githubTokenFromHost, prepareCopilotDirs } from './home.js';
import { launcherCommand } from './launch.js';
import { buildIsolationPolicy, describeDryRunIsolation, describeIsolationPolicy, withoutDenies, type PathGrant } from './policy.js';

const STDOUT_CAP = 2_000_000;

export interface HostSupport {
  isSupported: boolean;
  reason: string;
  availableMethods: string[];
  isolationTier?: string;
}

export function readPlatformSupport(): HostSupport {
  try {
    const support = getPlatformSupport();
    return {
      isSupported: support.isSupported === true,
      reason: support.reason ?? '',
      availableMethods: [...support.availableMethods],
      isolationTier: support.isolationTier,
    };
  } catch (err) {
    return {
      isSupported: false,
      reason: err instanceof Error ? err.message : String(err),
      availableMethods: [],
    };
  }
}

function existsFile(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  exists: (p: string) => boolean,
  skipDir?: (dir: string) => boolean,
): string | null {
  const pathEnv = env.PATH ?? '';
  const exts = process.platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    if (skipDir?.(dir)) continue;
    const candidates = name.includes('.') ? [name] : exts.map((ext) => name + ext);
    for (const candidate of candidates) {
      const full = path.join(dir, candidate);
      try {
        if (exists(full)) return full;
      } catch {
        // An unreadable PATH entry is skipped.
      }
    }
  }
  return null;
}

export function findExecutable(name: string, skipDir?: (dir: string) => boolean): string | null {
  return findOnPath(name, process.env, existsFile, skipDir);
}

/** Last PATH segment is VS Code's shim folder, which cannot launch the real CLI from a container. */
export function isCopilotShimDir(dir: string): boolean {
  const trimmed = dir.replace(/^"+|"+$/g, '').replace(/[\\/]+$/, '');
  return path.basename(trimmed).toLowerCase() === 'copilot-shim';
}

// VS Code's `copilot-shim` comes before the real CLI on PATH and only prints
// "GitHub Copilot CLI was not found" inside the container, so prefer the real install.
export function findCopilotCli(
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = existsFile,
): string | null {
  const local = env.LOCALAPPDATA ?? env.LocalAppData;
  if (local) {
    const installed = path.join(local, 'GitHubCopilotCLI', 'copilot.exe');
    try {
      if (exists(installed)) return installed;
    } catch {
      // Fall through to PATH.
    }
  }
  // Only a real executable: an npm global install's copilot.cmd cannot be started without a shell (Node refuses .cmd
  // and .bat there), and that failure used to burn every attempt with an unrecognised error. With only the .cmd on
  // PATH the CLI counts as not found, and the message points at Essentials, which installs the standalone CLI.
  const found = findOnPath('copilot', env, exists, isCopilotShimDir);
  if (found && process.platform === 'win32' && !/\.(exe|com)$/i.test(found)) {
    const exts = (env.PATHEXT ?? '.EXE').split(';').filter((ext) => /^\.(exe|com)$/i.test(ext));
    return findOnPath('copilot', { ...env, PATHEXT: exts.join(';') || '.EXE' }, exists, isCopilotShimDir);
  }
  return found;
}

// The SDK's tool and temp policies are not asked for: buildIsolationPolicy grants neither (the agent has no shell,
// and a host-temp grant allowed a write outside the agent folder). getAvailableToolsPolicy also runs icacls.exe
// once per PATH folder, measured at about 3 s here and over 30 s on a GitHub ARM runner, for a result never used.
const NO_GRANT: PathGrant = { readonlyPaths: [], readwritePaths: [] };

export function previewIsolation(input: { agentDir: string; timeBudgetMin: number; localRouterPort?: number }): string {
  const exe = findCopilotCli();
  const support = readPlatformSupport();
  const platform = support.isSupported
    ? `platform: supported (${support.availableMethods.join(', ') || 'none'}; tier ${support.isolationTier ?? 'unknown'})`
    : `platform: not supported (${support.reason || 'no reason reported'}). Agent attempts are refused unless --allow-unsandboxed is set.`;
  const body = describeDryRunIsolation({
    agentDir: input.agentDir,
    copilotInstallDir: exe ? path.dirname(exe) : input.agentDir,
    toolPaths: NO_GRANT,
    tempPaths: NO_GRANT,
    extraReadonly: [path.dirname(process.execPath)],
    timeBudgetMin: input.timeBudgetMin,
    localRouterPort: input.localRouterPort,
  });
  const missing = exe ? '' : '\ncopilot executable: not found on PATH';
  return `${platform}\n${body}${missing}\nThe command below runs inside the MXC container. It is not a direct host launch.`;
}

export interface ContainedCommand {
  command: string;
  agentDir: string;
  brokerPort: number;
  timeoutMs: number;
  environment?: Record<string, string>;
  routerPort?: number;
  /** JSON payload for the process stdin. Secrets belong here, not in command or environment. */
  stdin?: string;
  /** When set, this attempt uses a proxy the caller already bound and does not close it. */
  filterProxy?: FilterProxy;
}

export interface ContainedOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  warnings: string[];
  policyText: string;
  egressErrors: string[];
}

function appendCapped(current: string, chunk: Buffer): string {
  if (current.length >= STDOUT_CAP) return current;
  const next = current + chunk.toString('utf8');
  return next.length > STDOUT_CAP ? next.slice(0, STDOUT_CAP) : next;
}

/** Windows refused to build the container from the policy (as opposed to the command failing to start in it). */
export function containerRefused(err: unknown): boolean {
  return err instanceof Error && /CreateProcessSecurityEnvironment/i.test(err.message);
}

/** The SDK's own spawn type, so an SDK upgrade that changes it fails typecheck instead of failing at run time. */
type ContainerSpawn = typeof spawnContainer;

/**
 * Deny rules Windows refuses on this PC, found once per build: each deny is tried on its own around a command that
 * does nothing (about 0.2 s each), and only when the full container was refused. Measured on Windows build
 * 28000.3779 elevated: `C:\Users\Default User` alone is refused with 0x80070005 and every other rule is accepted.
 */
let refusedDenyCache: string[] | undefined;

export async function findRefusedDenies(
  denied: readonly string[],
  agentDir: string,
  spawn: ContainerSpawn = spawnContainer,
): Promise<string[]> {
  const probe = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'whoami.exe') : 'whoami.exe';
  const refused: string[] = [];
  for (const item of denied) {
    try {
      const proc = await spawn({
        command: probe,
        containment: { type: 'processcontainer' },
        filesystem: { readwritePaths: [agentDir], deniedPaths: [item] },
        ui: { disable: false, clipboard: 'none', allowInputInjection: false },
        timeoutMs: 15_000,
        workingDirectory: agentDir,
      });
      try { await proc.wait(); } finally { proc.dispose(); }
    } catch (err) {
      if (containerRefused(err)) refused.push(item);
    }
  }
  return refused;
}

/** For tests: forget what an earlier build found. */
export function resetRefusedDenies(): void {
  refusedDenyCache = undefined;
}

export async function executeContained(input: ContainedCommand, spawn: ContainerSpawn = spawnContainer): Promise<ContainedOutput> {
  const support = readPlatformSupport();
  if (!support.isSupported) {
    throw new Error(support.reason || 'MXC is not supported on this host');
  }
  const agentDir = path.resolve(input.agentDir);
  fs.mkdirSync(agentDir, { recursive: true });
  const exe = findCopilotCli();
  const ownedProxy = !input.filterProxy;
  const resolved = ownedProxy ? await resolveEgressCidrs(COPILOT_EGRESS_HOSTS) : { cidrs: [], pins: {}, errors: [] as string[] };
  const proxy = input.filterProxy ?? await startFilterProxy({
    brokerPort: input.brokerPort,
    routerPort: input.routerPort,
    pins: resolved.pins,
  });
  let isolation = buildIsolationPolicy({
    agentDir,
    copilotInstallDir: exe ? path.dirname(exe) : agentDir,
    toolPaths: NO_GRANT,
    tempPaths: NO_GRANT,
    extraReadonly: [path.dirname(process.execPath)],
    brokerPort: input.brokerPort,
    proxyUrl: proxy.url,
    egressCidrs: resolved.cidrs,
    routerPort: input.routerPort,
    timeoutMs: input.timeoutMs,
  });
  if (refusedDenyCache?.length) isolation = withoutDenies(isolation, refusedDenyCache);
  const environment = input.environment ?? containerEnvironment(
    prepareCopilotDirs(agentDir),
    [
      path.dirname(process.execPath),
      exe ? path.dirname(exe) : '',
      process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '',
    ],
  );
  const requestFor = (policy: typeof isolation): ContainerRequest => ({
    command: input.command,
    containment: {
      type: 'processcontainer',
      config: policy.enumeratePaths.length > 0
        ? { filesystem: { enumeratePaths: policy.enumeratePaths } }
        : undefined,
    },
    filesystem: policy.filesystem,
    network: policy.network,
    ui: policy.ui,
    timeoutMs: policy.timeoutMs,
    workingDirectory: agentDir,
    environment,
    inheritDefaultEnvironment: false,
  });
  let proc: Awaited<ReturnType<typeof spawnContainer>>;
  try {
    try {
      proc = await spawn(requestFor(isolation));
    } catch (err) {
      // Once per build: find the deny rules this Windows refuses, leave them out, and try once more.
      if (!containerRefused(err) || refusedDenyCache !== undefined) throw err;
      refusedDenyCache = await findRefusedDenies(isolation.filesystem.deniedPaths ?? [], agentDir, spawn);
      if (refusedDenyCache.length === 0) throw err;
      isolation = withoutDenies(isolation, refusedDenyCache);
      proc = await spawn(requestFor(isolation));
    }
  } catch (err) {
    if (ownedProxy) await proxy.close();
    throw err;
  }
  const policyText = describeIsolationPolicy(isolation, `http://127.0.0.1:${input.brokerPort}/mcp`);
  let stdout = '';
  let stderr = resolved.errors.length > 0 ? `egress resolve: ${resolved.errors.join('; ')}\n` : '';
  proc.standardOutput?.on('data', (chunk: Buffer) => {
    stdout = appendCapped(stdout, chunk);
  });
  proc.standardError?.on('data', (chunk: Buffer) => {
    stderr = appendCapped(stderr, chunk);
  });
  try {
    if (input.stdin !== undefined) {
      const stdin = proc.standardInput;
      if (!stdin) throw new Error('MXC did not expose stdin, so the run was not started.');
      await new Promise<void>((resolve, reject) => {
        stdin.once('error', reject);
        stdin.end(input.stdin, 'utf8', () => resolve());
      });
    }
    const waited = await proc.wait();
    return {
      stdout,
      stderr,
      exitCode: waited.exitCode,
      timedOut: waited.timedOut,
      warnings: [...proc.warnings],
      policyText,
      egressErrors: resolved.errors,
    };
  } finally {
    proc.dispose();
    if (ownedProxy) await proxy.close();
  }
}

export interface ContainedCopilotRequest {
  cwd: string;
  model: string;
  prompt: string;
  timeoutMs: number;
  localProvider?: ProvidersConfig;
  /** Copilot executable. Default: copilot on PATH. */
  command?: string;
  broker: { url: string; token: string; port: number };
  routerPort?: number;
}

function resolveCopilotExecutable(command: string | undefined): string | null {
  if (command !== undefined) {
    if (!command.trim()) return null;
    try {
      if (fs.existsSync(command) && fs.statSync(command).isFile()) return command;
    } catch {
      return null;
    }
    return null;
  }
  return findCopilotCli();
}

/** Non-zero container exits are Copilot failures, not green checks; timeouts stay error-free. */
export function containedCopilotError(input: {
  timedOut: boolean;
  exitCode: number | null;
  warning?: string;
  summary: string;
}): string | undefined {
  if (input.timedOut) return undefined;
  if (input.exitCode === null || input.exitCode === 0) return undefined;
  return input.warning ?? input.summary;
}

export async function runContainedCopilot(request: ContainedCopilotRequest): Promise<CopilotRunResult> {
  const args = buildCopilotArgs({ cwd: request.cwd, model: request.model, prompt: request.prompt, localProvider: request.localProvider });
  if (request.timeoutMs <= 0) {
    return {
      commandLine: 'mxc',
      args,
      exitCode: null,
      timedOut: true,
      toolCalls: 0,
      summary: 'No time left in the build budget',
    };
  }
  const exe = resolveCopilotExecutable(request.command);
  if (!exe) {
    const error = 'copilot was not found on PATH';
    return { commandLine: 'copilot', args, exitCode: null, timedOut: false, toolCalls: 0, summary: error, error };
  }
  const envPrefix = request.localProvider
    ? `COPILOT_PROVIDERS_CONFIG=${path.join(request.cwd, PROVIDERS_CONFIG_FILENAME)}`
    : undefined;
  const commandLine = redactSecret(`mxc ${formatCopilotCommand(args, envPrefix)}`, request.broker.token);
  fs.mkdirSync(request.cwd, { recursive: true });
  const routerPort = request.localProvider ? request.routerPort : undefined;
  const resolved = await resolveEgressCidrs(COPILOT_EGRESS_HOSTS);
  const proxy = await startFilterProxy({
    brokerPort: request.broker.port,
    routerPort,
    pins: resolved.pins,
  });
  let dirs: ReturnType<typeof prepareCopilotDirs> | undefined;
  const extra: Record<string, string> = {};
  const providersPath = path.join(request.cwd, PROVIDERS_CONFIG_FILENAME);
  const githubToken = githubTokenFromHost();
  const redact = (text: string) => {
    const once = redactSecret(text, request.broker.token);
    return githubToken ? redactSecret(once, githubToken) : once;
  };
  try {
  dirs = prepareCopilotDirs(request.cwd);
  if (request.localProvider) {
    const providers = rewriteProviderUrls(request.localProvider, proxy.port, routerPort);
    fs.writeFileSync(providersPath, `${JSON.stringify(providers, null, 2)}\n`, 'utf8');
    extra.COPILOT_PROVIDERS_CONFIG = providersPath;
  }
  const launchArgs = [...args];
  const mcpFlag = launchArgs.indexOf(`@${MCP_CONFIG_FILENAME}`);
  if (mcpFlag >= 0) {
    launchArgs[mcpFlag] = JSON.stringify(buildHttpMcpConfig(`${proxy.url}/mcp`, request.broker.token));
  }
  const environment = containerEnvironment(dirs, [
    path.dirname(process.execPath),
    path.dirname(exe),
    process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '',
  ], extra);
  const stdin = JSON.stringify({ githubToken: githubToken ?? '', exe, args: launchArgs });
    const outcome = await executeContained({
      command: launcherCommand(process.execPath),
      agentDir: request.cwd,
      brokerPort: request.broker.port,
      timeoutMs: request.timeoutMs,
      environment,
      routerPort,
      stdin,
      filterProxy: proxy,
    });
    const stdout = redact(outcome.stdout);
    const stderr = redact(outcome.stderr);
    const warning = outcome.warnings.length > 0 ? outcome.warnings.join(' ') : undefined;
    const summary = redact(summarizeCopilotOutput(stdout, stderr, outcome.timedOut, warning));
    return {
      commandLine,
      args,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      toolCalls: countToolCalls(stdout),
      summary,
      error: containedCopilotError({ timedOut: outcome.timedOut, exitCode: outcome.exitCode, warning, summary }),
    };
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err));
    return { commandLine, args, exitCode: null, timedOut: false, toolCalls: 0, summary: message, error: message };
  } finally {
    await proxy.close();
    // The per-run Copilot folders are not kept. mcp-config.json is removed if an older run left one.
    if (dirs) cleanupCopilotDirs(request.cwd, dirs, [path.join(request.cwd, MCP_CONFIG_FILENAME), providersPath]);
  }
}

function rewriteProviderUrls(config: ProvidersConfig, proxyPort: number, routerPort: number | undefined): ProvidersConfig {
  if (routerPort === undefined) return config;
  return {
    ...config,
    providers: config.providers.map((item) => ({
      ...item,
      baseUrl: rewriteLoopbackBase(item.baseUrl, proxyPort, routerPort),
    })),
  };
}

function rewriteLoopbackBase(baseUrl: string, proxyPort: number, routerPort: number): string {
  try {
    const url = new URL(baseUrl);
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
    if (!loopback || url.port !== String(routerPort)) return baseUrl;
    return `http://127.0.0.1:${proxyPort}/router${url.pathname}${url.search}`;
  } catch {
    return baseUrl;
  }
}
