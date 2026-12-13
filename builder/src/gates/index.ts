// Measured gates. The harness decides; a gate passes only on a measurement.
import fs from 'node:fs';
import path from 'node:path';
import { getRecipe, loadSettings } from '../settings.js';
import type { GateId, GateProgressCallback, GateReport, GateResult, RecipeId } from '../types.js';
import { gateCopilot } from './copilot.js';
import { gateFiles } from './files.js';
import { GATE_ORDER, loadStandard } from './standard.js';
import {
  gateChat, gateLoad, gateLongAnswer, gatePromptCache, gateQuality, gateRouter, gateSpeed, type GateCtx,
} from './service.js';
import { gateResult } from './util.js';

const GATE_SET = new Set<string>(GATE_ORDER);

/** A later gate does not run when the gate it depends on has not passed, and the run stops there. */
const PREREQ: Partial<Record<GateId, GateId>> = {
  load: 'router',
  speed: 'load',
};

function resolveGates(requested: GateId[] | undefined, fallback: GateId[]): GateId[] {
  const list = requested ?? fallback;
  for (const id of list) {
    if (!GATE_SET.has(id)) throw new Error(`Unknown gate '${id}'.`);
  }
  return list;
}

async function runOne(id: GateId, ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  try {
    switch (id) {
      case 'files': return await gateFiles(ctx.recipe, ctx.settings);
      case 'router': return await gateRouter(ctx);
      case 'load': return await gateLoad(ctx);
      case 'chat': return await gateChat(ctx);
      case 'prompt-cache': return await gatePromptCache(ctx);
      case 'speed': return await gateSpeed(ctx);
      case 'quality': return await gateQuality(ctx);
      case 'long-answer': return await gateLongAnswer(ctx);
      case 'copilot': return gateCopilot(ctx);
      default: return gateResult(id, 'fail', {}, {}, `Failed: unknown gate ${id}.`, started);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return gateResult(id, 'fail', {}, {}, `Failed: ${message}.`, started);
  }
}

function appendLog(stateDir: string, report: GateReport): void {
  fs.mkdirSync(stateDir, { recursive: true });
  const summary = report.gates.map((gate) => `${gate.id}=${gate.status}`).join(' ');
  const line = `${report.finishedAt} ${report.recipe} ${report.pass ? 'PASS' : 'FAIL'} ${summary}\n`;
  fs.appendFileSync(path.join(stateDir, 'builder.log'), line, 'utf8');
}

export async function runGates(
  recipe: RecipeId,
  opts: { gates?: GateId[]; strictSpeed?: boolean; onGate?: GateProgressCallback } = {},
): Promise<GateReport> {
  const startedAt = new Date().toISOString();
  const settings = loadSettings();
  const entry = getRecipe(recipe, settings);
  const standard = loadStandard(recipe, settings.repoRoot);
  const gates = resolveGates(opts.gates, standard.gates);
  const total = gates.length;
  const loadIndex = gates.indexOf('load');
  const ctx: GateCtx = {
    recipe: entry,
    settings,
    standard,
    strictSpeed: opts.strictSpeed === true,
    onLoadProgress: opts.onGate && loadIndex >= 0
      ? (elapsedSec) => opts.onGate?.({ id: 'load', status: 'start', index: loadIndex, total, detail: `Loading ${elapsedSec} s`, elapsedSec })
      : undefined,
  };
  const results: GateResult[] = [];
  const status = new Map<GateId, GateResult['status']>();
  let stopBecause = '';

  for (let index = 0; index < gates.length; index += 1) {
    const id = gates[index];
    if (stopBecause) {
      const skipped = gateResult(id, 'skip', {}, {}, `Skipped: stopped early because ${stopBecause}.`, Date.now());
      results.push(skipped);
      status.set(id, 'skip');
      opts.onGate?.({ id, status: 'skip', index, total, durationMs: skipped.durationMs, detail: skipped.detail });
      continue;
    }
    const need = PREREQ[id];
    if (need && status.get(need) !== 'pass') {
      stopBecause = `${id} requires ${need} to pass`;
      const skipped = gateResult(id, 'skip', {}, {}, `Skipped: ${stopBecause}.`, Date.now());
      results.push(skipped);
      status.set(id, 'skip');
      opts.onGate?.({ id, status: 'skip', index, total, durationMs: skipped.durationMs, detail: skipped.detail });
      continue;
    }
    opts.onGate?.({ id, status: 'start', index, total });
    const result = await runOne(id, ctx);
    results.push(result);
    status.set(id, result.status);
    opts.onGate?.({ id, status: result.status, index, total, durationMs: result.durationMs, detail: result.detail });
  }

  const report: GateReport = {
    recipe,
    startedAt,
    finishedAt: new Date().toISOString(),
    gates: results,
    pass: gates.length > 0 && results.every((gate) => gate.status === 'pass' || gate.status === 'warn'),
  };
  try {
    appendLog(settings.stateDir, report);
  } catch {
    // A log write must not drop a measurement that already finished.
  }
  return report;
}
