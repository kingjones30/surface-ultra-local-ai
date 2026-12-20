import fs from 'node:fs';
import os from 'node:os';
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
  /** Not granted (see buildIsolationPolicy); runtime.ts passes none rather than run the SDK's slow discovery. */
  toolPaths: PathGrant;
  /** Not granted (see buildIsolationPolicy). */
  tempPaths: PathGrant;
  /** Extra read-only paths, such as the Node install that runs a smoke command. */
  extraReadonly?: string[];
  brokerPort: number;
  /**
   * Filter proxy bound on 127.0.0.1 for this run. Direct TCP is denied; this URL is the
   * container's only egress. egressCidrs stays on the input for callers and is not an allow rule.
   */
  proxyUrl: string;
  /** Address peers for tcp/443. The filter proxy pins these. They are not MXC allow rules. */
  egressCidrs: string[];
  /** Host router port. The filter proxy forwards it only when the local model is the agent. */
  routerPort?: number;
  timeoutMs: number;
}

export interface LeftOutDeny {
  path: string;
  why: string;
}

export const CLOSED_TO_USER = 'this user cannot open it, so the agent cannot either';
export const REFUSED_BY_WINDOWS = 'Windows refused to apply this deny rule on this PC';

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
  /** Deny candidates left out, each with the reason (see userCanOpen and withoutDenies). */
  leftOutDenies: LeftOutDeny[];
  timeoutMs: number;
  workingDirectory: string;
  /** Documented for the dry-run text. The MXC request does not allow this port directly. */
  brokerPort: number;
  routerPort?: number;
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

function overlapsGrant(candidate: string, grant: string): boolean {
  const left = path.resolve(candidate);
  const right = path.resolve(grant);
  const relGrant = path.relative(left, right);
  const relDeny = path.relative(right, left);
  const inside = (rel: string) => rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  return inside(relGrant) || inside(relDeny);
}

