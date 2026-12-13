// Router, load, chat, prompt-cache, speed, quality, and long-answer gates. Each one measures an HTTP result.
import fs from 'node:fs';
import path from 'node:path';
import type { CatalogRecipe, Settings } from '../settings.js';
import type { GateResult, Standard } from '../types.js';
import { benchPrompts, type SpeedKind } from './bench-prompts.js';
import { compileExpect } from './standard.js';
import {
  cachedTokens, clip, errorText, gateResult, isRecord, messageText, modelState, n1, promptTokens, requestJson, sleep,
} from './util.js';

const POLL_MS = 250;
const HEALTH_TIMEOUT_MS = 5_000;
const MODELS_TIMEOUT_MS = 5_000;
const CHAT_TIMEOUT_MS = 120_000;
export const CHAT_MAX_TOKENS = 512;
/**
 * The vision question gets the same room. Measured on the Surface Laptop Ultra with Qwen3.8-27B fast: at 64 tokens it
 * stopped at the limit after 219 characters of reasoning and returned no text; at 512 it answered in 91 tokens.
 */
export const VISION_MAX_TOKENS = 512;
/**
 * The quality gate checks the answer, not how short it is, so a model that thinks first gets room to finish. Measured
 * on the Surface Laptop Ultra with MiniCPM-V 4.7 thinking (2026-12-11): the trip-time question took 536 tokens (880
 * characters of reasoning, then a worked answer) and was cut off at the old 400, so a right answer failed; the
 * weather tool call took 145 tokens. A model that does not think still stops after a few tokens.
 */
export const FIXED_ANSWER_MAX_TOKENS = 2048;
export const TOOL_CALL_MAX_TOKENS = 1024;
const LONG_TIMEOUT_MS = 900_000;

const KIND_KEY: Record<SpeedKind, 'proseTokS' | 'codeEditTokS' | 'longPromptTokS'> = {
  prose: 'proseTokS',
  codeEdit: 'codeEditTokS',
  longPrompt: 'longPromptTokS',
};
const KIND_LABEL: Record<SpeedKind, string> = {
  prose: 'prose',
  codeEdit: 'code edit',
  longPrompt: 'long prompt',
};

export interface GateCtx {
  recipe: CatalogRecipe;
  settings: Settings;
  standard: Standard;
  /** Speed below the bar fails instead of warning (the user asked Copilot to tune speed). */
  strictSpeed?: boolean;
  /** Load gate only: whole seconds spent loading so far, while it still polls. */
  onLoadProgress?: (elapsedSec: number) => void;
}

function baseOf(ctx: GateCtx): string {
  return ctx.settings.routerBase.replace(/\/+$/, '');
}

async function postChat(ctx: GateCtx, body: Record<string, unknown>, timeoutMs: number): Promise<{ status: number; json: unknown }> {
  return requestJson(`${baseOf(ctx)}/v1/chat/completions`, { body, timeoutMs });
}

/** True when config/local-models.ini has a [recipe] section. */
function presetsFileLists(configDir: string, recipe: string): boolean {
  try {
    const text = fs.readFileSync(path.join(configDir, 'local-models.ini'), 'utf8');
    return text.split(/\r?\n/).some((line) => line.trim() === `[${recipe}]`);
  } catch {
    return false;
  }
}

