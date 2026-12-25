// The local agent's question-and-answer round trip.
//
// The model never calls tools. The program builds one menu prompt (prompt.ts), a small
// script asks the builder model for the picked number, and the program runs the action.
// The script runs inside the same MXC container Copilot runs in today: network limited
// to the filter proxy, the router reached only through it (`/router` path). No GitHub
// sign-in, no Copilot CLI. Host fallback exists only for --allow-unsandboxed.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { executeContained } from '../mxc/runtime.js';
import { windowsCommand } from '../mxc/command-line.js';
import { cleanupCopilotDirs, containerEnvironment, prepareCopilotDirs } from '../mxc/home.js';
import { startFilterProxy } from '../mxc/filter-proxy.js';
import { scriptEnv } from '../tools/system-tools.js';

/** A local build needs no internet: the local proxy starts with no egress pins. */
export function localProxyPins(): Record<string, readonly string[]> {
  return {};
}

/**
 * Reads one JSON object from stdin and asks the router for one constrained answer.
 * Single quotes only, so the Windows command-line quoter does not rewrite it.
 * Prints the chat-completions response body to stdout. Anything else is a failure:
 * stderr starts with ASK: and the exit is 2 (bad input), 3 (router unreachable or
 * refused) or 1 (the spawn itself failed).
 */
export const ASK_SCRIPT = [
  "const http=require('node:http');",
  "const https=require('node:https');",
  "let b='';",
  "process.stdin.on('data',(c)=>{b+=c});",
  "process.stdin.on('end',()=>{",
  'let s;',
  "try{s=JSON.parse(b)}catch(e){process.stderr.write('ASK:bad input');process.exit(2);return}",
  'if(!s||typeof s.baseUrl!==\'string\'||typeof s.model!==\'string\'||typeof s.prompt!==\'string\'){process.stderr.write(\'ASK:bad input\');process.exit(2);return}',
  'let u;',
  "try{u=new URL(s.baseUrl+'/chat/completions')}catch(e){process.stderr.write('ASK:bad input');process.exit(2);return}",
  'const lib=u.protocol===\'https:\'?https:http;',
  'const body={model:s.model,messages:[{role:\'user\',content:s.prompt}],temperature:0,max_tokens:s.maxTokens||200,response_format:s.schema,stream:false,chat_template_kwargs:{enable_thinking:s.enableThinking===true}};',
  'if(s.reasoningEffort)body.reasoning_effort=s.reasoningEffort;',
  'if(s.thinkingBudget!==undefined&&s.thinkingBudget!==null)body.thinking_budget_tokens=s.thinkingBudget;',
  'const text=JSON.stringify(body);',
  'const req=lib.request({hostname:u.hostname,port:u.port||80,path:u.pathname+(u.search||\'\'),method:\'POST\',headers:{\'content-type\':\'application/json\',\'content-length\':Buffer.byteLength(text)},timeout:120000},(res)=>{',
  "let out='';",
  "res.on('data',(c)=>{out+=c});",
  "res.on('end',()=>{if(res.statusCode!==200){process.stderr.write('ASK:HTTP '+res.statusCode);process.exit(3);return}process.stdout.write(out)})});",
  "req.on('timeout',()=>{req.destroy();process.stderr.write('ASK:timeout');process.exit(3)});",
  "req.on('error',(e)=>{process.stderr.write('ASK:'+String(e&&e.message||e));process.exit(3)});",
  'req.write(text);',
  'req.end();',
  '});',
].join('');

export function askCommand(nodePath: string): string {
  return windowsCommand([nodePath, '-e', ASK_SCRIPT]);
}

export interface AskPayload {
  baseUrl: string;
  model: string;
  prompt: string;
  maxTokens: number;
  schema: Record<string, unknown>;
  /** Guided picks from guidedThinking(): effort and budget sent only when set. */
  reasoningEffort?: string;
  enableThinking?: boolean;
  thinkingBudget?: number;
}

export interface AskResult {
  /** The raw response body from the router (JSON). Empty when the ask failed. */
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Plain reason when the builder model could not be reached. */
  error?: string;
}

const ASK_OUT_CAP = 200_000;

function stopProcess(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  child.kill();
}

