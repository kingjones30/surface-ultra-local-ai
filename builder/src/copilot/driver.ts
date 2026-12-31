import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { rollbackFloor } from '../journal.js';
import { AGENT_TOKEN_VARIABLE, githubTokenFromHost } from '../mxc/home.js';
import { findCopilotCli } from '../mxc/runtime.js';
import { scriptEnv, toolPath } from '../tools/system-tools.js';
import {
  buildCopilotArgs,
  buildMcpConfig,
  buildProvidersConfig,
  formatCopilotCommand,
  MCP_CONFIG_FILENAME,
  PROVIDERS_CONFIG_FILENAME,
  type ProvidersConfig,
} from './command.js';

export interface CopilotRunRequest {
  /** Directory Copilot uses as -C. The MCP config is not written here. */
  cwd: string;
  model: string;
  prompt: string;
  /** Absolute path to builder/dist/server.js. */
  serverJs: string;
  repoRoot: string;
  /** Kill the process we started after this many milliseconds. */
  timeoutMs: number;
  /** When set, write providers.json and point COPILOT_PROVIDERS_CONFIG at it. */
  localProvider?: ProvidersConfig;
  /** Executable name. Default `copilot`. */
  command?: string;
}

export interface CopilotRunResult {
  commandLine: string;
  args: string[];
  exitCode: number | null;
  timedOut: boolean;
  toolCalls: number;
  summary: string;
  error?: string;
}

const STDOUT_CAP = 2_000_000;

export function prepareCopilotRun(request: CopilotRunRequest): { args: string[]; commandLine: string; env: NodeJS.ProcessEnv } {
  fs.mkdirSync(request.cwd, { recursive: true });
  const mcpPath = path.join(request.cwd, MCP_CONFIG_FILENAME);
  fs.writeFileSync(mcpPath, `${JSON.stringify(buildMcpConfig(request.serverJs, request.repoRoot, rollbackFloor()), null, 2)}\n`, 'utf8');
  // Same rule as the contained run: Copilot gets COPILOT_GITHUB_TOKEN and no other token or key, and never
  // ELECTRON_RUN_AS_NODE (scriptEnv drops both).
  const env = scriptEnv();
  const githubToken = githubTokenFromHost();
  if (githubToken) env[AGENT_TOKEN_VARIABLE] = githubToken;
  let envPrefix: string | undefined;
  if (request.localProvider) {
    const providersPath = path.join(request.cwd, PROVIDERS_CONFIG_FILENAME);
    fs.writeFileSync(providersPath, `${JSON.stringify(request.localProvider, null, 2)}\n`, 'utf8');
    env.COPILOT_PROVIDERS_CONFIG = providersPath;
    envPrefix = `COPILOT_PROVIDERS_CONFIG=${providersPath}`;
  }
  const args = buildCopilotArgs({ cwd: request.cwd, model: request.model, prompt: request.prompt, localProvider: request.localProvider });
  return { args, commandLine: formatCopilotCommand(args, envPrefix), env };
}

export function localProviderForRecipe(input: {
  recipeId: string;
  displayName: string;
  routerBase: string;
  maxPromptTokens: number;
  vision: boolean;
}): ProvidersConfig {
  const base = input.routerBase.endsWith('/') ? input.routerBase.slice(0, -1) : input.routerBase;
  return buildProvidersConfig({
    recipeId: input.recipeId,
    displayName: input.displayName,
    baseUrl: `${base}/v1`,
    maxPromptTokens: input.maxPromptTokens,
    vision: input.vision,
  });
}

/** Count tool.execution_start records in Copilot's JSONL stdout. Other lines do not count. */
export function countToolCalls(stdout: string): number {
  let n = 0;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as { type?: string; event?: { type?: string } };
      if (obj.type === 'tool.execution_start' || obj.event?.type === 'tool.execution_start') n += 1;
    } catch {
      // Not a JSON record.
    }
  }
  return n;
}

export function summarizeCopilotOutput(stdout: string, stderr: string, timedOut: boolean, error?: string): string {
  const messages: string[] = [];
  const sessionErrors: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as { type?: string; data?: { content?: unknown; message?: unknown }; content?: unknown };
      // Copilot's own reason when a turn cannot run, e.g. `Execution failed: Model "x" is not available.` (CLI 1.0.125).
      if (obj.type === 'session.error' && typeof obj.data?.message === 'string' && obj.data.message.trim()) {
        sessionErrors.push(obj.data.message.trim());
        continue;
      }
      if (obj.type !== 'assistant.message') continue;
      const content = obj.data?.content ?? obj.content;
      if (typeof content === 'string' && content.trim()) messages.push(content.trim());
    } catch {
      // Not a JSON record.
    }
  }
  if (messages.length > 0) return clip(messages[messages.length - 1]!);
  if (sessionErrors.length > 0) return clip(`Copilot: ${sessionErrors[sessionErrors.length - 1]!}`);
  if (error) return clip(error);
  if (timedOut) return 'Copilot timed out before it exited';
  const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
  return tail ? clip(tail) : 'Copilot exited with no assistant message';
}

export const COPILOT_NOT_FOUND_SUMMARY =
  'The GitHub Copilot CLI was not found. Install it from Essentials, then run the build again.';