export async function gateRouter(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  const base = baseOf(ctx);
  let health: { status: number; json: unknown };
  try {
    health = await requestJson(`${base}/health`, { timeoutMs: HEALTH_TIMEOUT_MS });
  } catch (e) {
    return gateResult('router', 'fail', { healthOk: false }, { health: 'ok' }, `Router failed: GET /health did not answer (${errorText(e)}).`, started);
  }
  const healthOk = health.status === 200 && isRecord(health.json) && health.json.status === 'ok';
  if (!healthOk) {
    const reported = isRecord(health.json) && typeof health.json.status === 'string' ? ` with status ${health.json.status}` : '';
    return gateResult('router', 'fail', { healthOk: false, httpStatus: health.status }, { health: 'ok' }, `Router failed: GET /health returned HTTP ${health.status}${reported}.`, started);
  }
  let models: { status: number; json: unknown };
  try {
    models = await requestJson(`${base}/models`, { timeoutMs: MODELS_TIMEOUT_MS });
  } catch (e) {
    return gateResult('router', 'fail', { healthOk: true }, { health: 'ok' }, `Router failed: GET /models did not answer (${errorText(e)}).`, started);
  }
  if (models.status !== 200) {
    return gateResult('router', 'fail', { healthOk: true, httpStatus: models.status }, { health: 'ok' }, `Router failed: GET /models returned HTTP ${models.status}.`, started);
  }
  if (modelState(models.json, ctx.recipe.id) === null) {
    const inPresets = presetsFileLists(ctx.settings.configDir, ctx.recipe.id);
    const why = inPresets
      ? `It is in config/local-models.ini, so the running router has an older copy of that file. Call start_router (it asks the router to reload), then start_router with restart true if it is still not listed.`
      : `It is not in config/local-models.ini: a recipe file is missing, or this PC's memory fit left the recipe out (start_router prints "Leaving out ${ctx.recipe.id}"). Check the files gate and the start_router detail.`;
    return gateResult('router', 'fail', { healthOk: true, listed: false, inPresetsFile: inPresets }, { health: 'ok', listed: true }, `Router failed: /health is ok, but ${ctx.recipe.id} is not listed by GET /models. ${why}`, started);
  }
  return gateResult('router', 'pass', { healthOk: true, listed: true }, { health: 'ok', listed: true }, `Router passed: /health is ok and ${ctx.recipe.id} is listed.`, started);
}

async function readModel(ctx: GateCtx): Promise<{ state: string | null; error: string | null }> {
  try {
    const res = await requestJson(`${baseOf(ctx)}/models`, { timeoutMs: MODELS_TIMEOUT_MS });
    if (res.status !== 200) return { state: null, error: `GET /models returned HTTP ${res.status}` };
    return { state: modelState(res.json, ctx.recipe.id), error: null };
  } catch (e) {
    return { state: null, error: errorText(e) };
  }
}