function shellDenyPaths(): string[] {
  const root = process.env.SystemRoot;
  if (!root) return [];
  const names = [
    path.join(root, 'System32', 'cmd.exe'),
    path.join(root, 'SysWOW64', 'cmd.exe'),
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(root, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ];
  const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((item): item is string => Boolean(item));
  for (const programs of programFiles) names.push(path.join(programs, 'PowerShell', '7', 'pwsh.exe'));
  return names.filter((item) => {
    try {
      return fs.existsSync(item);
    } catch {
      return false;
    }
  });
}

/**
 * Other profiles, the AppData folder, and the host temp directory.
 * A deny is dropped only when it overlaps a read-write grant. The agent folder lives under
 * the current profile, so that profile is not denied: denying it breaks realpath of the
 * working directory. Read-only children are not a reason to drop a deny. Measured: denying
 * `%APPDATA%` (the Roaming folder) does not stop `readdir` of it, and denying its parent
 * (`...\AppData`) does (`EPERM` for the listing and for a file inside it). The Copilot
 * install is under that parent on this PC; a read-only grant of the install still lets
 * `copilot --version` and `copilot -p` run, and realpath of the agent folder stays ok.
 */
function profileDenyPaths(readwrite: readonly string[]): string[] {
  const found: string[] = [];
  const mine = process.env.USERPROFILE ? path.resolve(process.env.USERPROFILE) : '';
  const usersRoot = mine ? path.dirname(mine) : '';
  if (usersRoot) {
    try {
      for (const entry of fs.readdirSync(usersRoot, { withFileTypes: true })) {
        // Junctions count too: measured, `C:\Users\All Users` (a junction to ProgramData) stayed listable
        // while it was skipped as "not a directory".
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const full = path.resolve(usersRoot, entry.name);
        if (mine && full.toLowerCase() === mine.toLowerCase()) continue;
        found.push(full);
      }
    } catch {
      // The users directory is unreadable. The default deny still applies.
    }
  }
  // Parent of Roaming and Local. Denying those two folders themselves does not stop
  // readdir; denying this parent does. Do not take the parent of TEMP: that can be
  // the Windows directory, and a deny there blocks DLL load.
  for (const extra of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    if (!extra) continue;
    const resolved = path.resolve(extra);
    found.push(resolved);
    const parent = path.dirname(resolved);
    if (parent !== resolved) found.push(parent);
  }
  for (const extra of [process.env.TEMP, process.env.TMP, os.tmpdir()]) {
    if (extra) found.push(path.resolve(extra));
  }
  // Machine-wide app data (the target of `C:\Users\All Users`).
  for (const extra of [process.env.ProgramData, process.env.ALLUSERSPROFILE]) {
    if (extra) found.push(path.resolve(extra));
  }
  return dedupe(found).filter((item) => !readwrite.some((grant) => overlapsGrant(item, grant)));
}

type OpenProbe = (target: string) => void;

/**
 * Lists one entry of a directory. Throws what Windows answers. A file (the shell programs) throws ENOTDIR and a
 * missing path ENOENT, so their denies stay; only a directory this user may not list throws EPERM.
 */
function openOnce(target: string): void {
  const dir = fs.opendirSync(target);
  try { dir.readSync(); } finally { dir.closeSync(); }
}

/**
 * Whether the signed-in user can open a path. The agent runs as this user with less access, so a deny for a
 * path the user cannot open adds nothing. Measured on Windows 11 build 28000.3779: CreateProcessSecurityEnvironment
 * fails with E_ACCESSDENIED (0x80070005) when one denied path is the `C:\Users\Default User` junction, whose own
 * ACL denies listing to Everyone; build 28000.3501 accepted the same request. An unelevated user cannot open that
 * junction, so it is left out here. An elevated one can, so runtime.ts also tests the rules one by one when
 * Windows refuses the container (withoutDenies). A path that is missing or fails for another reason is kept.
 */
export function userCanOpen(target: string, open: OpenProbe = openOnce): boolean {
  try {
    open(target);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return code !== 'EPERM' && code !== 'EACCES';
  }
}

export function buildIsolationPolicy(input: IsolationPolicyInput, open: OpenProbe = openOnce): IsolationPolicy {
  // Least privilege: the agent has no shell, so it needs no tool folders from PATH. Read-only access is only the
  // Copilot CLI's own install folder (plus any explicit extras, e.g. Node for a smoke command). Read-write is only
  // the per-run agent folder. input.toolPaths and input.tempPaths are accepted for compatibility and are not granted:
  // a host-temp grant was measured to allow a write outside the agent folder. TEMP inside the container points at
  // the agent folder instead.
  void input.toolPaths;
  void input.tempPaths;
  void input.egressCidrs;
  const readwritePaths = dedupe([input.agentDir]);
  const writable = new Set(readwritePaths.map((item) => item.toLowerCase()));
  const readonlyPaths = dedupe([
    input.copilotInstallDir,
    ...(input.extraReadonly ?? []),
  ]).filter((item) => !writable.has(item.toLowerCase()));
  // enumeratePaths is stat and list only. Measured on this PC: it lets `fs.realpathSync` lstat the
  // volume root, and a file outside the agent folder stays EPERM. readonlyPaths of the same root
  // allowed that file to be read, so the root is not added there.
  const enumeratePaths = volumeRoots([
    input.agentDir,
    input.copilotInstallDir,
    ...(input.extraReadonly ?? []),
  ]).filter((item) => !writable.has(item.toLowerCase()));
  const denyCandidates = dedupe([...shellDenyPaths(), ...profileDenyPaths(readwritePaths)]);
  const deniedPaths = denyCandidates.filter((item) => userCanOpen(item, open));
  const leftOutDenies = denyCandidates.filter((item) => !deniedPaths.includes(item)).map((item) => ({ path: item, why: CLOSED_TO_USER }));

  return {
    containment: { type: 'processcontainer' },
    workingDirectory: path.resolve(input.agentDir),
    timeoutMs: input.timeoutMs,
    filesystem: { readonlyPaths, readwritePaths, deniedPaths },
    leftOutDenies,
    enumeratePaths,
    network: {
      // No allow or deny rules. MXC rejects a networkProxy when direct rules are present.
      // Measured: with this proxy set, TCP to 127.0.0.1 ports other than the proxy is EACCES.
      egress: { default: 'deny' },
      // Measured: networkProxy requires ingress.default allow and hostLoopback allow.
      // hostLoopback deny blocks the proxy as well. The proxy is what limits loopback ports.
      ingress: { default: 'allow', hostLoopback: 'allow' },
      runtimeConfig: { networkProxy: input.proxyUrl },
    },
    // disable:true is DisallowWin32kSystemCalls. Measured on this PC: node.exe and
    // copilot.exe then exit 0xC0000142 (STATUS_DLL_INIT_FAILED) before main, with
    // or without a System32 grant. Clipboard stays none and input injection stays denied.
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
    brokerPort: input.brokerPort,
    routerPort: input.routerPort,
  };
}

/** The same policy without deny rules Windows refused to apply. Every other rule is unchanged. */
export function withoutDenies(policy: IsolationPolicy, refused: readonly string[]): IsolationPolicy {
  const drop = new Set(refused.map((item) => path.resolve(item).toLowerCase()));
  const keep = (policy.filesystem.deniedPaths ?? []).filter((item) => !drop.has(path.resolve(item).toLowerCase()));
  const gone = (policy.filesystem.deniedPaths ?? []).filter((item) => drop.has(path.resolve(item).toLowerCase()));
  return {
    ...policy,
    filesystem: { ...policy.filesystem, deniedPaths: keep },
    leftOutDenies: [...policy.leftOutDenies, ...gone.map((item) => ({ path: item, why: REFUSED_BY_WINDOWS }))],
  };
}

export function describeIsolationPolicy(policy: IsolationPolicy, brokerUrl: string): string {
  const fsPolicy = policy.filesystem;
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
    'filesystem denied: shell executables, other profile directories, the AppData folder (parent of Roaming and Local), and host temp',
    ...(policy.leftOutDenies.length > 0
      ? ['filesystem deny rules left out:', ...policy.leftOutDenies.map((item) => `  ${item.path} (${item.why})`)]
      : []),
    'filesystem: every other path is denied',
    'network egress default: deny',
    'network egress allow: none (direct TCP is denied, including other loopback ports)',
    `network filter proxy: ${policy.network.runtimeConfig?.networkProxy ?? '(missing)'}`,
    `network filter proxy forwards loopback HTTP only to broker port ${policy.brokerPort}${policy.routerPort !== undefined ? ` and router port ${policy.routerPort}` : ''}`,
    'network filter proxy CONNECT: tcp/443 to the pinned Copilot hosts only',
    `network egress hosts resolved at launch: ${COPILOT_EGRESS_HOSTS.join(', ')}`,
    'network ingress: default allow (required by the process-container proxy; the proxy is the port filter)',
    'network host loopback: allow (required so the container can reach the filter proxy; direct loopback TCP stays denied)',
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
    proxyUrl: 'http://127.0.0.1:<filter-port>',
    egressCidrs: [],
    routerPort: input.localRouterPort,
    timeoutMs: input.timeBudgetMin * 60_000,
  });
  const text = describeIsolationPolicy(policy, 'http://127.0.0.1:<port>/mcp');
  return text
    .replace('broker port 0', 'broker port <broker port>')
    .replace('timeoutMs: ' + String(input.timeBudgetMin * 60_000), `timeoutMs: the attempt limit (build budget ${input.timeBudgetMin} minutes)`);
}
