import { describe, expect, it } from 'vitest';
import {
  capabilityFromCatalog,
  capabilityFromProps,
  contextOptions,
  recommendedLabel,
  thinkingCapability,
  thinkingZeroLimit,
  validateUserSetting,
} from '../src/lib/modelSettings';

describe('model settings validation', () => {
  it('accepts each key in range and names the bad value', () => {
    expect(validateUserSetting('reasoning', 'on')).toEqual({ ok: true, value: 'on' });
    expect(validateUserSetting('reasoning', 'off')).toEqual({ ok: true, value: 'off' });
    expect(validateUserSetting('reasoning', 'maybe')).toEqual({ ok: false, error: 'Thinking must be on or off, not maybe.' });
    expect(validateUserSetting('reasoning-effort', 'low')).toEqual({ ok: true, value: 'low' });
    expect(validateUserSetting('reasoning-budget', -1)).toEqual({ ok: true, value: -1 });
    expect(validateUserSetting('reasoning-budget', 0)).toEqual({ ok: true, value: 0 });
    expect(validateUserSetting('reasoning-budget', 2048)).toEqual({ ok: true, value: 2048 });
    expect(validateUserSetting('reasoning-budget', -2).ok).toBe(false);
    expect(validateUserSetting('reasoning-budget-message', 'Brief wrap-up.')).toEqual({ ok: true, value: 'Brief wrap-up.' });
    expect(validateUserSetting('reasoning-budget-message', 'a\nb').ok).toBe(false);
    expect(validateUserSetting('temp', 0.6)).toEqual({ ok: true, value: 0.6 });
    expect(validateUserSetting('temp', 2.1).ok).toBe(false);
    expect(validateUserSetting('top-p', 0.95)).toEqual({ ok: true, value: 0.95 });
    expect(validateUserSetting('top-p', 1.5).ok).toBe(false);
    expect(validateUserSetting('top-k', 20)).toEqual({ ok: true, value: 20 });
    expect(validateUserSetting('top-k', -1).ok).toBe(false);
    expect(validateUserSetting('min-p', 0)).toEqual({ ok: true, value: 0 });
    expect(validateUserSetting('repeat-penalty', 1.03)).toEqual({ ok: true, value: 1.03 });
    expect(validateUserSetting('ctx-size', 131072)).toEqual({ ok: true, value: 131072 });
    expect(validateUserSetting('ctx-size', 100).ok).toBe(false);
    expect(validateUserSetting('nope', 1)).toEqual({ ok: false, error: "Unknown setting 'nope'." });
  });
});