export async function gateLoad(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  const timeoutSec = ctx.standard.loadTimeoutSec;
  const deadline = started + timeoutSec * 1000;
  const threshold = { loadTimeoutSec: timeoutSec };
  let last = await readModel(ctx);
  if (!last.error && last.state === null) {
    return gateResult('load', 'fail', { state: 'missing' }, threshold, `Load failed: the router has no model named '${ctx.recipe.id}'.`, started);
  }
  if (last.state !== 'loaded') {
    try {
      await requestJson(`${baseOf(ctx)}/models/load`, {
        body: { model: ctx.recipe.id },
        timeoutMs: Math.max(1_000, Math.min(30_000, deadline - Date.now())),
      });
    } catch {
      // The starter ignores a failed load POST and keeps polling /models.
    }
    // Reads after the POST decide the outcome. A state seen before the POST is not final.
    let lastElapsedSec = 0;
    while (Date.now() < deadline) {
      last = await readModel(ctx);
      if (last.state === 'loaded' || last.state === 'failed') break;
      const elapsedSec = Math.floor((Date.now() - started) / 1000);
      if (elapsedSec > lastElapsedSec) {
        lastElapsedSec = elapsedSec;
        ctx.onLoadProgress?.(elapsedSec);
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      await sleep(Math.min(POLL_MS, left));
    }
  }
  const seconds = (Date.now() - started) / 1000;
  if (last.state === 'loaded') {
    return gateResult('load', 'pass', { state: 'loaded', seconds }, threshold, `Load passed: ${ctx.recipe.id} reached loaded in ${n1(seconds)} s.`, started);
  }
  if (last.state === 'failed') {
    return gateResult('load', 'fail', { state: last.state, seconds }, threshold, `Load failed: ${ctx.recipe.id} state is failed.`, started);
  }
  const extra = last.error ? ` (${last.error})` : last.state ? ` (last state: ${last.state})` : '';
  return gateResult('load', 'fail', { state: last.state ?? 'timeout', seconds }, threshold, `Load failed: ${ctx.recipe.id} did not reach loaded within ${timeoutSec} s${extra}.`, started);
}

export async function gateChat(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  let res: { status: number; json: unknown };
  try {
    res = await postChat(ctx, {
      model: ctx.recipe.id,
      messages: [{ role: 'user', content: 'Reply with the single word pong.' }],
      // Room for a model that thinks first (Qwen3.8-27B fast spent all of 32 tokens on reasoning and returned
      // no text). A model that does not think still stops after a few tokens.
      max_tokens: CHAT_MAX_TOKENS,
      temperature: 0,
      stream: false,
    }, CHAT_TIMEOUT_MS);
  } catch (e) {
    return gateResult('chat', 'fail', { httpOk: false }, {}, `Chat failed: POST /v1/chat/completions did not answer (${errorText(e)}).`, started);
  }
  if (res.status !== 200) {
    return gateResult('chat', 'fail', { httpStatus: res.status }, {}, `Chat failed: POST /v1/chat/completions returned HTTP ${res.status}.`, started);
  }
  const text = isRecord(res.json) && Array.isArray(res.json.choices) ? messageText(isRecord(res.json.choices[0]) ? (res.json.choices[0] as { message?: unknown }).message : undefined) : '';
  if (!text) {
    return gateResult('chat', 'fail', { empty: true }, { nonEmpty: true }, 'Chat failed: the completion returned empty text.', started);
  }
  return gateResult('chat', 'pass', { empty: false, text: clip(text, 80) }, { nonEmpty: true }, 'Chat passed: the completion returned non-empty text.', started);
}

function cacheScript(): { system: string; first: string; second: string } {
  const rules = Array.from({ length: 60 }, (_, i) => {
    const n = i + 1;
    return `Rule ${n}: when the user asks about topic ${n}, answer in plain English, cite the rule number, and keep the answer under 80 words.`;
  }).join('\n');
  return {
    system: `You are a careful assistant for a home lab.\n${rules}`,
    first: 'What does rule 7 say? One sentence.',
    second: 'And rule 42? One sentence.',
  };
}

export async function gatePromptCache(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  const reuseMin = ctx.standard.promptCacheReuseMin;
  const script = cacheScript();
  const turn1Messages = [
    { role: 'system', content: script.system },
    { role: 'user', content: script.first },
  ];
  let turn1: { status: number; json: unknown };
  try {
    turn1 = await postChat(ctx, {
      model: ctx.recipe.id, messages: turn1Messages, max_tokens: 120, temperature: 0, stream: false,
    }, LONG_TIMEOUT_MS);
  } catch (e) {
    return gateResult('prompt-cache', 'fail', {}, { promptCacheReuseMin: reuseMin }, `Prompt cache failed: turn 1 did not answer (${errorText(e)}).`, started);
  }
  if (turn1.status !== 200) {
    return gateResult('prompt-cache', 'fail', { httpStatus: turn1.status }, { promptCacheReuseMin: reuseMin }, `Prompt cache failed: turn 1 returned HTTP ${turn1.status}.`, started);
  }
  const turn1Prompt = promptTokens(turn1.json);
  const turn1Text = isRecord(turn1.json) && Array.isArray(turn1.json.choices)
    ? messageText(isRecord(turn1.json.choices[0]) ? (turn1.json.choices[0] as { message?: unknown }).message : undefined)
    : '';
  if (turn1Prompt === null) {
    return gateResult('prompt-cache', 'fail', {}, { promptCacheReuseMin: reuseMin }, 'Prompt cache failed: turn 1 did not report usage.prompt_tokens.', started);
  }
  let turn2: { status: number; json: unknown };
  try {
    turn2 = await postChat(ctx, {
      model: ctx.recipe.id,
      messages: [
        ...turn1Messages,
        { role: 'assistant', content: turn1Text },
        { role: 'user', content: script.second },
      ],
      max_tokens: 120,
      temperature: 0,
      stream: false,
    }, LONG_TIMEOUT_MS);
  } catch (e) {
    return gateResult('prompt-cache', 'fail', { turn1PromptTokens: turn1Prompt }, { promptCacheReuseMin: reuseMin }, `Prompt cache failed: turn 2 did not answer (${errorText(e)}).`, started);
  }
  if (turn2.status !== 200) {
    return gateResult('prompt-cache', 'fail', { turn1PromptTokens: turn1Prompt, httpStatus: turn2.status }, { promptCacheReuseMin: reuseMin }, `Prompt cache failed: turn 2 returned HTTP ${turn2.status}.`, started);
  }
  const cached = cachedTokens(turn2.json);
  const turn2Prompt = promptTokens(turn2.json);
  const minCached = reuseMin * turn1Prompt;
  const measured: GateResult['measured'] = { turn1PromptTokens: turn1Prompt, turn2PromptTokens: turn2Prompt ?? -1 };
  if (cached === null) {
    return gateResult('prompt-cache', 'fail', measured, { promptCacheReuseMin: reuseMin, minCachedTokens: minCached }, 'Prompt cache failed: turn 2 did not report cached_tokens or timings.cache_n.', started);
  }
  measured.turn2CachedTokens = cached;
  const threshold = { promptCacheReuseMin: reuseMin, minCachedTokens: minCached };
  if (cached >= minCached) {
    return gateResult('prompt-cache', 'pass', measured, threshold, `Prompt cache passed: turn 2 reused ${cached} tokens, which is at least ${reuseMin} of turn 1's ${turn1Prompt} prompt tokens.`, started);
  }
  return gateResult('prompt-cache', 'fail', measured, threshold, `Prompt cache failed: turn 2 reused ${cached} tokens, below ${reuseMin} of turn 1's ${turn1Prompt} prompt tokens (${n1(minCached)}).`, started);
}

export async function gateSpeed(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  const ratio = ctx.standard.speedMinRatio;
  const expected = ctx.standard.expectedTokS;
  const measured: GateResult['measured'] = {};
  const threshold: GateResult['threshold'] = { speedMinRatio: ratio };
  const failures: string[] = [];
  const slow: string[] = [];
  const notes: string[] = [];
  for (const spec of benchPrompts()) {
    const samples: number[] = [];
    let requestError = '';
    for (let run = 0; run < 2; run += 1) {
      try {
        const res = await postChat(ctx, {
          model: ctx.recipe.id,
          messages: [{ role: 'user', content: spec.prompt }],
          max_tokens: spec.maxTokens,
          cache_prompt: false,
          stream: false,
        }, LONG_TIMEOUT_MS);
        const timings = res.status === 200 && isRecord(res.json) && isRecord(res.json.timings) ? res.json.timings : null;
        const tok = timings && timings.predicted_per_second !== undefined && timings.predicted_per_second !== null
          ? Number(timings.predicted_per_second) : NaN;
        if (Number.isFinite(tok)) samples.push(tok);
        else requestError = res.status !== 200 ? `HTTP ${res.status}` : 'no timings.predicted_per_second';
      } catch (e) {
        requestError = errorText(e);
      }
    }
    const judged = expected[spec.kind] !== undefined;
    const label = KIND_LABEL[spec.kind];
    const key = KIND_KEY[spec.kind];
    if (!samples.length) {
      measured[`${spec.kind}Error`] = requestError || 'request failed';
      if (judged) failures.push(`${label} request failed (${requestError || 'no timings'})`);
      else notes.push(`${label} request failed and was not judged`);
      continue;
    }
    const avg = samples.reduce((sum, n) => sum + n, 0) / samples.length;
    measured[key] = avg;
    measured[`${spec.kind}Runs`] = samples.length;
    if (!judged) {
      notes.push(`${label} ${n1(avg)} tok/s was recorded and not judged`);
      continue;
    }
    const bar = (expected[spec.kind] as number) * ratio;
    threshold[key] = bar;
    if (avg >= bar) notes.push(`${label} ${n1(avg)} tok/s (bar ${n1(bar)})`);
    else slow.push(`${label} ${n1(avg)} tok/s is ${Math.round((1 - avg / bar) * 100)}% below ${n1(bar)} (${ratio} of ${expected[spec.kind]})`);
  }
  // A request that gave no speed at all is a failure. A slow reading is not, unless the user asked to tune speed.
  if (failures.length || (slow.length && ctx.strictSpeed)) {
    return gateResult('speed', 'fail', measured, threshold, `Speed failed: ${[...failures, ...slow].join('; ')}.`, started);
  }
  if (slow.length) {
    return gateResult('speed', 'warn', measured, threshold,
      `Speed is below target: ${slow.join('; ')}. Other apps running or battery power can slow this, so it is not counted as a failure.`, started);
  }
  const recorded = notes.length ? notes.join('; ') : 'no prompt kinds were judged';
  return gateResult('speed', 'pass', measured, threshold, `Speed passed: ${recorded}.`, started);
}

const WEATHER_TOOL = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Get the current weather for a city.',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string', description: 'City name' } },
      required: ['city'],
    },
  },
};