// The CLI prints the same advice for no token and for a token GitHub rejects (expired, deleted, cut short).
export const COPILOT_NOT_SIGNED_IN_SUMMARY =
  'GitHub Copilot could not sign in for Build with Copilot: there is no sign-in, or GitHub no longer accepts it. On Build with Copilot, sign out, press Sign in with GitHub, then run the build again.';

/**
 * Copilot ran but never reached the builder's MCP server, so it had no tools and could change nothing. Measured
 * 2026-12-11: Copilot CLI 1.0.125 got 403 from the sandbox proxy and answered "the super-ultra-builder MCP tools
 * aren't available in this session" on every attempt. Super Ultra decides this from the broker's own request count,
 * never from Copilot's words.
 */
export const COPILOT_TOOLS_UNREACHABLE_SUMMARY =
  'Copilot started but could not reach Super Ultra\'s builder tools, so it changed nothing. This is a Super Ultra problem, not your model or your settings: check for a Super Ultra update, then run the build again.';

/**
 * A contained attempt whose broker counted no MCP request never had tools: Copilot then says so in its own words, or
 * says nothing, and another attempt would end the same way. An attempt that never started or ran out of time already
 * says why, and is returned as it is.
 */
export function withToolsReachedCheck(result: CopilotRunResult, mcpRequests: number): CopilotRunResult {
  if (mcpRequests > 0 || result.toolCalls > 0 || result.timedOut) return result;
  if (result.exitCode === null && result.error) return result;
  const error = result.error ? `${result.error} ${COPILOT_TOOLS_UNREACHABLE_SUMMARY}` : COPILOT_TOOLS_UNREACHABLE_SUMMARY;
  return { ...result, error };
}

/** Copilot never started (missing CLI or signed out) or never reached its tools, so re-measuring only burns the budget. */
export function copilotStartFailureSummary(text: string | undefined): string | null {
  if (!text) return null;
  if (/Copilot CLI was not found/i.test(text) || /copilot was not found on PATH/i.test(text)) {
    return COPILOT_NOT_FOUND_SUMMARY;
  }
  if (
    /No authentication information found/i.test(text) ||
    // What Copilot CLI 1.0.124 prints with no sign-in (measured on a Surface, inside the sandbox).
    /run the '\/login' command|Set the COPILOT_GITHUB_TOKEN/i.test(text) ||
    /not (signed|logged) in/i.test(text) ||
    /Bad credentials/i.test(text) ||
    /\b401 Unauthorized\b|\bstatus(?: code)?:? 401\b/i.test(text)
  ) {
    return COPILOT_NOT_SIGNED_IN_SUMMARY;
  }
  if (text.includes(COPILOT_TOOLS_UNREACHABLE_SUMMARY)) return COPILOT_TOOLS_UNREACHABLE_SUMMARY;
  return null;
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 400 ? `${oneLine.slice(0, 400)}…` : oneLine;
}

function stopProcess(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    // Without a listener a failed taskkill spawn is an uncaught exception that ends the build.
    const killer = spawn(toolPath('taskkill'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => undefined);
    return;
  }
  child.kill('SIGTERM');
}

export async function runCopilot(request: CopilotRunRequest): Promise<CopilotRunResult> {
  const prepared = prepareCopilotRun(request);
  // The same lookup as the contained run: the real install first, never VS Code's shim or an npm .cmd (which spawn
  // without a shell cannot start, and libuv reported as plain "not found").
  const command = request.command ?? findCopilotCli() ?? 'copilot';
  if (request.timeoutMs <= 0) {
    return {
      commandLine: prepared.commandLine,
      args: prepared.args,
      exitCode: null,
      timedOut: true,
      toolCalls: 0,
      summary: 'No time left in the build budget',
    };
  }
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let spawnError: string | undefined;
    const child = spawn(command, prepared.args, {
      cwd: request.cwd,
      env: prepared.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let drain: ReturnType<typeof setTimeout> | undefined;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drain) clearTimeout(drain);
      if (giveUp) clearTimeout(giveUp);
      const error = spawnError;
      resolve({
        commandLine: prepared.commandLine,
        args: prepared.args,
        exitCode,
        timedOut,
        toolCalls: countToolCalls(stdout),
        summary: summarizeCopilotOutput(stdout, stderr, timedOut, error),
        error,
      });
    };
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      stopProcess(child);
      // If taskkill could not stop it (access denied, or taskkill itself failed) neither 'exit' nor 'close' comes:
      // settle anyway so the build moves on within its budget, as runProcess does.
      giveUp = setTimeout(() => {
        finish(null);
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 5000);
      giveUp.unref?.();
    }, request.timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < STDOUT_CAP) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < STDOUT_CAP) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      spawnError = err.message;
      finish(null);
    });
    // A program Copilot started (an MCP server, a shell tool) can outlive it and keep the inherited pipes open, so
    // 'close' would never fire. Settle on Copilot's own exit after a short grace period to drain its output, as
    // runProcess in run-script.ts does.
    child.on('exit', (code) => {
      drain = setTimeout(() => {
        finish(code);
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 1500);
    });
    child.on('close', (code) => finish(code));
  });
}
