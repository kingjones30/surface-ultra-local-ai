// One menu question, one request body: the guided request shape lives here, used
// by both the live guided builder (local-agent/run.ts via ask.ts) and
// builder-eval (eval.ts). Driven by the recipe's catalog thinking block, measured
// on engine 12974-3: most recipes switch thinking off; LFM2.5 (off "budget")
// ignores the switch and only honors a zero token budget; Muse Glimmer and
// Inkling always think (the switch only shortens it), so they get their lowest
// real effort and room for the short think plus the answer.
import type { CatalogRecipe } from '../settings.js';

/** Tokens for one menu answer when thinking is off. */
export const GUIDED_MAX_TOKENS = 200;
/** Tokens for one menu answer when the model thinks while answering: room for
 * the short think (110-150 chars measured) plus the answer on longer prompts. */
export const GUIDED_THINKING_MAX_TOKENS = 1024;

export interface GuidedRequest {
  reasoningEffort?: string;
  enableThinking: boolean;
  thinkingBudget?: number;
  maxTokens: number;
}

/** The lowest listed level, skipping "none": "none" never stops an
 * always-thinking template (measured: it only shortens the think). */
function lowestEffort(efforts: unknown): string | undefined {
  if (!Array.isArray(efforts)) return undefined;
  const levels = efforts.filter((e): e is string => typeof e === 'string' && e.length > 0);
  const real = levels.filter((e) => e.toLowerCase() !== 'none');
  return (real.length > 0 ? real : levels)[0];
}

export function guidedRequest(thinking: CatalogRecipe['thinking']): GuidedRequest {
  if (thinking?.off === 'budget') {
    // The switch is ignored; only a zero token budget ends the think now.
    // Reasoning stays on and no effort is sent (mirrors the presets writer).
    return { enableThinking: true, thinkingBudget: 0, maxTokens: GUIDED_MAX_TOKENS };
  }
  if (thinking && thinking.toggle === false) {
    // Always thinks: lowest real effort, room for the short think plus the
    // answer. A zero budget is never sent here (it loops Inkling; Muse ignores
    // it), whatever zeroLimit says.
    const effort = lowestEffort(thinking.efforts);
    return {
      ...(effort ? { reasoningEffort: effort } : {}),
      enableThinking: true,
      maxTokens: GUIDED_THINKING_MAX_TOKENS,
    };
  }
  return { reasoningEffort: 'none', enableThinking: false, maxTokens: GUIDED_MAX_TOKENS };
}