function choiceMessage(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || !Array.isArray(body.choices) || !isRecord(body.choices[0])) return null;
  const message = body.choices[0].message;
  return isRecord(message) ? message : null;
}

function toolCallOk(body: unknown): boolean {
  const message = choiceMessage(body);
  if (!message || !Array.isArray(message.tool_calls)) return false;
  return message.tool_calls.some((call) => {
    if (!isRecord(call) || !isRecord(call.function)) return false;
    if (call.function.name !== 'get_weather') return false;
    const args = call.function.arguments;
    const text = typeof args === 'string' ? args : JSON.stringify(args ?? {});
    return /lisbon/i.test(text);
  });
}

export async function gateQuality(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  const { quality } = ctx.standard;
  const hasProjector = ctx.recipe.files.some((file) => file.role === 'mmproj');
  const runVision = quality.vision && hasProjector;
  const measured: GateResult['measured'] = {};
  const threshold: GateResult['threshold'] = {
    fixedAnswers: quality.fixedAnswers.length,
    vision: runVision,
    toolCall: quality.toolCall,
  };
  const failures: string[] = [];
  let fixedPassed = 0;
  for (let i = 0; i < quality.fixedAnswers.length; i += 1) {
    const item = quality.fixedAnswers[i];
    threshold[`expect${i}`] = item.expectRegex;
    let text = '';
    try {
      const res = await postChat(ctx, {
        model: ctx.recipe.id,
        messages: [{ role: 'user', content: item.prompt }],
        max_tokens: FIXED_ANSWER_MAX_TOKENS,
        temperature: 0,
        stream: false,
      }, 180_000);
      if (res.status !== 200) {
        failures.push(`fixed answer ${i + 1} returned HTTP ${res.status}`);
        measured[`fixed${i}`] = `HTTP ${res.status}`;
        continue;
      }
      text = messageText(choiceMessage(res.json));
    } catch (e) {
      failures.push(`fixed answer ${i + 1} did not answer (${errorText(e)})`);
      measured[`fixed${i}`] = 'error';
      continue;
    }
    measured[`fixed${i}`] = clip(text);
    if (compileExpect(item.expectRegex).test(text)) fixedPassed += 1;
    else failures.push(`fixed answer ${i + 1} did not match`);
  }
  measured.fixedPassed = fixedPassed;
  if (runVision) {
    const imagePath = path.join(ctx.settings.repoRoot, 'builder', 'assets', 'heron-6274.png');
    if (!fs.existsSync(imagePath)) {
      failures.push('the vision image builder/assets/heron-6274.png is missing');
      measured.vision = 'missing-image';
    } else {
      try {
        const b64 = fs.readFileSync(imagePath).toString('base64');
        const res = await postChat(ctx, {
          model: ctx.recipe.id,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'What text is written in this image? Reply with the text only.' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
            ],
          }],
          max_tokens: VISION_MAX_TOKENS,
          temperature: 0,
          stream: false,
        }, 180_000);
        const text = res.status === 200 ? messageText(choiceMessage(res.json)) : '';
        measured.visionText = clip(text, 80);
        if (res.status !== 200) {
          failures.push(`vision returned HTTP ${res.status}`);
          measured.vision = 'fail';
        } else if (/\bheron\s*6274\b/i.test(text)) {
          // Case and spacing are not part of reading the image: "heron 6274" is a correct read.
          measured.vision = 'pass';
        } else {
          failures.push('vision text did not contain HERON 6274');
          measured.vision = 'fail';
        }
      } catch (e) {
        failures.push(`vision did not answer (${errorText(e)})`);
        measured.vision = 'fail';
      }
    }
  } else {
    measured.vision = 'skip';
  }
  if (quality.toolCall) {
    try {
      const res = await postChat(ctx, {
        model: ctx.recipe.id,
        messages: [{ role: 'user', content: 'What is the weather in Lisbon right now?' }],
        tools: [WEATHER_TOOL],
        temperature: 0,
        max_tokens: TOOL_CALL_MAX_TOKENS,
        stream: false,
      }, 180_000);
      if (res.status !== 200) {
        failures.push(`tool call returned HTTP ${res.status}`);
        measured.toolCall = 'fail';
      } else if (toolCallOk(res.json)) {
        measured.toolCall = 'pass';
      } else {
        failures.push('get_weather was not called for Lisbon');
        measured.toolCall = 'fail';
      }
    } catch (e) {
      failures.push(`tool call did not answer (${errorText(e)})`);
      measured.toolCall = 'fail';
    }
  } else {
    measured.toolCall = 'skip';
  }
  if (failures.length) {
    return gateResult('quality', 'fail', measured, threshold, `Quality failed: ${failures.join('; ')}.`, started);
  }
  const visionNote = runVision ? 'the image text was HERON 6274' : 'vision was not required';
  const toolNote = quality.toolCall ? 'get_weather was called for Lisbon' : 'the tool call was not required';
  return gateResult('quality', 'pass', measured, threshold, `Quality passed: ${fixedPassed} fixed answers matched, ${visionNote}, and ${toolNote}.`, started);
}

