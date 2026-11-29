import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnContainer, policy as mxcPolicy, getPlatformSupport, type ContainerRequest } from '@microsoft/mxc-sdk/v1';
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
import { windowsCommand } from './command-line.js';
import { COPILOT_EGRESS_HOSTS, resolveEgressCidrs } from './hosts.js';
import { cleanupCopilotDirs, containerEnvironment, githubTokenFromHost, prepareCopilotDirs } from './home.js';
import { buildIsolationPolicy, describeDryRunIsolation, describeIsolationPolicy, type PathGrant } from './policy.js';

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

export function findExecutable(name: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidates = name.includes('.') ? [name] : exts.map((ext) => name + ext);
    for (const candidate of candidates) {
      const full = path.join(dir, candidate);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {
        // An unreadable PATH entry is skipped.
      }
    }
  }
  return null;
}

let filesystemCache: { tools: PathGrant; temp: PathGrant } | undefined;

export function discoverFilesystem(): { tools: PathGrant; temp: PathGrant } {
  if (filesystemCache) return filesystemCache;
  // containerType processcontainer drops directories the SDK says an AppContainer
  // can already read. This host's tier is reported separately by readPlatformSupport.
  const tools = mxcPolicy.filesystem.getAvailableToolsPolicy(undefined, { containerType: 'processcontainer' });
  const temp = mxcPolicy.filesystem.getTemporaryFilesPolicy();
  filesystemCache = { tools, temp };
  return filesystemCache;
}

export function previewIsolation(input: { agentDir: string; timeBudgetMin: number; localRouterPort?: number }): string {
  const exe = findExecutable('copilot');
  const discovered = discoverFilesystem();
  const support = readPlatformSupport();
  const platform = support.isSupported
    ? `platform: supported (${support.availableMethods.join(', ') || 'none'}; tier ${support.isolationTier ?? 'unknown'})`
    : `platform: not supported (${support.reason || 'no reason reported'}). Agent attempts are refused unless --allow-unsandboxed is set.`;
  const body = describeDryRunIsolation({
    agentDir: input.agentDir,
    copilotInstallDir: exe ? path.dirname(exe) : input.agentDir,
    toolPaths: discovered.tools,
    tempPaths: discovered.temp,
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

export async function executeContained(input: ContainedCommand): Promise<ContainedOutput> {
  const support = readPlatformSupport();
  if (!support.isSupported) {
    throw new Error(support.reason || 'MXC is not supported on this host');
  }
  const agentDir = path.resolve(input.agentDir);
  fs.mkdirSync(agentDir, { recursive: true });
  const exe = findExecutable('copilot');
  const discovered = discoverFilesystem();
  const resolved = await resolveEgressCidrs(COPILOT_EGRESS_HOSTS);
  const isolation = buildIsolationPolicy({
    agentDir,
    copilotInstallDir: exe ? path.dirname(exe) : agentDir,
    toolPaths: discovered.tools,
    tempPaths: discovered.temp,
    extraReadonly: [path.dirname(process.execPath)],
    brokerPort: input.brokerPort,
    egressCidrs: resolved.cidrs,
    routerPort: input.routerPort,
    timeoutMs: input.timeoutMs,
  });
  const environment = input.environment ?? containerEnvironment(
    prepareCopilotDirs(agentDir),
    [
      path.dirname(process.execPath),
      exe ? path.dirname(exe) : '',
      process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '',
    ],
  );
  const request: ContainerRequest = {
    command: input.command,
    containment: {
      type: 'processcontainer',
      config: isolation.enumeratePaths.length > 0
        ? { filesystem: { enumeratePaths: isolation.enumeratePaths } }
        : undefined,
    },
    filesystem: isolation.filesystem,
    network: isolation.network,
    ui: isolation.ui,
    timeoutMs: isolation.timeoutMs,
    workingDirectory: agentDir,
    environment,
    inheritDefaultEnvironment: false,
  };
  const policyText = describeIsolationPolicy(isolation, `http://127.0.0.1:${input.brokerPort}/mcp`);
  const proc = await spawnContainer(request);
  let stdout = '';
  let stderr = resolved.errors.length > 0 ? `egress resolve: ${resolved.errors.join('; ')}\n` : '';
  proc.standardOutput?.on('data', (chunk: Buffer) => {
    stdout = appendCapped(stdout, chunk);
  });
  proc.standardError?.on('data', (chunk: Buffer) => {
    stderr = appendCapped(stderr, chunk);
  });
  try {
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
  return findExecutable('copilot');
}

export async function runContainedCopilot(request: ContainedCopilotRequest): Promise<CopilotRunResult> {
  const args = buildCopilotArgs({ cwd: request.cwd, model: request.model, prompt: request.prompt });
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
  const mcp = buildHttpMcpConfig(request.broker.url, request.broker.token);
  fs.writeFileSync(path.join(request.cwd, MCP_CONFIG_FILENAME), `${JSON.stringify(mcp, null, 2)}\n`, 'utf8');
  const dirs = prepareCopilotDirs(request.cwd);
  const extra: Record<string, string> = {};
  const providersPath = path.join(request.cwd, PROVIDERS_CONFIG_FILENAME);
  if (request.localProvider) {
    fs.writeFileSync(providersPath, `${JSON.stringify(request.localProvider, null, 2)}\n`, 'utf8');
    extra.COPILOT_PROVIDERS_CONFIG = providersPath;
  }
  const githubToken = githubTokenFromHost();
  if (githubToken) extra.COPILOT_GITHUB_TOKEN = githubToken;
  const redact = (text: string) => {
    const once = redactSecret(text, request.broker.token);
    return githubToken ? redactSecret(once, githubToken) : once;
  };
  const environment = containerEnvironment(dirs, [
    path.dirname(process.execPath),
    path.dirname(exe),
    process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '',
  ], extra);
  try {
    const outcome = await executeContained({
      command: windowsCommand([exe, ...args]),
      agentDir: request.cwd,
      brokerPort: request.broker.port,
      timeoutMs: request.timeoutMs,
      environment,
      routerPort: request.localProvider ? request.routerPort : undefined,
    });
    const stdout = redact(outcome.stdout);
    const stderr = redact(outcome.stderr);
    const warning = outcome.warnings.length > 0 ? outcome.warnings.join(' ') : undefined;
    return {
      commandLine,
      args,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      toolCalls: countToolCalls(stdout),
      summary: redact(summarizeCopilotOutput(stdout, stderr, outcome.timedOut, warning)),
      error: outcome.timedOut ? undefined : (outcome.exitCode === 0 ? undefined : warning),
    };
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err));
    return { commandLine, args, exitCode: null, timedOut: false, toolCalls: 0, summary: message, error: message };
  } finally {
    // The per-run Copilot folders and the files that carried the broker token are not kept.
    cleanupCopilotDirs(request.cwd, dirs, [path.join(request.cwd, MCP_CONFIG_FILENAME), providersPath]);
  }
}
