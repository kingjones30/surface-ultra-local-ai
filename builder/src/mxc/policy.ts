import path from 'node:path';
import type { FilesystemPolicy, NetworkPolicy, UiPolicy } from '@microsoft/mxc-sdk/v1';
import { COPILOT_EGRESS_HOSTS } from './hosts.js';

export interface PathGrant {
  readonlyPaths: string[];
  readwritePaths: string[];
}

export interface IsolationPolicyInput {
  agentDir: string;
  copilotInstallDir: string;
  /** Result of getAvailableToolsPolicy. */
  toolPaths: PathGrant;
  /** Result of getTemporaryFilesPolicy. */
  tempPaths: PathGrant;
  /** Extra read-only paths, such as the Node install that runs a smoke command. */
  extraReadonly?: string[];
  brokerPort: number;
  /** Address peers for tcp/443. Empty means loopback only. */
  egressCidrs: string[];
  /** Host router port. Granted on loopback only when the local model is the agent. */
  routerPort?: number;
  timeoutMs: number;
}

export interface IsolationPolicy {
  filesystem: FilesystemPolicy;
  network: NetworkPolicy;
  ui: UiPolicy;
  containment: { type: 'processcontainer' };
  /**
   * Volume roots the process may stat and list, without read of the files under them.
   * Node's JavaScript realpath lstats the volume root. A read-only grant of that root
   * was measured to allow reading files outside the agent folder, so it is not used.
   */
  enumeratePaths: string[];
  timeoutMs: number;
  workingDirectory: string;
}

/** Volume root of each path (`C:\` on Windows). A grant of this root does not include its children. */
export function volumeRoots(paths: readonly string[]): string[] {
  const roots: string[] = [];
  for (const raw of paths) {
    if (!raw || !raw.trim()) continue;
    const root = path.parse(path.resolve(raw)).root;
    if (root) roots.push(root);
  }
  return dedupe(roots);
}

