// Running the local agent loop: contained by default, host only with --allow-unsandboxed.
//
// The model is reached only through the filter proxy (`/router` path) and every tool
// call goes through the broker's `/mcp` with the per-run bearer token, so the journal,
// rollback, allow-lists and `mcpRequests` count work exactly as for Copilot. Loop code
// never calls tool functions in-process. A local build needs no internet: the proxy
// starts with no egress pins.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { loadSettings, getRecipe, type Settings } from '../settings.js';
import type { GateReport } from '../types.js';
import { startHttpBroker } from '../server.js';
import { startFilterProxy } from '../mxc/filter-proxy.js';
import { cleanupCopilotDirs, containerEnvironment, prepareCopilotDirs } from '../mxc/home.js';
import { executeContained } from '../mxc/runtime.js';
import { agentCommand, AGENT_SCRIPT, parseAgentOutput, type AgentScriptInput, type AgentScriptOutput } from './agentScript.js';
import { openAiTools } from './agentTools.js';
import { buildAgentSystem, buildAgentUser } from './agentPrompt.js';
import { builderContext, fitsTogether, needAt, unloadModel } from './modelSwap.js';
import { localProxyPins } from './ask.js';
import { scriptEnv } from '../tools/system-tools.js';

/** b12974 per-request reasoning controls (tools/server/server-common.cpp ~1625-1690). */
export const AGENT_THINKING_BUDGET_TOKENS = 1024;
export const AGENT_MAX_TOKENS = 2048;
export const AGENT_TURN_CAP = 12;

export interface ThinkingCaps {
  levels: string[] | null;
  rejected: boolean;
}