describe('thinking capabilities', () => {
  it('reads the catalog field when it was measured', () => {
    expect(capabilityFromCatalog({ toggle: true, efforts: ['low', 'medium'] })).toEqual({ mode: 'switchable', efforts: ['low', 'medium'], source: 'catalog' });
    expect(capabilityFromCatalog({ toggle: false })).toEqual({ mode: 'always', efforts: [], source: 'catalog' });
    expect(capabilityFromCatalog(undefined)).toBeNull();
    expect(capabilityFromCatalog({ toggle: 'yes' })).toBeNull();
  });
  it('reads the router template caps otherwise', () => {
    const props = { chat_template_caps: { enable_thinking: true }, reasoning_effort_levels: ['low', 'medium', 'high'] };
    expect(capabilityFromProps(props)).toEqual({ mode: 'switchable', efforts: ['low', 'medium', 'high'], source: 'template' });
    expect(capabilityFromProps({ reasoning_effort_levels: ['low'], reasoning_effort_rejected: true })?.efforts).toEqual([]);
    expect(capabilityFromProps({ chat_template: '... <think> ...' })).toEqual({ mode: 'always', efforts: [], source: 'template' });
    expect(capabilityFromProps({})).toBeNull();
    expect(capabilityFromProps(null)).toBeNull();
  });
  it('offers exactly the levels the template accepts, minus the rejected ones', () => {
    // Qwen4 35B-A3B: low, high, xhigh (rejected: minimal, medium, max).
    expect(capabilityFromProps({
      chat_template_caps: {
        enable_thinking: true,
        reasoning_effort_levels: ['low', 'high', 'xhigh'],
        reasoning_effort_rejected: ['minimal', 'medium', 'max'],
      },
    })).toEqual({ mode: 'switchable', efforts: ['low', 'high', 'xhigh'], source: 'template' });
    // Qwen3.8 27B: low, medium, xhigh (rejected: minimal, high, max), reported top-level.
    expect(capabilityFromProps({
      reasoning_effort_levels: ['low', 'medium', 'xhigh'],
      reasoning_effort_rejected: ['minimal', 'high', 'max'],
      chat_template: '{% if reasoning_effort == "low" %}',
    })).toEqual({ mode: 'switchable', efforts: ['low', 'medium', 'xhigh'], source: 'template' });
    // MiniCPM-V 4.7: no effort levels, so the card hides the Effort control.
    expect(capabilityFromProps({
      chat_template_caps: { enable_thinking: true },
    })).toEqual({ mode: 'switchable', efforts: [], source: 'template' });
    // Inkling 2 Mini: every level listed, rejected ones still hidden.
    expect(capabilityFromProps({
      chat_template_caps: {
        enable_thinking: true,
        reasoning_effort_levels: ['none', 'minimal', 'low', 'medium', 'high', 'max'],
        reasoning_effort_rejected: ['none'],
      },
    })).toEqual({ mode: 'switchable', efforts: ['minimal', 'low', 'medium', 'high', 'max'], source: 'template' });
    // A rejected array at the top level joins the caps one.
    expect(capabilityFromProps({
      reasoning_effort_levels: ['low', 'high'],
      reasoning_effort_rejected: ['low'],
      chat_template_caps: { enable_thinking: true, reasoning_effort_rejected: ['high'] },
    })).toEqual({ mode: 'switchable', efforts: [], source: 'template' });
  });
  it('prefers the catalog, falls back to the template, hides the field otherwise', () => {
    const props = { chat_template_caps: { enable_thinking: true }, reasoning_effort_levels: ['low'] };
    expect(thinkingCapability({ thinking: { toggle: true, efforts: ['low', 'high'] } }, props)).toEqual({ mode: 'switchable', efforts: ['low', 'high'], source: 'catalog' });
    expect(thinkingCapability({}, props).source).toBe('template');
    expect(thinkingCapability({}, undefined)).toEqual({ mode: 'none', efforts: [], source: 'template' });
  });
});

describe('zero thinking limits', () => {
  it('allows zero unless the catalog says it breaks or does nothing', () => {
    expect(thinkingZeroLimit(undefined)).toBe(true);
    expect(thinkingZeroLimit(null)).toBe(true);
    expect(thinkingZeroLimit('switchable')).toBe(true);
    expect(thinkingZeroLimit({ toggle: true, off: 'switch' })).toBe(true);
    expect(thinkingZeroLimit({ toggle: true, zeroLimit: true })).toBe(true);
    // Inkling loops forever on 0; Muse Glimmer and Nemotron ignore it.
    expect(thinkingZeroLimit({ toggle: false, zeroLimit: false })).toBe(false);
    expect(thinkingZeroLimit({ toggle: true, off: 'switch', zeroLimit: false })).toBe(false);
  });
});

describe('context options and recommendations', () => {
  const recipe = { memoryGB: 28, preset: { 'ctx-size': 262144 }, fitGB: { '32768': 20, '262144': 30 } };
  it('offers only sizes that fit this PC, never above the catalog context', () => {
    expect(contextOptions(recipe, 25)).toEqual([131072, 65536, 32768]);
    expect(contextOptions(recipe, null)).toEqual([262144, 131072, 65536, 32768]);
    expect(contextOptions(recipe, 15)).toEqual([]);
    expect(contextOptions({ memoryGB: 28, preset: {} }, 25)).toEqual([]);
  });
  it('labels the recommendation honestly', () => {
    expect(recommendedLabel({ temp: 0.6 }, 'temp')).toBe('Recommended: 0.6');
    expect(recommendedLabel({}, 'temp')).toBe('Recommended: engine default');
    expect(recommendedLabel({}, 'reasoning-budget-message')).toBe('Recommended: none');
    expect(recommendedLabel({ 'reasoning-budget': -1 }, 'reasoning-budget')).toBe('Recommended: unlimited');
  });
});
