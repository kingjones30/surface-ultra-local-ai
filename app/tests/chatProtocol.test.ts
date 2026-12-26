import { describe, expect, it } from 'vitest';
import catalog from '../../recipes/catalog.json';
import { sanitizeCompletion } from '../electron/features/chat/body';
import { createChat, type ChatMessage } from '../electron/features/chat/store';
import { cspAllowsLoopback } from '../src/features/chat/csp';
import {
  buildCompletionBody,
  hudText,
  imageFileError,
  isVisionRecipe,
  lastUserIndex,
  markFailed,
  markStopped,
  MAX_IMAGE_BYTES,
  mergeTimings,
  applyPropsVision,
  modelPhase,
  modelVision,
  nextSettingsForModel,
  parseChatPayload,
  parseRouterModels,
  parseTimings,
  shouldPreload,
  presetDefaults,
  readPropsVision,
  readRouterVision,
  reduceChatStream,
  routerModelLabels,
  showNoModelsNotice,
  snapshotFromBody,
  titleFromMessage,
} from '../src/features/chat/protocol';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function assistant(content = ''): ChatMessage {
  return {
    id: AID,
    role: 'assistant',
    content,
    reasoning: '',
    image: null,
    timings: null,
    finish: null,
    stopped: false,
    error: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('router policy and model list', () => {
  it('allows loopback only when the policy says so', () => {
    expect(cspAllowsLoopback(null, 9930)).toBe(true);
    expect(cspAllowsLoopback('', 9930)).toBe(true);
    expect(cspAllowsLoopback('img-src *', 9930)).toBe(true);
    expect(cspAllowsLoopback("default-src 'self'", 9930)).toBe(false);
    expect(cspAllowsLoopback("default-src 'none'", 9930)).toBe(false);
    expect(cspAllowsLoopback('connect-src http://127.0.0.1:9930', 9930)).toBe(true);
    expect(cspAllowsLoopback('connect-src http://127.0.0.1:9930', 9931)).toBe(false);
    expect(cspAllowsLoopback('connect-src http://127.0.0.1:*', 9940)).toBe(true);
    expect(cspAllowsLoopback('connect-src *', 9930)).toBe(true);
    expect(cspAllowsLoopback('connect-src http://127.0.0.1', 9930)).toBe(false);
  });

  it('reads load state from /models and falls back to a bare id list', () => {
    const parsed = parseRouterModels({
      data: [
        { id: 'muse-glimmer-30b-fast', status: { value: 'loaded' } },
        { id: 'qwen3.8-27b-fast', status: 'loading' },
        { id: '' },
        'skip',
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.models).toEqual([
      { id: 'muse-glimmer-30b-fast', status: 'loaded', vision: null },
      { id: 'qwen3.8-27b-fast', status: 'loading', vision: null },
    ]);
    expect(modelPhase({ routerOk: true, listed: true, status: 'Loaded' })).toBe('loaded');
    expect(modelPhase({ routerOk: false, listed: false, status: null })).toBe('down');
    expect(modelPhase({ routerOk: true, listed: false, status: null })).toBe('missing');
    expect(modelPhase({ routerOk: true, listed: true, status: null })).toBe('unknown');
    expect(modelPhase({ routerOk: true, listed: true, status: 'warming' })).toBe('other');
    const snap = snapshotFromBody('/v1/models', JSON.stringify({ data: [{ id: 'muse-glimmer-30b-fast' }] }));
    expect(snap).toEqual({ ok: true, error: null, source: '/v1/models', models: [{ id: 'muse-glimmer-30b-fast', status: null, vision: null }] });
    expect(routerModelLabels(snap)).toEqual(['muse-glimmer-30b-fast']);
    expect(routerModelLabels({ ok: false, error: 'down', source: null, models: [] })).toEqual([]);
    expect(snapshotFromBody('/models', '{').ok).toBe(false);
  });
});

describe('catalog presets and vision', () => {
  it('uses each recipe preset and treats only an mmproj file as vision', () => {
    for (const recipe of catalog.recipes) {
      expect(presetDefaults(recipe).temperature).toBe(recipe.preset.temp);
      expect(presetDefaults(recipe).maxTokens).toBeNull();
      expect(isVisionRecipe(recipe)).toBe(recipe.files.some((file) => file.role === 'mmproj'));
    }
    // A recipe with no mmproj file stays text-only even if its Copilot block claims vision.
    const textOnly = catalog.recipes.find((recipe) => recipe.id === 'nemotron-3.5-lightning-fast');
    expect(textOnly).toBeTruthy();
    expect(isVisionRecipe({ ...textOnly!, copilot: { ...textOnly!.copilot, vision: true } })).toBe(false);
    const withProjector = {
      id: 'gemma-4-e4b-fast',
      status: {
        value: 'loaded',
        args: ['--model', 'models/model.gguf', '--mmproj', 'models/mmproj.gguf'],
        preset: 'mmproj = models/mmproj.gguf\n',
      },
      architecture: { input_modalities: ['text', 'image', 'audio'], output_modalities: ['text'] },
    };
    expect(readRouterVision(withProjector)).toBe(true);
    expect(readRouterVision({ id: 'text-only', architecture: { input_modalities: ['text'] } })).toBe(false);
    expect(readRouterVision({ id: 'sidecar', sidecars: ['mmproj'], architecture: { input_modalities: ['text'] } })).toBe(true);
    expect(readRouterVision({ id: 'bare' })).toBeNull();
    expect(readPropsVision({ modalities: { vision: true } })).toBe(true);
    expect(readPropsVision({ modalities: { vision: false } })).toBe(false);
    expect(readPropsVision({ role: 'router', model_path: 'none' })).toBeNull();
    expect(readPropsVision({ mmproj: 'models/mmproj.gguf' })).toBe(true);
    const unknown = { id: 'gemma-4-e4b-fast', status: 'loaded', vision: null as boolean | null };
    const known = { id: 'other', status: 'unloaded', vision: false as boolean | null };
    expect(applyPropsVision([unknown, known], true)).toEqual([{ ...unknown, vision: true }, known]);
    expect(applyPropsVision([
      { id: 'a', status: 'unloaded', vision: null },
      { id: 'b', status: 'unloaded', vision: null },
    ], true)).toEqual([
      { id: 'a', status: 'unloaded', vision: null },
      { id: 'b', status: 'unloaded', vision: null },
    ]);
    expect(applyPropsVision([{ id: 'only', status: null, vision: null }], false)).toEqual([{ id: 'only', status: null, vision: false }]);
    const routerUp = { ok: true, error: null, source: '/models' as const, models: [] };
    expect(modelVision({ routerModel: { vision: true }, recipe: textOnly, router: routerUp })).toBe(true);
    expect(modelVision({ routerModel: { vision: false }, recipe: catalog.recipes.find((recipe) => recipe.files.some((file) => file.role === 'mmproj')), router: routerUp })).toBe(false);
    expect(modelVision({ routerModel: { vision: null }, recipe: textOnly, router: routerUp })).toBe(false);
    expect(modelVision({ routerModel: null, recipe: null, router: null })).toBeNull();
    expect(modelVision({ routerModel: null, recipe: null, router: routerUp })).toBe(false);
    expect(showNoModelsNotice({ live: true, downloadedCount: 0, router: null })).toBe(false);
    expect(showNoModelsNotice({ live: true, downloadedCount: 0, router: { ok: false, error: 'down', source: null, models: [] } })).toBe(true);
    expect(showNoModelsNotice({ live: true, downloadedCount: 0, router: routerUp })).toBe(true);
    expect(showNoModelsNotice({ live: true, downloadedCount: 0, router: { ...routerUp, models: [{ id: 'gemma-4-e4b-fast', status: 'loaded', vision: true }] } })).toBe(false);
    expect(showNoModelsNotice({ live: true, downloadedCount: 1, router: routerUp })).toBe(false);
    expect(showNoModelsNotice({ live: false, downloadedCount: 0, router: routerUp })).toBe(false);
    expect(presetDefaults({ preset: { temp: 0.4, 'max-tokens': 128 } })).toEqual({ temperature: 0.4, maxTokens: 128 });
  });

  it('keeps a custom temperature when the model changes', () => {
    const previous = { preset: { temp: 0.6 } };
    const next = { preset: { temp: 1 } };
    const settings = { systemPrompt: 'Stay', temperature: 0.6, maxTokens: null };
    expect(nextSettingsForModel(settings, previous, next)).toEqual({ systemPrompt: 'Stay', temperature: 1, maxTokens: null });
    expect(nextSettingsForModel({ ...settings, temperature: 0.2 }, previous, next).temperature).toBe(0.2);
  });
});

describe('timings, stream reduce, and request body', () => {
  it('reads llama.cpp timings and does not invent missing numbers', () => {
    expect(parseTimings({})).toBeNull();
    expect(parseTimings({ predicted_per_second: 12.34, prompt_n: 3, draft_n: 4, draft_n_accepted: 1 })).toEqual({
      predictedPerSecond: 12.34,
      promptPerSecond: null,
      predictedTokens: null,
      promptTokens: 3,
      draftN: 4,
      draftAccepted: 1,
      cachedTokens: null,
    });
    const merged = mergeTimings(
      { predictedPerSecond: 10, promptPerSecond: 8, predictedTokens: 1, promptTokens: 2, draftN: null, draftAccepted: null, cachedTokens: null },
      { predictedPerSecond: null, promptPerSecond: 9, predictedTokens: 5, promptTokens: null, draftN: 2, draftAccepted: null, cachedTokens: null },
    );
    expect(merged).toEqual({
      predictedPerSecond: 10,
      promptPerSecond: 9,
      predictedTokens: 5,
      promptTokens: 2,
      draftN: 2,
      draftAccepted: null,
      cachedTokens: null,
    });
    expect(hudText(null)).toEqual({ generation: '—', prompt: '—', tokens: '—', drafts: null, cache: null, empty: true });
    expect(hudText(merged).generation).toBe('10 tok/s');
    expect(hudText(merged).drafts).toBe('— accepted of 2 drafted');
  });

  it('appends content and reasoning, keeps text on [DONE], and records errors', () => {
    let chat = createChat({ id: ID, modelId: 'qwen3.8-27b-fast', now: '2026-01-01T00:00:00.000Z' });
    chat = { ...chat, messages: [assistant()] };
    const first = JSON.stringify({
      choices: [{ delta: { content: 'Hello', reasoning_content: 'Think' } }],
      timings: { predicted_per_second: 10, prompt_n: 3 },
    });
    chat = reduceChatStream(chat, AID, { type: 'data', data: first });
    chat = reduceChatStream(chat, AID, {
      type: 'data',
      data: JSON.stringify({ choices: [{ delta: { content: '!', reasoning: ' more' }, finish_reason: 'stop' }], timings: { predicted_n: 2 } }),
    });
    chat = reduceChatStream(chat, AID, { type: 'done' });
    expect(chat.messages[0].content).toBe('Hello!');
    expect(chat.messages[0].reasoning).toBe('Think more');
    expect(chat.messages[0].finish).toBe('stop');
    expect(chat.messages[0].timings?.predictedPerSecond).toBe(10);
    expect(chat.messages[0].timings?.predictedTokens).toBe(2);
    expect(chat.messages[0].timings?.promptTokens).toBe(3);
    const failed = reduceChatStream(chat, AID, { type: 'error', message: 'nope' });
    expect(failed.messages[0].content).toBe('Hello!');
    expect(failed.messages[0].error).toBe('nope');
    expect(markStopped(failed, AID).messages[0].stopped).toBe(false);
    expect(markStopped(chat, AID).messages[0].stopped).toBe(true);
    expect(markFailed(chat, AID, 'down').messages[0].error).toBe('down');
    expect(parseChatPayload('not-json')).toBeNull();
  });

  it('builds a stream body the sanitizer will accept, and drops remote images', () => {
    const user: ChatMessage = {
      id: UID,
      role: 'user',
      content: 'Look',
      reasoning: '',
      image: { mediaType: 'image/png', dataUrl: 'data:image/png;base64,aaaa' },
      timings: null,
      finish: null,
      stopped: false,
      error: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const chat = createChat({
      id: ID,
      modelId: 'muse-glimmer-30b-fast',
      settings: { systemPrompt: 'Be brief.', temperature: 1, maxTokens: 32 },
    });
    const body = buildCompletionBody({
      model: 'muse-glimmer-30b-fast',
      settings: chat.settings,
      messages: [user, assistant('')],
    });
    expect(body.stream).toBe(true);
    expect(body.temperature).toBe(1);
    expect(body.max_tokens).toBe(32);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'Be brief.' });
    expect(body.messages).toHaveLength(2);
    const clean = sanitizeCompletion({ ...body, stream: false, cache_prompt: false });
    expect(clean).toEqual(body);
    expect(clean && 'cache_prompt' in clean).toBe(false);
    expect(sanitizeCompletion({
      model: 'muse-glimmer-30b-fast',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }],
    })).toBeNull();
    expect(imageFileError('image/png', MAX_IMAGE_BYTES)).toBeNull();
    expect(imageFileError('image/png', MAX_IMAGE_BYTES + 1)).toBe('size');
    expect(imageFileError('image/bmp', 10)).toBe('type');
    expect(lastUserIndex([assistant('a'), user])).toBe(1);
    expect(titleFromMessage('  hello   tide  ', false)).toBe('hello tide');
    expect(titleFromMessage('x'.repeat(60), false).endsWith('…')).toBe(true);
    expect(titleFromMessage('', true)).toBe('Image');
  });
});

describe('prompt cache reuse in the HUD', () => {
  it('reads llama.cpp cache_n and shows reused of total prompt', () => {
    const t = parseTimings({ prompt_n: 22, cache_n: 1840, predicted_n: 40, predicted_per_second: 50, prompt_per_second: 900 });
    expect(t?.cachedTokens).toBe(1840);
    expect(hudText(t).cache).toBe('1840 of 1862 reused (99%)');
  });
  it('shows nothing when the router does not report it (never a made-up zero)', () => {
    const t = parseTimings({ prompt_n: 22, predicted_n: 40 });
    expect(t?.cachedTokens).toBeNull();
    expect(hudText(t).cache).toBeNull();
    expect(hudText(null).cache).toBeNull();
  });
  it('reports a cold first turn as 0% reused', () => {
    expect(hudText(parseTimings({ prompt_n: 500, cache_n: 0 })).cache).toBe('0 of 500 reused (0%)');
  });
  it('keeps the cache count when a later chunk carries only speed', () => {
    const merged = mergeTimings(parseTimings({ cache_n: 100, prompt_n: 5 }), parseTimings({ predicted_per_second: 40 }));
    expect(merged?.cachedTokens).toBe(100);
  });
});

describe('preload on model pick', () => {
  const base = { live: true, id: 'qwen4-35b-a3b-fast', routerOk: true, listed: true, status: 'unloaded' };
  it('loads a listed model that is not loaded yet', () => {
    expect(shouldPreload(base)).toBe(true);
    expect(shouldPreload({ ...base, status: null })).toBe(true);
  });
  it('does nothing when it is loaded or loading, the router is down, or in preview', () => {
    expect(shouldPreload({ ...base, status: 'loaded' })).toBe(false);
    expect(shouldPreload({ ...base, status: 'Loading' })).toBe(false);
    expect(shouldPreload({ ...base, routerOk: false })).toBe(false);
    expect(shouldPreload({ ...base, listed: false })).toBe(false);
    expect(shouldPreload({ ...base, live: false })).toBe(false);
    expect(shouldPreload({ ...base, id: '' })).toBe(false);
  });
});