/** `GET /props?model=<id>`: chat_template_caps with reasoning levels, or null when unreadable. */
export async function probeThinkingCaps(
  fetchImpl: typeof fetch,
  routerBase: string,
  model: string,
  timeoutMs = 15_000,
): Promise<ThinkingCaps> {
  const base = routerBase.replace(/\/+$/, '');
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${base}/props?model=${encodeURIComponent(model)}`, { signal: ctrl.signal });
      if (!res.ok) return { levels: null, rejected: false };
      const json = await res.json().catch(() => null) as { chat_template_caps?: { reasoning_effort_levels?: unknown; reasoning_effort_rejected?: unknown } } | null;
      const caps = json?.chat_template_caps;
      const levels = Array.isArray(caps?.reasoning_effort_levels)
        ? (caps?.reasoning_effort_levels as unknown[]).filter((l): l is string => typeof l === 'string')
        : null;
      return { levels, rejected: caps?.reasoning_effort_rejected === true };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { levels: null, rejected: false };
  }
}

/** Agent-turn reasoning: low effort with a capped budget; only levels the template lists. */
export function agentThinking(caps: ThinkingCaps): { reasoningEffort?: string; enableThinking: boolean; thinkingBudget: number } {
  const picked = caps.levels === null || caps.levels.includes('low') ? 'low' : null;
  return { ...(picked ? { reasoningEffort: picked } : {}), enableThinking: true, thinkingBudget: AGENT_THINKING_BUDGET_TOKENS };
}

export interface AgentRunRequest {
  recipe: string;
  builderModel: string;
  report: GateReport;
  timeoutMs: number;
  budgetGB: number | null;
  unsandboxed?: boolean;
}

export interface AgentRunResult {
  outcome: 'acted' | 'stopped';
  summary: string;
  swaps: number;
  cachedTokens: number | null;
  toolCalls: number;
  reachedGates: boolean;
}

/**
 * Whether the loop measures again. A run that called tools may have fixed something even when the model then
 * stopped talking or hit the turn cap, so the gates decide; only a run that called nothing, or ran out of the
 * build's time, ends the repair.
 */
export function agentOutcome(out: Pick<AgentScriptOutput, 'stop' | 'toolCalls'>): AgentRunResult['outcome'] {
  if (out.stop === 'pass') return 'acted';
  if (out.stop === 'timeout') return 'stopped';
  return out.toolCalls > 0 ? 'acted' : 'stopped';
}

function clip(text: string, n: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > n ? `${oneLine.slice(0, n)}…` : oneLine;
}

const AGENT_OUT_CAP = 2_000_000;

function stopProcess(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  child.kill();
}

async function runHostScript(input: AgentScriptInput, timeoutMs: number): Promise<{ stdout: string; stderr: string; timedOut: boolean }> {
  if (timeoutMs <= 0) return { stdout: '', stderr: '', timedOut: true };
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(process.execPath, ['-e', AGENT_SCRIPT], {
      // No tokens or keys: the host script talks to the router and the broker only (scriptEnv drops *_TOKEN/*_KEY).
      env: { ...scriptEnv(), ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => { timedOut = true; stopProcess(child); }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => { if (stdout.length < AGENT_OUT_CAP) stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { if (stderr.length < AGENT_OUT_CAP) stderr += chunk.toString('utf8'); });
    child.on('error', () => finish());
    child.on('close', () => finish());
    try {
      child.stdin?.end(JSON.stringify(input), 'utf8');
    } catch {
      finish();
    }
  });
}

export async function runAgentAttempt(
  settings: Settings = loadSettings(),
  io: { log: (line: string) => void },
  req: AgentRunRequest,
): Promise<AgentRunResult> {
  const recipe = getRecipe(req.recipe, settings);
  const builder = getRecipe(req.builderModel, settings);
  const stopped = (summary: string, extra?: Partial<AgentRunResult>): AgentRunResult => ({
    outcome: 'stopped', summary, swaps: 0, cachedTokens: null, toolCalls: 0, reachedGates: false, ...extra,
  });

  // Keep both loaded when they fit together; otherwise unload one before loading the other.
  let swaps = 0;
  if (req.budgetGB !== null) {
    const builderNeed = needAt(builder, builderContext(builder));
    const ctxSize: unknown = recipe.preset['ctx-size'];
    const catalogCtx = typeof ctxSize === 'number' ? ctxSize : 32768;
    const targetNeed = needAt(recipe, catalogCtx);
    if (!fitsTogether(builderNeed, targetNeed, req.budgetGB)) {
      io.log(`switching models: ${req.builderModel} (${builderNeed ?? '?'} GB) and ${req.recipe} (${targetNeed ?? '?'} GB) do not fit together in ${req.budgetGB} GB; unloading before each load.`);
      const unloaded = await unloadModel(fetch, settings.routerBase, req.recipe);
      swaps += 1;
      if (!unloaded.ok) io.log(`switching models: unload said: ${clip(unloaded.detail, 160)}`);
    } else {
      io.log(`both models fit in ${req.budgetGB} GB (${builderNeed ?? '?'} + ${targetNeed ?? '?'} GB): no swaps.`);
    }
  }

  const caps = await probeThinkingCaps(fetch, settings.routerBase, req.builderModel);
  if (caps.rejected) io.log('thinking: the template rejected reasoning controls; continuing with plain limits.');
  else if (caps.levels) io.log(`thinking: template lists reasoning levels: ${caps.levels.join(', ') || '(none)'}.`);
  const thinking = agentThinking(caps);
  const tools = openAiTools();
  const input: AgentScriptInput = {
    routerUrl: '',
    brokerUrl: '',
    token: '',
    model: req.builderModel,
    system: buildAgentSystem(recipe),
    user: buildAgentUser(req.report, AGENT_TURN_CAP),
    tools,
    maxTurns: AGENT_TURN_CAP,
    timeoutMs: req.timeoutMs,
    recipe: req.recipe,
    failing: req.report.gates.filter((g) => g.status === 'fail').map((g) => g.id),
    maxTokens: AGENT_MAX_TOKENS,
    ...thinking,
  };

  const parse = (stdout: string, stderr: string, timedOut: boolean): AgentRunResult => {
    if (timedOut) return stopped('The time budget ran out before the builder model finished.', { swaps });
    const parsed = parseAgentOutput(stdout);
    const cached = parsed && parsed.cached.length > 0 ? (parsed.cached[1] ?? parsed.cached[0] ?? null) : null;
    if (cached !== null && cached !== undefined) io.log(`builder model cache: reused ${cached} prompt tokens on turn 2.`);
    else io.log('builder model cache: no cached-token count on turn 2.');
    if (!parsed) {
      const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
      return stopped(clip(tail || 'The builder model gave no usable answer.', 200), { swaps });
    }
    if (parsed.stop === 'pass') return { outcome: 'acted', summary: parsed.summary, swaps: swaps + 1, cachedTokens: cached ?? null, toolCalls: parsed.toolCalls, reachedGates: true };
    return {
      outcome: agentOutcome(parsed),
      summary: clip(parsed.summary, 200),
      swaps: swaps + 1,
      cachedTokens: cached ?? null,
      toolCalls: parsed.toolCalls,
      reachedGates: parsed.reachedGates,
    };
  };

  if (req.unsandboxed) {
    const broker = await startHttpBroker();
    try {
      const out = await runHostScript({ ...input, routerUrl: `${settings.routerBase}/v1`, brokerUrl: broker.url, token: broker.token }, req.timeoutMs);
      return parse(out.stdout, out.stderr, out.timedOut);
    } finally {
      await broker.close();
    }
  }

  const broker = await startHttpBroker();
  try {
    const proxy = await startFilterProxy({ brokerPort: broker.port, routerPort: settings.routerPort, pins: localProxyPins() });
    try {
      const agentDir = path.join(settings.stateDir, 'agent', `${req.recipe}-${req.report.finishedAt.replace(/[:.]/g, '-')}-agent`);
      const dirs = prepareCopilotDirs(agentDir);
      try {
        const environment = containerEnvironment(
          dirs,
          [path.dirname(process.execPath), process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : ''],
        );
        const stdin = JSON.stringify({ ...input, routerUrl: `${proxy.url}/router/v1`, brokerUrl: `${proxy.url}/mcp`, token: broker.token });
        const outcome = await executeContained({
          command: agentCommand(process.execPath),
          agentDir,
          brokerPort: broker.port,
          timeoutMs: req.timeoutMs,
          environment,
          routerPort: settings.routerPort,
          stdin,
          filterProxy: proxy,
        });
        io.log(`builder tools reached: ${broker.mcpRequests()} MCP request(s) this attempt.`);
        return parse(outcome.stdout, outcome.stderr, outcome.timedOut);
      } finally {
        cleanupCopilotDirs(agentDir, dirs);
      }
    } finally {
      await proxy.close();
    }
  } finally {
    await broker.close();
  }
}
