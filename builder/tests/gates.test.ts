import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { benchPrompts } from '../src/gates/bench-prompts.js';
import { runGates } from '../src/gates/index.js';
import { FIXED_ANSWER_MAX_TOKENS, TOOL_CALL_MAX_TOKENS, VISION_MAX_TOKENS } from '../src/gates/service.js';
import { compileExpect, GATE_ORDER, loadStandard } from '../src/gates/standard.js';
import type { GateId, GateReport, GateResult } from '../src/types.js';

const REAL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENV_KEYS = [
  'SURFACE_ULTRA_REPO',
  'SURFACE_ULTRA_MODELSDIR',
  'SURFACE_ULTRA_ROUTERPORT',
  'SURFACE_ULTRA_LISTENADDRESS',
  'SURFACE_ULTRA_BUILDER_STATE',
  'USERPROFILE',
] as const;

interface Hit { method: string; url: string; body: unknown }
interface World {
  root: string;
  models: string;
  state: string;
  home: string;
  modelSha: string;
  modelSize: number;
  modelBody: Buffer;
  mmprojSha: string;
  mmprojSize: number;
  cleanup: () => void;
}

function send(res: http.ServerResponse, code: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) });
  res.end(raw);
}

function completion(text: string, usage: Record<string, unknown> = { prompt_tokens: 8, completion_tokens: 4 }, finish = 'stop') {
  return { choices: [{ message: { role: 'assistant', content: text }, finish_reason: finish }], usage };
}