export async function runHostAsk(payload: AskPayload, routerBase: string, timeoutMs: number): Promise<AskResult> {
  if (timeoutMs <= 0) {
    return { stdout: '', stderr: '', exitCode: null, timedOut: true, error: 'No time left in the build budget' };
  }
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let spawnError: string | undefined;
    const child = spawn(process.execPath, ['-e', ASK_SCRIPT], {
      // No tokens or keys: the host script talks to the router and the broker only (scriptEnv drops *_TOKEN/*_KEY).
      env: { ...scriptEnv(), ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const error = spawnError ?? askError(stdout, stderr, timedOut, exitCode);
      resolve({ stdout, stderr, exitCode, timedOut, error });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stopProcess(child);
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < ASK_OUT_CAP) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < ASK_OUT_CAP) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      spawnError = err.message;
      finish(null);
    });
    child.on('close', (code) => finish(code));
    try {
      child.stdin?.end(JSON.stringify({ ...payload, baseUrl: `${routerBase.replace(/\/+$/, '')}/v1` }), 'utf8');
    } catch (err) {
      spawnError = err instanceof Error ? err.message : String(err);
      finish(null);
    }
  });
}

export interface ContainedAskRequest {
  cwd: string;
  model: string;
  prompt: string;
  maxTokens: number;
  schema: Record<string, unknown>;
  timeoutMs: number;
  brokerPort: number;
  routerPort: number;
  /** Guided picks from guidedThinking(). The script sends 'none' / false when omitted. */
  reasoningEffort?: string;
  enableThinking?: boolean;
  thinkingBudget?: number;
}

function askError(stdout: string, stderr: string, timedOut: boolean, exitCode: number | null): string | undefined {
  if (timedOut) return undefined;
  if (stderr.startsWith('ASK:')) return `The builder model could not be reached (${stderr.slice(4, 200)}).`;
  if (exitCode === null || exitCode === 0) return undefined;
  if (stdout) return undefined;
  const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
  return tail ? `The builder model could not be reached (${tail.slice(0, 200)}).` : 'The builder model gave no answer.';
}

/**
 * One menu question inside the MXC container. The ask script reaches the router only
 * through the filter proxy (`/router` path); direct loopback and egress stay denied,
 * exactly like a Copilot attempt.
 */
export async function runContainedAsk(request: ContainedAskRequest): Promise<AskResult> {
  if (request.timeoutMs <= 0) {
    return { stdout: '', stderr: '', exitCode: null, timedOut: true, error: 'No time left in the build budget' };
  }
  const agentDir = path.resolve(request.cwd);
  // No egress pins: a local build must not reach the internet at all.
  const proxy = await startFilterProxy({
    brokerPort: request.brokerPort,
    routerPort: request.routerPort,
    pins: localProxyPins(),
  });
  let dirs: ReturnType<typeof prepareCopilotDirs> | undefined;
  try {
    dirs = prepareCopilotDirs(agentDir);
    const environment = containerEnvironment(
      dirs,
      [path.dirname(process.execPath), process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : ''],
    );
    const stdin = JSON.stringify({
      baseUrl: `${proxy.url}/router/v1`,
      model: request.model,
      prompt: request.prompt,
      maxTokens: request.maxTokens,
      schema: request.schema,
      ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
      ...(request.enableThinking !== undefined ? { enableThinking: request.enableThinking } : {}),
      ...(request.thinkingBudget !== undefined ? { thinkingBudget: request.thinkingBudget } : {}),
    });
    const outcome = await executeContained({
      command: askCommand(process.execPath),
      agentDir,
      brokerPort: request.brokerPort,
      timeoutMs: request.timeoutMs,
      environment,
      routerPort: request.routerPort,
      stdin,
      filterProxy: proxy,
    });
    const timedOut = outcome.timedOut;
    const error = askError(outcome.stdout, outcome.stderr, timedOut, outcome.exitCode);
    return { stdout: outcome.stdout, stderr: outcome.stderr, exitCode: outcome.exitCode, timedOut, error };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { stdout: '', stderr: message, exitCode: null, timedOut: false, error: `The contained ask did not start (${message.slice(0, 200)}).` };
  } finally {
    await proxy.close();
    if (dirs) cleanupCopilotDirs(agentDir, dirs);
  }
}
