// standards/default.json merged with standards/recipes/<id>.json. Per-recipe values win.
import fs from 'node:fs';
import path from 'node:path';
import type { GateId, Standard } from '../types.js';

export const GATE_ORDER: GateId[] = [
  'files', 'router', 'load', 'chat', 'prompt-cache', 'speed', 'quality', 'long-answer', 'copilot',
];

const GATE_SET = new Set<string>(GATE_ORDER);
const SPEED_KINDS = new Set(['prose', 'codeEdit', 'longPrompt']);

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Standard field ${label} must be a finite number.`);
  return v;
}

function expectTokS(v: unknown, label: string): Standard['expectedTokS'] {
  if (v === undefined) return {};
  if (!isRecord(v)) throw new Error(`Standard field ${label} must be an object.`);
  const out: Standard['expectedTokS'] = {};
  for (const [key, value] of Object.entries(v)) {
    if (!SPEED_KINDS.has(key)) throw new Error(`Standard field ${label}.${key} is not a speed kind.`);
    const n = num(value, `${label}.${key}`);
    out[key as keyof Standard['expectedTokS']] = n;
  }
  return out;
}

/** Compiles a standard regex. A leading `(?i)` becomes the `i` flag, which JavaScript does not accept inline. */
export function compileExpect(pattern: string): RegExp {
  const flag = /^\(\?([a-z]+)\)/.exec(pattern);
  if (!flag) return new RegExp(pattern);
  return new RegExp(pattern.slice(flag[0].length), flag[1]);
}

function fixedAnswers(v: unknown): Standard['quality']['fixedAnswers'] {
  if (!Array.isArray(v) || v.length === 0) throw new Error('Standard field quality.fixedAnswers must be a non-empty list.');
  return v.map((item, i) => {
    if (!isRecord(item) || typeof item.prompt !== 'string' || typeof item.expectRegex !== 'string') {
      throw new Error(`Standard field quality.fixedAnswers[${i}] must have prompt and expectRegex strings.`);
    }
    try { compileExpect(item.expectRegex); } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Standard field quality.fixedAnswers[${i}].expectRegex does not compile: ${msg}`);
    }
    return { prompt: item.prompt, expectRegex: item.expectRegex };
  });
}

function gatesOf(v: unknown): GateId[] {
  if (!Array.isArray(v) || v.length === 0) throw new Error('Standard field gates must be a non-empty list.');
  return v.map((id) => {
    if (typeof id !== 'string' || !GATE_SET.has(id)) throw new Error(`Unknown gate '${String(id)}' in standards.`);
    return id as GateId;
  });
}

function asStandard(value: unknown, label: string): Standard {
  if (!isRecord(value)) throw new Error(`${label} must be a JSON object.`);
  const quality = isRecord(value.quality) ? value.quality : {};
  return {
    promptCacheReuseMin: num(value.promptCacheReuseMin, 'promptCacheReuseMin'),
    speedMinRatio: num(value.speedMinRatio, 'speedMinRatio'),
    loadTimeoutSec: num(value.loadTimeoutSec, 'loadTimeoutSec'),
    expectedTokS: expectTokS(value.expectedTokS, 'expectedTokS'),
    quality: {
      fixedAnswers: fixedAnswers(quality.fixedAnswers),
      vision: Boolean(quality.vision),
      toolCall: Boolean(quality.toolCall),
    },
    gates: gatesOf(value.gates),
  };
}

/** Merge the default standard with one recipe file. Missing recipe file keeps the default. */
export function loadStandard(recipe: string, repoRoot: string): Standard {
  const dir = path.join(repoRoot, 'standards');
  const basePath = path.join(dir, 'default.json');
  if (!fs.existsSync(basePath)) throw new Error(`Standard not found: ${basePath}`);
  const base = readJson(basePath);
  const recipesDir = path.join(dir, 'recipes');
  const recipePath = path.resolve(recipesDir, `${recipe}.json`);
  const rel = path.relative(recipesDir, recipePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Invalid recipe id '${recipe}'.`);
  if (!fs.existsSync(recipePath)) return asStandard(base, 'standards/default.json');
  const over = readJson(recipePath);
  if (!isRecord(base) || !isRecord(over)) throw new Error('Standards files must be JSON objects.');
  const baseQuality = isRecord(base.quality) ? base.quality : {};
  const overQuality = isRecord(over.quality) ? over.quality : {};
  const merged = {
    promptCacheReuseMin: over.promptCacheReuseMin ?? base.promptCacheReuseMin,
    speedMinRatio: over.speedMinRatio ?? base.speedMinRatio,
    loadTimeoutSec: over.loadTimeoutSec ?? base.loadTimeoutSec,
    expectedTokS: { ...expectTokS(base.expectedTokS, 'expectedTokS'), ...expectTokS(over.expectedTokS, 'expectedTokS') },
    quality: {
      fixedAnswers: overQuality.fixedAnswers ?? baseQuality.fixedAnswers,
      vision: overQuality.vision ?? baseQuality.vision,
      toolCall: overQuality.toolCall ?? baseQuality.toolCall,
    },
    gates: over.gates ?? base.gates,
  };
  return asStandard(merged, `standards/recipes/${recipe}.json`);
}