export async function gateLongAnswer(ctx: GateCtx): Promise<GateResult> {
  const started = Date.now();
  let reason = '';
  let completionTokens: number | null = null;
  try {
    const res = await postChat(ctx, {
      model: ctx.recipe.id,
      messages: [{ role: 'user', content: 'Write a continuous explanation of how a hash map handles collisions. Keep writing until you are stopped.' }],
      max_tokens: 1500,
      temperature: 0,
      stream: false,
    }, LONG_TIMEOUT_MS);
    if (res.status !== 200) {
      return gateResult('long-answer', 'fail', { httpStatus: res.status }, { maxTokens: 1500 }, `Long answer failed: the completion returned HTTP ${res.status}.`, started);
    }
    if (isRecord(res.json) && Array.isArray(res.json.choices) && isRecord(res.json.choices[0]) && typeof res.json.choices[0].finish_reason === 'string') {
      reason = res.json.choices[0].finish_reason;
    }
    if (isRecord(res.json) && isRecord(res.json.usage) && res.json.usage.completion_tokens !== undefined) {
      const n = Number(res.json.usage.completion_tokens);
      if (Number.isFinite(n)) completionTokens = n;
    }
  } catch (e) {
    return gateResult('long-answer', 'fail', {}, { maxTokens: 1500 }, `Long answer failed: the completion did not answer (${errorText(e)}).`, started);
  }
  let healthOk = false;
  let healthError = '';
  try {
    const health = await requestJson(`${baseOf(ctx)}/health`, { timeoutMs: HEALTH_TIMEOUT_MS });
    healthOk = health.status === 200 && isRecord(health.json) && health.json.status === 'ok';
    if (!healthOk) healthError = `HTTP ${health.status}`;
  } catch (e) {
    healthError = errorText(e);
  }
  const reasonOk = reason === 'length' || reason === 'stop';
  const measured: GateResult['measured'] = { finishReason: reason || 'missing', healthOk };
  if (completionTokens !== null) measured.completionTokens = completionTokens;
  const threshold = { finishReason: 'length or stop', health: 'ok', maxTokens: 1500 };
  if (reasonOk && healthOk) {
    return gateResult('long-answer', 'pass', measured, threshold, `Long answer passed: finish_reason is ${reason} and /health is ok afterwards.`, started);
  }
  if (!reasonOk && !healthOk) {
    return gateResult('long-answer', 'fail', measured, threshold, `Long answer failed: finish_reason is ${reason || 'missing'}, and /health did not answer (${healthError}).`, started);
  }
  if (!reasonOk) {
    return gateResult('long-answer', 'fail', measured, threshold, `Long answer failed: finish_reason is ${reason || 'missing'}.`, started);
  }
  return gateResult('long-answer', 'fail', measured, threshold, `Long answer failed: finish_reason is ${reason}, then /health did not answer (${healthError}).`, started);
}