function dedupe(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    if (!raw || !raw.trim()) continue;
    const resolved = path.resolve(raw);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

export function buildIsolationPolicy(input: IsolationPolicyInput): IsolationPolicy {
  // Least privilege: the agent has no shell, so it needs no tool folders from PATH. Read-only access is only the
  // Copilot CLI's own install folder (plus any explicit extras, e.g. Node for a smoke command); read-write is only the
  // per-run agent folder and the temp-files policy. input.toolPaths is accepted for compatibility but not granted.
  void input.toolPaths;
  const readwritePaths = dedupe([
    input.agentDir,
    ...input.tempPaths.readwritePaths,
  ]);
  const writable = new Set(readwritePaths.map((item) => item.toLowerCase()));
  const readonlyPaths = dedupe([
    input.copilotInstallDir,
    ...input.tempPaths.readonlyPaths,
    ...(input.extraReadonly ?? []),
  ]).filter((item) => !writable.has(item.toLowerCase()));
  // enumeratePaths is stat and list only. Measured on this PC: it lets `fs.realpathSync` lstat the
  // volume root, and a file outside the agent folder stays EPERM. readonlyPaths of the same root
  // allowed that file to be read, so the root is not added there.
  const enumeratePaths = volumeRoots([
    input.agentDir,
    input.copilotInstallDir,
    ...input.tempPaths.readonlyPaths,
    ...input.tempPaths.readwritePaths,
    ...(input.extraReadonly ?? []),
  ]).filter((item) => !writable.has(item.toLowerCase()));

  const loopbackPorts = [{ protocol: 'tcp' as const, port: input.brokerPort }];
  if (input.routerPort !== undefined) loopbackPorts.push({ protocol: 'tcp', port: input.routerPort });

  const allow: NonNullable<NetworkPolicy['egress']>['allow'] = [
    {
      to: [{ cidr: '127.0.0.1/32' }, { cidr: '::1/128' }],
      ports: loopbackPorts,
    },
  ];
  if (input.egressCidrs.length > 0) {
    allow.push({
      to: input.egressCidrs.map((cidr) => ({ cidr })),
      ports: [{ protocol: 'tcp', port: 443 }],
    });
  }

  return {
    containment: { type: 'processcontainer' },
    workingDirectory: path.resolve(input.agentDir),
    timeoutMs: input.timeoutMs,
    filesystem: { readonlyPaths, readwritePaths },
    enumeratePaths,
    network: {
      egress: { default: 'deny', allow },
      // ingress.default deny: the container accepts no inbound connections.
      // hostLoopback allow is the separate Windows control that lets the
      // container reach the host broker on 127.0.0.1. Without it, loopback
      // stays inside the container and the broker is unreachable.
      ingress: { default: 'deny', hostLoopback: 'allow' },
    },
    // disable:true is DisallowWin32kSystemCalls. Measured on this PC: node.exe and
    // copilot.exe then exit 0xC0000142 (STATUS_DLL_INIT_FAILED) before main, with
    // or without a System32 grant. Clipboard stays none and input injection stays denied.
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  };
}

export function describeIsolationPolicy(policy: IsolationPolicy, brokerUrl: string): string {
  const fsPolicy = policy.filesystem;
  const allow = policy.network.egress?.allow ?? [];
  const lines = [
    'Isolation: MXC',
    'containment: processcontainer',
    `timeoutMs: ${policy.timeoutMs}`,
    `workingDirectory: ${policy.workingDirectory}`,
    'ui: GUI subsystem available (Win32k lockdown exits 0xC0000142 before the CLI starts)',
    'clipboard: none',
    'input injection: denied',
    'filesystem read-only:',
    ...(fsPolicy.readonlyPaths ?? []).map((item) => `  ${item}`),
    'filesystem read-write:',
    ...(fsPolicy.readwritePaths ?? []).map((item) => `  ${item}`),
    'filesystem enumerate (stat and list only, not file contents):',
    ...policy.enumeratePaths.map((item) => `  ${item}`),
    'filesystem: a volume-root enumerate lets realpath lstat the drive root and does not grant read of the drive',
    'filesystem: every other path is denied',
    'network egress default: deny',
    'network egress allow:',
    ...allow.map((rule) => {
      const peers = (rule.to ?? []).map((peer) => peer.cidr).join(', ');
      const ports = (rule.ports ?? []).map((item) => `${item.protocol ?? 'any'}/${item.port ?? '*'}`).join(', ');
      return `  ${peers || '(none)'} ${ports}`;
    }),
    `network egress hosts resolved at launch: ${COPILOT_EGRESS_HOSTS.join(', ')}`,
    'network ingress: none (default deny)',
    'network host loopback: allow (container to host broker only; Windows has no per-port ingress rule)',
    `Broker URL: ${brokerUrl}`,
    'Authorization: Bearer <redacted>',
  ];
  return lines.join('\n');
}

/** Dry-run description. The port is chosen when the broker binds, so it is not a number here. */
export function describeDryRunIsolation(input: {
  agentDir: string;
  copilotInstallDir: string;
  toolPaths: PathGrant;
  tempPaths: PathGrant;
  extraReadonly?: string[];
  timeBudgetMin: number;
  localRouterPort?: number;
}): string {
  const policy = buildIsolationPolicy({
    agentDir: input.agentDir,
    copilotInstallDir: input.copilotInstallDir,
    toolPaths: input.toolPaths,
    tempPaths: input.tempPaths,
    extraReadonly: input.extraReadonly,
    brokerPort: 0,
    egressCidrs: [],
    routerPort: input.localRouterPort,
    timeoutMs: input.timeBudgetMin * 60_000,
  });
  const text = describeIsolationPolicy(policy, 'http://127.0.0.1:<port>/mcp');
  return text
    .replace('tcp/0', 'tcp/<broker port>')
    .replace('timeoutMs: ' + String(input.timeBudgetMin * 60_000), `timeoutMs: the attempt limit (build budget ${input.timeBudgetMin} minutes)`);
}