/** Happy-path answers for the real fixed prompts, the cache script, the bench, vision, and the tool call. */
function answerChat(body: unknown): unknown {
  const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const messages = Array.isArray(record.messages) ? record.messages as Record<string, unknown>[] : [];
  const last = messages[messages.length - 1];
  const content = last?.content;
  const text = typeof content === 'string' ? content : '';
  if (record.cache_prompt === false) {
    const tok = text.startsWith('Explain in about 150 words') ? 100
      : text.includes('Rewrite the whole file exactly') ? 200
      : 50;
    return {
      choices: [{ message: { role: 'assistant', content: 'measured' }, finish_reason: 'length' }],
      timings: { predicted_per_second: tok },
      usage: { prompt_tokens: 10, completion_tokens: tok },
    };
  }
  if (text.includes('And rule 42?')) {
    return completion('Rule 42 says to answer in plain English.', {
      prompt_tokens: 1100,
      completion_tokens: 12,
      prompt_tokens_details: { cached_tokens: 950 },
    });
  }
  if (text.includes('What does rule 7 say?')) return completion('Rule 7 says to answer in plain English.', { prompt_tokens: 1000, completion_tokens: 12 });
  if (Array.isArray(content)) return completion('HERON 6274', { prompt_tokens: 20, completion_tokens: 3 });
  if (Array.isArray(record.tools)) {
    return {
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Lisbon"}' } }],
        },
        finish_reason: 'tool_calls',
      }],
      usage: { prompt_tokens: 30, completion_tokens: 8 },
    };
  }
  if (record.max_tokens === 1500) {
    return {
      choices: [{ message: { role: 'assistant', content: 'a long answer' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 20, completion_tokens: 1500 },
    };
  }
  if (text.includes('14:35')) return completion('2 hours 35 minutes');
  if (text.includes('47 multiplied')) return completion('3901');
  if (text.includes('is_palindrome')) return completion('def is_palindrome(s):\n    return s.lower() == s.lower()[::-1]\n');
  if (text.includes('capital of France')) return completion('Paris');
  if (text.includes('pong')) return completion('pong');
  return completion('ok');
}

function startFake(handler: (req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => void) {
  const hits: Hit[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown = null;
    if (raw) { try { body = JSON.parse(raw) as unknown; } catch { body = raw; } }
    hits.push({ method: req.method || '', url: req.url || '', body });
    try { handler(req, body, res); } catch (e) {
      if (!res.headersSent) send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  });
  return new Promise<{ port: number; hits: Hit[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('fake server has no port');
      resolve({
        port: addr.port,
        hits,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function makeWorld(): World {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-gates-'));
  const models = path.join(root, 'models');
  const state = path.join(root, 'state');
  const home = path.join(root, 'home');
  fs.mkdirSync(models, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.join(home, '.copilot'), { recursive: true });
  const modelBody = Buffer.alloc(200 * 1024, 0x61);
  modelBody[0] = 0x62;
  const mmprojBody = Buffer.from('mmproj-bytes');
  const modelSha = createHash('sha256').update(modelBody).digest('hex');
  const mmprojSha = createHash('sha256').update(mmprojBody).digest('hex');
  fs.writeFileSync(path.join(models, 'model.gguf'), modelBody);
  fs.writeFileSync(path.join(models, 'mmproj.gguf'), mmprojBody);
  const assets = path.join(root, 'builder', 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.copyFileSync(path.join(REAL_ROOT, 'builder', 'assets', 'heron-6274.png'), path.join(assets, 'heron-6274.png'));
  return {
    root, models, state, home, modelSha, modelSize: modelBody.length, modelBody, mmprojSha, mmprojSize: mmprojBody.length,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function writeLayout(world: World, vision: boolean, recipeOver: Record<string, unknown>): void {
  const files: Record<string, unknown>[] = [{
    role: 'model', repo: 'fixture', path: 'model.gguf', saveAs: 'model.gguf', size: world.modelSize, sha256: world.modelSha,
  }];
  if (vision) {
    files.push({ role: 'mmproj', repo: 'fixture', path: 'mmproj.gguf', saveAs: 'mmproj.gguf', size: world.mmprojSize, sha256: world.mmprojSha });
  }
  fs.mkdirSync(path.join(world.root, 'recipes'), { recursive: true });
  fs.writeFileSync(path.join(world.root, 'recipes', 'catalog.json'), JSON.stringify({
    defaults: {},
    recipes: [{
      id: 'fixture', title: 'Fixture', family: 'fixture', summary: 'Fixture recipe for gate tests.', memoryGB: 1,
      files, preset: {}, copilot: { name: 'Fixture', vision, maxPromptTokens: 1024 },
    }],
  }));
  const base = JSON.parse(fs.readFileSync(path.join(REAL_ROOT, 'standards', 'default.json'), 'utf8')) as Record<string, unknown>;
  base.loadTimeoutSec = 30;
  fs.mkdirSync(path.join(world.root, 'standards', 'recipes'), { recursive: true });
  fs.writeFileSync(path.join(world.root, 'standards', 'default.json'), JSON.stringify(base));
  fs.writeFileSync(path.join(world.root, 'standards', 'recipes', 'fixture.json'), JSON.stringify({ source: 'fixture', ...recipeOver }));
}

function writeCopilot(home: string, model: string, base: string): void {
  const dbPath = path.join(home, '.copilot', 'data.db');
  fs.rmSync(dbPath, { force: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE model_providers (
      id TEXT PRIMARY KEY, name TEXT, created_at TEXT, updated_at TEXT, type TEXT, settings_json TEXT, account_id TEXT);
    CREATE TABLE provider_models (
      id TEXT PRIMARY KEY, provider_id TEXT, model_id TEXT, wire_model TEXT, display_name TEXT,
      max_prompt_tokens INTEGER, max_output_tokens INTEGER, wire_api_override TEXT,
      created_at TEXT, updated_at TEXT, supported_reasoning_efforts TEXT, supports_vision INTEGER);`);
  const settings = JSON.stringify({ baseUrl: base, wireApi: 'completions', authKind: 'none' });
  db.prepare('INSERT INTO model_providers (id, name, created_at, updated_at, type, settings_json, account_id) VALUES (?, ?, ?, ?, ?, ?, NULL)')
    .run('p1', 'Fixture', 't', 't', 'custom', settings);
  db.prepare(`INSERT INTO provider_models (
      id, provider_id, model_id, wire_model, display_name, max_prompt_tokens, max_output_tokens,
      wire_api_override, created_at, updated_at, supported_reasoning_efforts, supports_vision)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 0)`)
    .run(`p1::${model}`, 'p1', model, model, 'Fixture', 1024, 8192, 't', 't');
  db.close();
}

interface SessionOpts {
  handler?: (req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => void;
  vision?: boolean;
  recipeOver?: Record<string, unknown>;
  copilot?: 'match' | 'wrong-base' | 'wrong-model' | 'absent';
  closed?: boolean;
}

interface Session { world: World; hits: Hit[]; port: number }

async function session(opts: SessionOpts, fn: (s: Session) => Promise<void>): Promise<void> {
  const world = makeWorld();
  writeLayout(world, opts.vision !== false, opts.recipeOver ?? {});
  const fake = !opts.closed && opts.handler ? await startFake(opts.handler) : null;
  let port = fake?.port ?? 0;
  if (!fake) {
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
    const addr = probe.address();
    port = addr && typeof addr !== 'string' ? addr.port : 9;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  }
  const saved = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.SURFACE_ULTRA_REPO = world.root;
  process.env.SURFACE_ULTRA_MODELSDIR = world.models;
  process.env.SURFACE_ULTRA_ROUTERPORT = String(port);
  process.env.SURFACE_ULTRA_LISTENADDRESS = '127.0.0.1';
  process.env.SURFACE_ULTRA_BUILDER_STATE = world.state;
  process.env.USERPROFILE = world.home;
  const base = `http://127.0.0.1:${port}/v1`;
  if (opts.copilot === 'match' || opts.copilot === undefined) writeCopilot(world.home, 'fixture', base);
  else if (opts.copilot === 'wrong-base') writeCopilot(world.home, 'fixture', 'http://127.0.0.1:9/v1');
  else if (opts.copilot === 'wrong-model') writeCopilot(world.home, 'other-model', base);
  try {
    await fn({ world, hits: fake?.hits ?? [], port });
  } finally {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fake?.close();
    world.cleanup();
  }
}

function byId(report: GateReport, id: GateId): GateResult {
  const found = report.gates.find((gate) => gate.id === id);
  if (!found) throw new Error(`missing gate ${id}`);
  return found;
}

function happyHandler(state: { loaded: boolean }) {
  return (req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => {
    const url = req.url || '';
    if (url === '/health') return send(res, 200, { status: 'ok' });
    if (url === '/models' && req.method === 'GET') {
      return send(res, 200, { data: [{ id: 'fixture', status: { value: state.loaded ? 'loaded' : 'unloaded' } }] });
    }
    if (url === '/models/load') {
      state.loaded = true;
      return send(res, 200, { ok: true });
    }
    if (url === '/v1/chat/completions') return send(res, 200, answerChat(body));
    send(res, 404, { error: url });
  };
}

const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('standards', () => {
  it('merges default with the recipe file, and recipe values win', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-std-'));
    try {
      const fixed = [{ prompt: 'What is 2+2?', expectRegex: '\\b4\\b' }];
      const base = {
        promptCacheReuseMin: 0.9,
        speedMinRatio: 0.7,
        loadTimeoutSec: 300,
        expectedTokS: { prose: 10, codeEdit: 20 },
        quality: { fixedAnswers: fixed, vision: true, toolCall: true },
        gates: ['files', 'router'],
      };
      fs.mkdirSync(path.join(root, 'standards', 'recipes'), { recursive: true });
      fs.writeFileSync(path.join(root, 'standards', 'default.json'), JSON.stringify(base));
      fs.writeFileSync(path.join(root, 'standards', 'recipes', 'fixture.json'), JSON.stringify({
        promptCacheReuseMin: 0.5,
        expectedTokS: { prose: 11 },
        quality: { vision: false },
      }));
      const merged = loadStandard('fixture', root);
      expect(merged.promptCacheReuseMin).toBe(0.5);
      expect(merged.speedMinRatio).toBe(0.7);
      expect(merged.loadTimeoutSec).toBe(300);
      expect(merged.expectedTokS).toEqual({ prose: 11, codeEdit: 20 });
      expect(merged.quality.vision).toBe(false);
      expect(merged.quality.toolCall).toBe(true);
      expect(merged.quality.fixedAnswers).toEqual(fixed);
      expect(merged.gates).toEqual(['files', 'router']);
      fs.writeFileSync(path.join(root, 'standards', 'recipes', 'fixture.json'), JSON.stringify({
        quality: { fixedAnswers: [{ prompt: 'capital', expectRegex: 'Paris' }] },
        gates: ['chat'],
      }));
      const replaced = loadStandard('fixture', root);
      expect(replaced.quality.fixedAnswers).toEqual([{ prompt: 'capital', expectRegex: 'Paris' }]);
      expect(replaced.quality.vision).toBe(true);
      expect(replaced.gates).toEqual(['chat']);
      expect(loadStandard('missing-file', root).promptCacheReuseMin).toBe(0.9);
      expect(() => loadStandard('../default', root)).toThrow(/Invalid recipe id/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('gives every catalog recipe a standards file whose numbers are in the cited docs', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(REAL_ROOT, 'recipes', 'catalog.json'), 'utf8')) as { recipes: { id: string }[] };
    const ids = catalog.recipes.map((recipe) => recipe.id);
    const dir = path.join(REAL_ROOT, 'standards', 'recipes');
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort()).toEqual([...ids].sort().map((id) => `${id}.json`));
    const defaults = loadStandard(ids[0], REAL_ROOT);
    expect(defaults.promptCacheReuseMin).toBe(0.9);
    expect(defaults.speedMinRatio).toBe(0.7);
    expect(defaults.loadTimeoutSec).toBe(300);
    expect(defaults.quality.vision).toBe(true);
    expect(defaults.quality.toolCall).toBe(true);
    expect(defaults.quality.fixedAnswers).toHaveLength(4);
    expect(defaults.gates).toEqual(GATE_ORDER);
    const readme = fs.readFileSync(path.join(REAL_ROOT, 'standards', 'README.md'), 'utf8');
    expect(readme).toContain('0.7');
    expect(readme).toContain('Bench-Model.ps1');

    for (const id of ids) {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8')) as { source?: string; expectedTokS?: Record<string, number> };
      expect(typeof raw.source).toBe('string');
      const cited = [...(raw.source ?? '').matchAll(/(?:README\.md|docs\/recipes\/[a-z0-9.-]+\.md)/g)].map((match) => match[0]);
      expect(cited.length).toBeGreaterThan(0);
      const docs = cited.map((rel) => fs.readFileSync(path.join(REAL_ROOT, rel), 'utf8'));
      const standard = loadStandard(id, REAL_ROOT);
      for (const [kind, value] of Object.entries(standard.expectedTokS)) {
        const variants = new Set([String(value), value.toFixed(1)]);
        const found = docs.some((text) => [...variants].some((v) => new RegExp(`(?<![\\d.])${v.replace('.', '\\.')}(?![\\d.])`).test(text)));
        expect(found, `${id} ${kind} ${value} in ${cited.join(', ')}`).toBe(true);
      }
    }
    expect(loadStandard('qwen3.8-27b-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 27.6, codeEdit: 59.8, longPrompt: 17.7 });
    expect(loadStandard('nemotron-3.5-bolt-74b-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 47.9, codeEdit: 92.5, longPrompt: 27 });
    expect(loadStandard('inkling-2-mini-lossless', REAL_ROOT).expectedTokS).toEqual({});
    expect(loadStandard('minicpm-v-4.7-thinking', REAL_ROOT).expectedTokS).toEqual({ codeEdit: 126.4 });
    expect(loadStandard('nemotron-3.5-lightning-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 109, codeEdit: 117, longPrompt: 101 });
    expect(loadStandard('muse-glimmer-30b-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 35.5, codeEdit: 56.9, longPrompt: 42.2 });
    expect(loadStandard('inkling-2-mini-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 36.2, codeEdit: 36.9, longPrompt: 32.8 });
    expect(loadStandard('minicpm-v-4.7-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 84, codeEdit: 126.4, longPrompt: 67.1 });
    expect(loadStandard('gemma-4-26b-a4b-fast', REAL_ROOT).expectedTokS).toEqual({ prose: 87.3, codeEdit: 285.8, longPrompt: 57.1 });
  });

  it('accepts the fixed-answer shapes used in the recipe checks', () => {
    const standard = loadStandard('gemma-4-26b-a4b-fast', REAL_ROOT);
    const cases: [string, string[]][] = [
      ['2 hours 35 minutes', ['2 hours and 35 minutes', '155 minutes', '2:35', '2h 35m']],
      ['3901', ['The product is 3901.']],
      ['def is_palindrome(s):', ['def is_palindrome(text: str) -> bool:']],
      ['Paris', ['The capital is Paris.']],
    ];
    const rejects = ['3 hours', '39010', 'a palindrome helper', 'Parisian'];
    standard.quality.fixedAnswers.forEach((item, i) => {
      const re = compileExpect(item.expectRegex);
      for (const sample of cases[i][1]) expect(re.test(sample), sample).toBe(true);
      expect(re.test(cases[i][0])).toBe(true);
      expect(re.test(rejects[i]), rejects[i]).toBe(false);
    });
    expect(standard.quality.fixedAnswers[0].prompt).toContain('14:35');
    expect(standard.quality.fixedAnswers[0].prompt).toContain('17:10');
    expect(standard.quality.fixedAnswers[1].prompt).toContain('47');
    expect(standard.quality.fixedAnswers[1].prompt).toContain('83');
    expect(standard.quality.fixedAnswers[2].prompt).toContain('is_palindrome');
    expect(standard.quality.fixedAnswers[3].prompt).toContain('France');
  });

  it('ships the heron image and a script that parses', () => {
    const png = fs.readFileSync(path.join(REAL_ROOT, 'builder', 'assets', 'heron-6274.png'));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const script = path.join(REAL_ROOT, 'builder', 'assets', 'New-HeronPng.ps1');
    const text = fs.readFileSync(script, 'utf8');
    expect(text).toContain('System.Drawing');
    expect(text).toContain('HERON 6274');
    const command = `$e=$null; $t=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${script.replace(/'/g, "''")}', [ref]$t, [ref]$e); if ($e -and $e.Count) { $e | ForEach-Object { $_.ToString() }; exit 1 }`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
  });

  it('ports the three Bench-Model prompts', () => {
    const prompts = benchPrompts();
    expect(prompts.map((item) => [item.kind, item.maxTokens])).toEqual([
      ['prose', 400], ['codeEdit', 800], ['longPrompt', 200],
    ]);
    expect(prompts[0].prompt).toBe('Explain in about 150 words how a hash map handles collisions.');
    expect(prompts[1].prompt).toContain('def handler_1(request, user_id):');
    expect(prompts[1].prompt).toContain('def handler_40(request, user_id):');
    expect(prompts[1].prompt).toContain('rename load_record to fetch_record everywhere');
    expect(prompts[2].prompt).toContain('Log line 300: service=api status=200 latency_ms=9 user=u1 path=/v1/items/300');
    expect(prompts[2].prompt).toContain('Summarize the latency pattern in two sentences.');
  });
});

describe('runGates', () => {
  it('returns a passing GateReport against the fake server and appends one log line', async () => {
    const state = { loaded: false };
    await session({ handler: happyHandler(state), vision: true, recipeOver: { expectedTokS: { prose: 100, codeEdit: 200, longPrompt: 50 } } }, async ({ world, hits }) => {
      const report = await runGates('fixture');
      expect(report.recipe).toBe('fixture');
      expect(report.pass).toBe(true);
      expect(report.startedAt).toMatch(iso);
      expect(report.finishedAt).toMatch(iso);
      expect(Date.parse(report.finishedAt)).toBeGreaterThanOrEqual(Date.parse(report.startedAt));
      expect(report.gates.map((gate) => gate.id)).toEqual(GATE_ORDER);
      for (const gate of report.gates) {
        expect(gate.status).toBe('pass');
        expect(gate.durationMs).toBeGreaterThanOrEqual(0);
        expect(gate.detail.length).toBeGreaterThan(0);
      }
      expect(byId(report, 'prompt-cache').measured.turn2CachedTokens).toBe(950);
      expect(byId(report, 'prompt-cache').threshold.promptCacheReuseMin).toBe(0.9);
      expect(byId(report, 'speed').measured).toMatchObject({ proseTokS: 100, codeEditTokS: 200, longPromptTokS: 50 });
      expect(byId(report, 'quality').measured.vision).toBe('pass');
      expect(byId(report, 'quality').measured.toolCall).toBe('pass');
      expect(byId(report, 'long-answer').measured.finishReason).toBe('length');
      const speedHits = hits.filter((hit) => {
        const body = hit.body as { cache_prompt?: boolean } | null;
        return hit.url === '/v1/chat/completions' && body?.cache_prompt === false;
      });
      expect(speedHits).toHaveLength(6);
      expect(speedHits.filter((hit) => (hit.body as { max_tokens?: number }).max_tokens === 400)).toHaveLength(2);
      expect(speedHits.filter((hit) => (hit.body as { max_tokens?: number }).max_tokens === 800)).toHaveLength(2);
      expect(speedHits.filter((hit) => (hit.body as { max_tokens?: number }).max_tokens === 200)).toHaveLength(2);
      expect(hits.filter((hit) => hit.url === '/models/load')).toHaveLength(1);
      const imageHit = hits.find((hit) => JSON.stringify(hit.body).includes('data:image/png;base64,'));
      expect(imageHit).toBeTruthy();
      // A thinking model spent all of 64 tokens on reasoning and returned no text; the vision question gets 512.
      expect((imageHit?.body as { max_tokens?: number }).max_tokens).toBe(VISION_MAX_TOKENS);
      expect(VISION_MAX_TOKENS).toBeGreaterThanOrEqual(512);
      // MiniCPM-V 4.7 thinking needed 536 tokens for a right answer to the trip question and was cut off at 400.
      const tripHit = hits.find((hit) => JSON.stringify(hit.body).includes('14:35'));
      expect((tripHit?.body as { max_tokens?: number }).max_tokens).toBe(FIXED_ANSWER_MAX_TOKENS);
      expect(FIXED_ANSWER_MAX_TOKENS).toBeGreaterThanOrEqual(1024);
      const toolHit = hits.find((hit) => JSON.stringify(hit.body).includes('get_weather'));
      expect((toolHit?.body as { max_tokens?: number }).max_tokens).toBe(TOOL_CALL_MAX_TOKENS);
      expect(TOOL_CALL_MAX_TOKENS).toBeGreaterThanOrEqual(512);
      const log = fs.readFileSync(path.join(world.state, 'builder.log'), 'utf8');
      expect(log.trim().split('\n')).toHaveLength(1);
      expect(log).toContain('fixture PASS');
      expect(log).toContain('files=pass');
      expect(log).toContain('copilot=pass');
      expect(log.endsWith('\n')).toBe(true);
    });
  });

  it('fails files on a missing file, a size mismatch, and a SHA-256 mismatch', async () => {
    await session({ vision: false }, async ({ world }) => {
      fs.rmSync(path.join(world.models, 'model.gguf'));
      const missing = await runGates('fixture', { gates: ['files'] });
      expect(missing.pass).toBe(false);
      expect(byId(missing, 'files').detail).toMatch(/missing/);
      fs.writeFileSync(path.join(world.models, 'model.gguf'), world.modelBody);
      fs.appendFileSync(path.join(world.models, 'model.gguf'), Buffer.from([1]));
      const sized = await runGates('fixture', { gates: ['files'] });
      expect(byId(sized, 'files').detail).toMatch(/bytes/);
      expect(byId(sized, 'files').measured.actualSize).toBe(world.modelSize + 1);
      const flipped = Buffer.from(world.modelBody);
      flipped[10] ^= 0xff;
      fs.writeFileSync(path.join(world.models, 'model.gguf'), flipped);
      const hashed = await runGates('fixture', { gates: ['files'] });
      expect(byId(hashed, 'files').detail).toMatch(/SHA-256/);
    });
  });

  it('reuses the hash cache for the same path, size, and mtime', async () => {
    await session({ vision: true }, async ({ world }) => {
      const file = path.join(world.models, 'model.gguf');
      // Stamp a whole millisecond first. The cache key is the nearest millisecond,
      // which is the value a later utimes of this timestamp restores.
      const stamp = new Date(Math.round(fs.statSync(file).mtimeMs));
      fs.utimesSync(file, stamp, stamp);
      const st = fs.statSync(file);
      const keyMs = Math.round(st.mtimeMs);
      const first = await runGates('fixture', { gates: ['files'] });
      expect(first.pass).toBe(true);
      const key = `${file}|${st.size}|${keyMs}`;
      const cache = JSON.parse(fs.readFileSync(path.join(world.state, 'hash-cache.json'), 'utf8')) as Record<string, string>;
      expect(cache[key]).toBe(world.modelSha);
      const flipped = Buffer.from(world.modelBody);
      flipped[10] ^= 0xff;
      fs.writeFileSync(file, flipped);
      fs.utimesSync(file, st.atime, new Date(keyMs));
      const restamped = fs.statSync(file);
      expect(restamped.size).toBe(st.size);
      expect(Math.round(restamped.mtimeMs)).toBe(keyMs);
      const second = await runGates('fixture', { gates: ['files'] });
      expect(second.pass).toBe(true);
      const cacheAfter = JSON.parse(fs.readFileSync(path.join(world.state, 'hash-cache.json'), 'utf8')) as Record<string, string>;
      expect(cacheAfter[key]).toBe(world.modelSha);
      expect(Object.keys(cacheAfter).filter((entry) => entry.startsWith(`${file}|`))).toEqual([key]);
      fs.utimesSync(file, st.atime, new Date(keyMs + 60_000));
      const third = await runGates('fixture', { gates: ['files'] });
      expect(third.pass).toBe(false);
      expect(byId(third, 'files').detail).toMatch(/SHA-256/);
    });
  });

  it('fails a later catalog file after an earlier one matched', async () => {
    await session({ vision: true }, async ({ world }) => {
      fs.rmSync(path.join(world.models, 'mmproj.gguf'));
      const report = await runGates('fixture', { gates: ['files'] });
      expect(byId(report, 'files').measured.matched).toBe(1);
      expect(byId(report, 'files').measured.failedFile).toBe('mmproj.gguf');
    });
  });

  it('fails the router when health is down, the port is closed, or the recipe is absent', async () => {
    await session({
      handler: (_req, _body, res) => send(res, 200, { status: 'loading' }),
    }, async () => {
      const report = await runGates('fixture', { gates: ['router'] });
      expect(byId(report, 'router').status).toBe('fail');
      expect(byId(report, 'router').detail).toMatch(/\/health/);
    });
    await session({ closed: true }, async () => {
      const report = await runGates('fixture', { gates: ['router'] });
      expect(byId(report, 'router').detail).toMatch(/did not answer/);
    });
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models') return send(res, 200, { data: [{ id: 'other', status: { value: 'loaded' } }] });
        send(res, 404, {});
      },
    }, async ({ world }) => {
      // Not in the presets file: the files or the memory fit left it out.
      const report = await runGates('fixture', { gates: ['router'] });
      expect(byId(report, 'router').detail).toMatch(/not listed/);
      expect(byId(report, 'router').detail).toMatch(/not in config\/local-models\.ini/);
      expect(byId(report, 'router').measured.inPresetsFile).toBe(false);
      // In the presets file but not in the router: the router started before it was written (back-to-back builds).
      fs.mkdirSync(path.join(world.root, 'config'), { recursive: true });
      fs.writeFileSync(path.join(world.root, 'config', 'local-models.ini'), 'version = 1\r\n\r\n[*]\r\n\r\n[fixture]\r\nctx-size = 8192\r\n', 'utf8');
      const again = await runGates('fixture', { gates: ['router'] });
      expect(byId(again, 'router').detail).toMatch(/older copy of that file\. Call start_router .* restart true/);
      expect(byId(again, 'router').measured.inPresetsFile).toBe(true);
    });
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        send(res, 503, { status: 'ok' });
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['router'] });
      expect(byId(report, 'router').detail).toMatch(/GET \/models returned HTTP 503/);
    });
  });

  it('loads a model, accepts one that is already loaded, and fails on failed, missing, or timeout', async () => {
    const state = { loaded: false };
    await session({ handler: happyHandler(state) }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['router', 'load'] });
      expect(byId(report, 'load').status).toBe('pass');
      expect(hits.filter((hit) => hit.url === '/models/load')).toHaveLength(1);
      expect((hits.find((hit) => hit.url === '/models/load')?.body as { model?: string }).model).toBe('fixture');
    });
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models') return send(res, 200, { data: [{ id: 'fixture', status: { value: 'loaded' } }] });
        send(res, 500, { error: 'load should not be called' });
      },
    }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['router', 'load'] });
      expect(byId(report, 'load').status).toBe('pass');
      expect(hits.filter((hit) => hit.url === '/models/load')).toHaveLength(0);
    });
    let modelReads = 0;
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models/load') return send(res, 200, {});
        if (req.url === '/models') {
          modelReads += 1;
          // Router list, the pre-POST read, one stale unloaded poll, then loaded.
          const value = modelReads >= 4 ? 'loaded' : 'unloaded';
          return send(res, 200, { data: [{ id: 'fixture', status: { value } }] });
        }
        send(res, 404, {});
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['router', 'load'] });
      expect(byId(report, 'load').status).toBe('pass');
      expect(modelReads).toBeGreaterThanOrEqual(4);
    });
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models/load') return send(res, 200, {});
        if (req.url === '/models') return send(res, 200, { data: [{ id: 'fixture', status: { value: 'failed' } }] });
        send(res, 404, {});
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['router', 'load'] });
      expect(byId(report, 'load').status).toBe('fail');
      expect(byId(report, 'load').detail).toMatch(/state is failed/);
    });
    const listedOnce = { seen: false };
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models' && req.method === 'GET') {
          const listed = { data: [{ id: 'fixture', status: { value: 'unloaded' } }] };
          if (!listedOnce.seen) { listedOnce.seen = true; return send(res, 200, listed); }
          return send(res, 200, { data: [] });
        }
        send(res, 500, {});
      },
    }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['router', 'load'] });
      expect(byId(report, 'router').status).toBe('pass');
      expect(byId(report, 'load').detail).toMatch(/no model named/);
      expect(hits.filter((hit) => hit.url === '/models/load')).toHaveLength(0);
    });
    await session({
      recipeOver: { loadTimeoutSec: 1 },
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models/load') return send(res, 200, {});
        if (req.url === '/models') return send(res, 200, { data: [{ id: 'fixture', status: { value: 'loading' } }] });
        send(res, 404, {});
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['router', 'load'] });
      expect(byId(report, 'load').status).toBe('fail');
      expect(byId(report, 'load').detail).toMatch(/within 1 s/);
      expect(byId(report, 'load').measured.state).toBe('loading');
    });
  }, 20000);

  it('returns a failed gate when the router drops the connection mid-run', async () => {
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models') return send(res, 200, { data: [{ id: 'fixture', status: { value: 'loaded' } }] });
        req.socket.destroy();
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['router', 'chat'] });
      expect(report.pass).toBe(false);
      expect(byId(report, 'router').status).toBe('pass');
      expect(byId(report, 'chat').status).toBe('fail');
    });
  });

  it('still returns the report when the log file cannot be written', async () => {
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        send(res, 200, {});
      },
    }, async ({ world }) => {
      const blocker = path.join(world.state, 'blocked');
      fs.writeFileSync(blocker, 'x');
      process.env.SURFACE_ULTRA_BUILDER_STATE = blocker;
      const report = await runGates('fixture', { gates: ['files'] });
      expect(report.gates).toHaveLength(1);
      expect(report.pass).toBe(true);
    });
  });

  it('passes chat on text and fails on empty text or HTTP errors', async () => {
    await session({
      handler: (_req, body, res) => send(res, 200, answerChat(body)),
    }, async () => {
      const report = await runGates('fixture', { gates: ['chat'] });
      expect(byId(report, 'chat').status).toBe('pass');
    });
    await session({
      handler: (_req, _body, res) => send(res, 200, completion('   ')),
    }, async () => {
      const report = await runGates('fixture', { gates: ['chat'] });
      expect(byId(report, 'chat').detail).toMatch(/empty text/);
    });
    await session({
      handler: (_req, _body, res) => send(res, 500, { error: 'nope' }),
    }, async () => {
      const report = await runGates('fixture', { gates: ['chat'] });
      expect(byId(report, 'chat').detail).toMatch(/HTTP 500/);
    });
  });

  it('passes prompt cache on cached_tokens or cache_n, and uses the merged minimum', async () => {
    const cached = (n: number, via: 'usage' | 'timing' | 'none') => (req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => {
      if (req.url !== '/v1/chat/completions') return send(res, 404, {});
      const messages = (body as { messages?: { content?: string }[] }).messages ?? [];
      const turn2 = messages.some((message) => String(message.content).includes('rule 42'));
      if (!turn2) return send(res, 200, completion('Rule 7.', { prompt_tokens: 1000, completion_tokens: 4 }));
      if (via === 'usage') {
        return send(res, 200, completion('Rule 42.', { prompt_tokens: 1100, completion_tokens: 4, prompt_tokens_details: { cached_tokens: n } }));
      }
      if (via === 'timing') {
        return send(res, 200, {
          choices: [{ message: { role: 'assistant', content: 'Rule 42.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1100, completion_tokens: 4 },
          timings: { cache_n: n },
        });
      }
      return send(res, 200, completion('Rule 42.', { prompt_tokens: 1100, completion_tokens: 4 }));
    };
    await session({ handler: cached(950, 'usage') }, async () => {
      const report = await runGates('fixture', { gates: ['prompt-cache'] });
      expect(byId(report, 'prompt-cache').status).toBe('pass');
      expect(byId(report, 'prompt-cache').threshold.promptCacheReuseMin).toBe(0.9);
    });
    await session({ handler: cached(600, 'usage') }, async () => {
      const report = await runGates('fixture', { gates: ['prompt-cache'] });
      expect(byId(report, 'prompt-cache').status).toBe('fail');
      expect(byId(report, 'prompt-cache').measured.turn2CachedTokens).toBe(600);
    });
    await session({ handler: cached(600, 'usage'), recipeOver: { promptCacheReuseMin: 0.5 } }, async () => {
      const report = await runGates('fixture', { gates: ['prompt-cache'] });
      expect(byId(report, 'prompt-cache').status).toBe('pass');
      expect(byId(report, 'prompt-cache').threshold.promptCacheReuseMin).toBe(0.5);
    });
    await session({ handler: cached(950, 'timing') }, async () => {
      const report = await runGates('fixture', { gates: ['prompt-cache'] });
      expect(byId(report, 'prompt-cache').status).toBe('pass');
      expect(byId(report, 'prompt-cache').measured.turn2CachedTokens).toBe(950);
    });
    await session({ handler: cached(0, 'none') }, async () => {
      const report = await runGates('fixture', { gates: ['prompt-cache'] });
      expect(byId(report, 'prompt-cache').detail).toMatch(/cached_tokens or timings.cache_n/);
    });
  });

  it('judges speed against the ratio and records kinds with no expected value', async () => {
    const speeds = (values: Record<string, number[]>, failCode?: string) => {
      const seen: Record<string, number> = { prose: 0, codeEdit: 0, longPrompt: 0 };
      return (_req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => {
        const record = body as { messages?: { content?: string }[]; cache_prompt?: boolean };
        const text = record.messages?.[0]?.content ?? '';
        const kind = text.startsWith('Explain in about 150 words') ? 'prose'
          : text.includes('Rewrite the whole file exactly') ? 'codeEdit' : 'longPrompt';
        const n = seen[kind];
        seen[kind] += 1;
        if (failCode === kind) return send(res, 500, { error: 'bench failed' });
        send(res, 200, {
          choices: [{ message: { role: 'assistant', content: 'x' }, finish_reason: 'length' }],
          timings: { predicted_per_second: values[kind][Math.min(n, values[kind].length - 1)] },
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        });
      };
    };
    const chain: GateId[] = ['router', 'load', 'speed'];
    const routerWith = (bench: ReturnType<typeof speeds>) => {
      return (req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models' && req.method === 'GET') {
          return send(res, 200, { data: [{ id: 'fixture', status: { value: 'loaded' } }] });
        }
        if (req.url === '/models/load') return send(res, 200, {});
        if (req.url === '/v1/chat/completions') return bench(req, body, res);
        send(res, 404, {});
      };
    };
    await session({ handler: routerWith(speeds({ prose: [80, 80], codeEdit: [1, 1], longPrompt: [1, 1] })), recipeOver: { expectedTokS: { prose: 100 } } }, async () => {
      const report = await runGates('fixture', { gates: chain });
      expect(byId(report, 'speed').status).toBe('pass');
      expect(byId(report, 'speed').measured.codeEditTokS).toBe(1);
      expect(byId(report, 'speed').threshold.codeEditTokS).toBeUndefined();
      expect(byId(report, 'speed').threshold.proseTokS).toBe(70);
    });
    await session({
      handler: routerWith(speeds({ prose: [10, 10], codeEdit: [200, 200], longPrompt: [50, 50] })),
      recipeOver: { expectedTokS: { prose: 100, codeEdit: 200, longPrompt: 50 } },
    }, async () => {
      // A slow reading warns and still passes the report; other apps or battery power can cause it.
      const report = await runGates('fixture', { gates: chain });
      expect(byId(report, 'speed').status).toBe('warn');
      expect(byId(report, 'speed').detail).toMatch(/prose 10\.0 tok\/s is 86% below 70\.0 \(0\.7 of 100\)/);
      expect(report.pass).toBe(true);
      // When the user asks Copilot to tune speed, the same reading fails so the loop works on it.
      const strict = await runGates('fixture', { gates: chain, strictSpeed: true });
      expect(byId(strict, 'speed').status).toBe('fail');
      expect(strict.pass).toBe(false);
    });
    await session({
      handler: routerWith(speeds({ prose: [60, 80], codeEdit: [200, 200], longPrompt: [50, 50] })),
      recipeOver: { expectedTokS: { prose: 100 } },
    }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: chain });
      expect(byId(report, 'speed').status).toBe('pass');
      expect(byId(report, 'speed').measured.proseTokS).toBe(70);
      expect(hits.filter((hit) => hit.url === '/v1/chat/completions')).toHaveLength(6);
    });
    await session({
      handler: routerWith(speeds({ prose: [60, 79], codeEdit: [200, 200], longPrompt: [50, 50] })),
      recipeOver: { expectedTokS: { prose: 100 } },
    }, async () => {
      const report = await runGates('fixture', { gates: chain });
      expect(byId(report, 'speed').status).toBe('warn');
      expect(byId(report, 'speed').measured.proseTokS).toBe(69.5);
    });
    await session({
      handler: routerWith(speeds({ prose: [100, 100], codeEdit: [1, 1], longPrompt: [1, 1] }, 'codeEdit')),
      recipeOver: { expectedTokS: { prose: 100 } },
    }, async () => {
      const report = await runGates('fixture', { gates: chain });
      expect(byId(report, 'speed').status).toBe('pass');
      expect(byId(report, 'speed').measured.codeEditError).toMatch(/HTTP 500/);
    });
    await session({
      handler: routerWith(speeds({ prose: [100, 100], codeEdit: [1, 1], longPrompt: [1, 1] }, 'prose')),
      recipeOver: { expectedTokS: { prose: 100 } },
    }, async () => {
      const report = await runGates('fixture', { gates: chain });
      expect(byId(report, 'speed').status).toBe('fail');
      expect(byId(report, 'speed').detail).toMatch(/prose request failed/);
    });
  });

  it('passes quality on fixed answers, vision, and the Lisbon tool call, and fails each miss', async () => {
    await session({ handler: (_req, body, res) => send(res, 200, answerChat(body)), vision: true }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').status).toBe('pass');
      expect(hits.some((hit) => JSON.stringify(hit.body).includes('What is the weather in Lisbon right now?'))).toBe(true);
      expect(hits.some((hit) => JSON.stringify(hit.body).includes('data:image/png;base64,'))).toBe(true);
    });
    await session({
      vision: false,
      handler: (_req, body, res) => send(res, 200, answerChat(body)),
    }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').status).toBe('pass');
      expect(byId(report, 'quality').measured.vision).toBe('skip');
      expect(hits.some((hit) => JSON.stringify(hit.body).includes('data:image/png;base64,'))).toBe(false);
    });
    await session({
      recipeOver: { quality: { vision: false } },
      handler: (_req, body, res) => send(res, 200, answerChat(body)),
    }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').measured.vision).toBe('skip');
      expect(hits.some((hit) => JSON.stringify(hit.body).includes('image_url'))).toBe(false);
    });
    await session({
      handler: (_req, body, res) => {
        const text = JSON.stringify(body);
        if (text.includes('47 multiplied')) return send(res, 200, completion('3900'));
        send(res, 200, answerChat(body));
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').status).toBe('fail');
      expect(byId(report, 'quality').detail).toMatch(/fixed answer 2/);
    });
    await session({
      handler: (_req, body, res) => {
        const record = body as { messages?: { content?: unknown }[] };
        if (Array.isArray(record.messages?.[0]?.content)) return send(res, 200, completion('ORCA 7319'));
        send(res, 200, answerChat(body));
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').detail).toMatch(/HERON 6274/);
    });
    // Qwen3.6 35B-A3B 32 GB answered "heron 6274" on Jones 2 (2026-12-12): the read is right, only the case differs.
    for (const reply of ['heron 6274', 'The text says: Heron 6274.', 'HERON6274']) {
      await session({
        handler: (_req, body, res) => {
          const record = body as { messages?: { content?: unknown }[] };
          if (Array.isArray(record.messages?.[0]?.content)) return send(res, 200, completion(reply));
          send(res, 200, answerChat(body));
        },
      }, async () => {
        const report = await runGates('fixture', { gates: ['quality'] });
        expect(byId(report, 'quality').status).toBe('pass');
        expect(byId(report, 'quality').measured.vision).toBe('pass');
      });
    }
    for (const reply of ['heron 627', 'HERON 62745']) {
      await session({
        handler: (_req, body, res) => {
          const record = body as { messages?: { content?: unknown }[] };
          if (Array.isArray(record.messages?.[0]?.content)) return send(res, 200, completion(reply));
          send(res, 200, answerChat(body));
        },
      }, async () => {
        const report = await runGates('fixture', { gates: ['quality'] });
        expect(byId(report, 'quality').measured.vision).toBe('fail');
      });
    }
    await session({
      handler: (_req, body, res) => {
        if ((body as { tools?: unknown }).tools) return send(res, 200, completion('It is sunny in Lisbon.'));
        send(res, 200, answerChat(body));
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').detail).toMatch(/get_weather/);
    });
    await session({
      handler: (_req, body, res) => {
        if ((body as { tools?: unknown }).tools) {
          return send(res, 200, {
            choices: [{
              message: { role: 'assistant', content: null, tool_calls: [{ function: { name: 'get_weather', arguments: { city: 'Paris' } } }] },
              finish_reason: 'tool_calls',
            }],
          });
        }
        send(res, 200, answerChat(body));
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').status).toBe('fail');
    });
    await session({
      handler: (_req, body, res) => {
        if ((body as { tools?: unknown }).tools) {
          return send(res, 200, {
            choices: [{
              message: { role: 'assistant', content: null, tool_calls: [{ function: { name: 'get_weather', arguments: { city: 'Lisbon' } } }] },
              finish_reason: 'tool_calls',
            }],
          });
        }
        send(res, 200, answerChat(body));
      },
    }, async () => {
      const report = await runGates('fixture', { gates: ['quality'] });
      expect(byId(report, 'quality').status).toBe('pass');
    });
  });

  it('passes a 1500-token answer on length or stop only when health still answers', async () => {
    const handler = (reason: string, healthAfter: boolean) => {
      let done = false;
      return (req: http.IncomingMessage, _body: unknown, res: http.ServerResponse) => {
        if (req.url === '/v1/chat/completions') {
          done = true;
          return send(res, 200, {
            choices: [{ message: { role: 'assistant', content: 'long' }, finish_reason: reason }],
            usage: { prompt_tokens: 12, completion_tokens: 1500 },
          });
        }
        if (req.url === '/health') return send(res, healthAfter || !done ? 200 : 500, { status: healthAfter || !done ? 'ok' : 'down' });
        send(res, 404, {});
      };
    };
    await session({ handler: handler('length', true) }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['long-answer'] });
      expect(byId(report, 'long-answer').status).toBe('pass');
      expect((hits.find((hit) => hit.url === '/v1/chat/completions')?.body as { max_tokens?: number }).max_tokens).toBe(1500);
    });
    await session({ handler: handler('stop', true) }, async () => {
      const report = await runGates('fixture', { gates: ['long-answer'] });
      expect(byId(report, 'long-answer').status).toBe('pass');
    });
    await session({ handler: handler('length', false) }, async () => {
      const report = await runGates('fixture', { gates: ['long-answer'] });
      expect(byId(report, 'long-answer').status).toBe('fail');
      expect(byId(report, 'long-answer').detail).toMatch(/\/health/);
    });
    await session({ handler: handler('content_filter', true) }, async () => {
      const report = await runGates('fixture', { gates: ['long-answer'] });
      expect(byId(report, 'long-answer').detail).toMatch(/content_filter/);
    });
  });

  it('passes copilot only when the recipe id uses the router /v1 URL', async () => {
    await session({ copilot: 'match', handler: happyHandler({ loaded: true }) }, async () => {
      const report = await runGates('fixture', { gates: ['copilot'] });
      expect(byId(report, 'copilot').status).toBe('pass');
      expect(byId(report, 'copilot').detail).toMatch(/\/v1/);
    });
    await session({ copilot: 'wrong-base' }, async () => {
      const report = await runGates('fixture', { gates: ['copilot'] });
      expect(byId(report, 'copilot').detail).toMatch(/not http:\/\/127\.0\.0\.1:/);
    });
    await session({ copilot: 'wrong-model' }, async () => {
      const report = await runGates('fixture', { gates: ['copilot'] });
      expect(byId(report, 'copilot').detail).toMatch(/no provider has model id fixture/);
    });
    await session({ copilot: 'absent' }, async () => {
      const report = await runGates('fixture', { gates: ['copilot'] });
      expect(byId(report, 'copilot').detail).toMatch(/not found/);
    });
  });

  it('tells the agent to retry when the Copilot database is locked by a writer', async () => {
    await session({ copilot: 'match' }, async ({ world }) => {
      const dbPath = path.join(world.home, '.copilot', 'data.db');
      const writer = new DatabaseSync(dbPath);
      writer.exec('BEGIN EXCLUSIVE');
      try {
        const report = await runGates('fixture', { gates: ['copilot'] });
        expect(byId(report, 'copilot').status).toBe('fail');
        expect(byId(report, 'copilot').detail).toMatch(/try run_gates again/);
      } finally {
        writer.exec('ROLLBACK');
        writer.close();
      }
      const report = await runGates('fixture', { gates: ['copilot'] });
      expect(byId(report, 'copilot').status).toBe('pass');
    });
  });

  it('stops early when a prerequisite has not passed', async () => {
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'down' });
        send(res, 500, { error: 'should not be called' });
      },
    }, async ({ hits, world }) => {
      const report = await runGates('fixture');
      expect(report.pass).toBe(false);
      expect(byId(report, 'files').status).toBe('pass');
      expect(byId(report, 'router').status).toBe('fail');
      expect(byId(report, 'load').status).toBe('skip');
      expect(byId(report, 'load').detail).toMatch(/requires router/);
      expect(byId(report, 'speed').status).toBe('skip');
      expect(byId(report, 'chat').status).toBe('skip');
      expect(byId(report, 'copilot').status).toBe('skip');
      expect(hits.some((hit) => hit.url === '/models/load')).toBe(false);
      expect(hits.some((hit) => hit.url === '/v1/chat/completions')).toBe(false);
      const log = fs.readFileSync(path.join(world.state, 'builder.log'), 'utf8');
      expect(log).toContain('fixture FAIL');
      expect(log).toContain('load=skip');
    });
    await session({
      handler: (req, body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models/load') return send(res, 200, {});
        if (req.url === '/models') return send(res, 200, { data: [{ id: 'fixture', status: { value: 'failed' } }] });
        if (req.url === '/v1/chat/completions') return send(res, 200, answerChat(body));
        send(res, 404, {});
      },
    }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['router', 'load', 'chat', 'speed', 'quality'] });
      expect(byId(report, 'load').status).toBe('fail');
      expect(byId(report, 'chat').status).toBe('pass');
      expect(byId(report, 'speed').status).toBe('skip');
      expect(byId(report, 'speed').detail).toMatch(/requires load/);
      expect(byId(report, 'quality').status).toBe('skip');
      expect(byId(report, 'quality').detail).toMatch(/stopped early/);
      const bench = hits.filter((hit) => (hit.body as { cache_prompt?: boolean } | null)?.cache_prompt === false);
      expect(bench).toHaveLength(0);
    });
    await session({ handler: happyHandler({ loaded: false }) }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['router', 'speed'] });
      expect(byId(report, 'router').status).toBe('pass');
      expect(byId(report, 'speed').status).toBe('skip');
      expect(hits.some((hit) => hit.url === '/v1/chat/completions')).toBe(false);
    });
    await session({ handler: happyHandler({ loaded: false }) }, async ({ hits }) => {
      const report = await runGates('fixture', { gates: ['load'] });
      expect(byId(report, 'load').status).toBe('skip');
      expect(hits).toHaveLength(0);
    });
    await session({ handler: happyHandler({ loaded: true }) }, async () => {
      fs.rmSync(path.join((process.env.SURFACE_ULTRA_MODELSDIR || ''), 'model.gguf'));
      const report = await runGates('fixture', { gates: ['files', 'router'] });
      expect(byId(report, 'files').status).toBe('fail');
      expect(byId(report, 'router').status).toBe('pass');
      expect(report.pass).toBe(false);
    });
  });

  it('calls the progress callback in order with index, total, duration and detail', async () => {
    const state = { loaded: false };
    await session({ handler: happyHandler(state), vision: true, recipeOver: { expectedTokS: { prose: 100, codeEdit: 200, longPrompt: 50 } } }, async () => {
      const seen: { id: string; status: string; index: number; total: number; durationMs?: number; detail?: string }[] = [];
      const report = await runGates('fixture', { onGate: (p) => seen.push({ ...p }) });
      expect(report.pass).toBe(true);
      const starts = seen.filter((p) => p.status === 'start' && p.detail === undefined);
      expect(starts.map((p) => p.id)).toEqual(GATE_ORDER);
      expect(starts.map((p) => p.index)).toEqual(GATE_ORDER.map((_, i) => i));
      expect(starts.every((p) => p.total === GATE_ORDER.length)).toBe(true);
      const ends = seen.filter((p) => p.status !== 'start');
      expect(ends.map((p) => p.id)).toEqual(GATE_ORDER);
      expect(ends.map((p) => p.index)).toEqual(GATE_ORDER.map((_, i) => i));
      for (const end of ends) {
        expect(end.status).toBe('pass');
        expect(typeof end.durationMs).toBe('number');
        expect(end.detail?.length).toBeGreaterThan(0);
      }
      // Each start comes before its end.
      for (const id of GATE_ORDER) {
        const startAt = seen.findIndex((p) => p.id === id && p.status === 'start' && p.detail === undefined);
        const endAt = seen.findIndex((p) => p.id === id && p.status !== 'start');
        expect(startAt).toBeLessThan(endAt);
      }
    });
  });

  it('reports skipped gates and load elapsed seconds through the callback', async () => {
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'down' });
        send(res, 500, { error: 'should not be called' });
      },
    }, async () => {
      const seen: { id: string; status: string; index: number; total: number }[] = [];
      await runGates('fixture', { gates: ['files', 'router', 'load'], onGate: (p) => seen.push({ ...p }) });
      expect(seen.filter((p) => p.status === 'skip').map((p) => p.id)).toEqual(['load']);
      expect(seen.find((p) => p.id === 'load')).toMatchObject({ index: 2, total: 3 });
    });

    let polls = 0;
    // The model "loads" for 2.5 s from the load request, not from the test start: on a slow runner the fixture
    // server and the router gate alone can take over a second, and the gate would never see it loading.
    let loadRequestedAt = 0;
    await session({
      handler: (req, _body, res) => {
        if (req.url === '/health') return send(res, 200, { status: 'ok' });
        if (req.url === '/models/load') { loadRequestedAt = Date.now(); return send(res, 200, { ok: true }); }
        if (req.url === '/models') {
          polls += 1;
          const loaded = loadRequestedAt > 0 && Date.now() - loadRequestedAt > 2500;
          return send(res, 200, { data: [{ id: 'fixture', status: { value: loaded ? 'loaded' : 'loading' } }] });
        }
        send(res, 404, { error: req.url });
      },
    }, async () => {
      const seen: { id: string; status: string; detail?: string; elapsedSec?: number }[] = [];
      const report = await runGates('fixture', { gates: ['router', 'load'], onGate: (p) => seen.push({ ...p }) });
      expect(report.pass).toBe(true);
      expect(polls).toBeGreaterThan(1);
      const loading = seen.filter((p) => p.id === 'load' && p.status === 'start' && p.elapsedSec !== undefined);
      expect(loading.length).toBeGreaterThan(0);
      expect(loading[0].detail).toMatch(/^Loading \d+ s$/);
      expect(loading[0].elapsedSec).toBeGreaterThanOrEqual(1);
    });
  });

  it('rejects an unknown gate and an unknown recipe', async () => {
    await session({ handler: happyHandler({ loaded: false }) }, async () => {
      await expect(runGates('fixture', { gates: ['nope' as GateId] })).rejects.toThrow(/Unknown gate/);
      await expect(runGates('missing-recipe')).rejects.toThrow(/No recipe/);
    });
  });
});
