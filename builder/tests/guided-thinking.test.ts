// One guided request shape per thinking capability, used by the live guided
// builder and by builder-eval alike.
import { describe, expect, it } from 'vitest';
import { GUIDED_MAX_TOKENS, GUIDED_THINKING_MAX_TOKENS, guidedRequest } from '../src/local-agent/guidedThinking.js';

describe('guided request shape', () => {
  it('switches thinking off where the template allows it', () => {
    expect(guidedRequest(undefined)).toEqual({ reasoningEffort: 'none', enableThinking: false, maxTokens: GUIDED_MAX_TOKENS });
    expect(guidedRequest({ toggle: true, off: 'switch' })).toEqual({ reasoningEffort: 'none', enableThinking: false, maxTokens: GUIDED_MAX_TOKENS });
    expect(GUIDED_MAX_TOKENS).toBe(200);
  });

  it('ends thinking at once with a zero budget where the switch is ignored', () => {
    // LFM2.5: reasoning stays on, no effort level is sent (mirrors the presets writer).
    expect(guidedRequest({ toggle: true, off: 'budget' })).toEqual({ enableThinking: true, thinkingBudget: 0, maxTokens: GUIDED_MAX_TOKENS });
  });

  it('gives always-thinking models their lowest real effort and room to think', () => {
    // Inkling: "none" never stops the think, so the lowest real effort is minimal.
    expect(guidedRequest({ toggle: false, efforts: ['none', 'minimal', 'low', 'medium', 'high', 'max'], zeroLimit: false })).toEqual({
      reasoningEffort: 'minimal',
      enableThinking: true,
      maxTokens: GUIDED_THINKING_MAX_TOKENS,
    });
    expect(GUIDED_THINKING_MAX_TOKENS).toBe(1024);
    // No listed levels: no effort is sent, but the room stays.
    expect(guidedRequest({ toggle: false })).toEqual({ enableThinking: true, maxTokens: GUIDED_THINKING_MAX_TOKENS });
  });

  it('never sends a zero budget for models that ignore or loop on it', () => {
    for (const thinking of [
      { toggle: false, efforts: ['none', 'minimal', 'low'], zeroLimit: false },
      { toggle: true, off: 'switch', zeroLimit: false },
    ] as const) {
      expect(guidedRequest(thinking).thinkingBudget).toBeUndefined();
    }
  });
});
