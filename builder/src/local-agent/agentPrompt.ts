// System prompt for the local agent loop: the same instructions Copilot gets.
//
// buildPrompt(recipe, null) is the dry-run text: recipe, rules, TROUBLESHOOTING and
// the allowed preset keys, with no measurements. It is byte-stable for one recipe,
// so it stays byte-identical every turn (and matches turn 1) while the gate report
// and tool outputs are appended after as user/tool messages.
import type { GateReport } from '../types.js';
import type { CatalogRecipe } from '../settings.js';
import { buildPrompt } from '../copilot/prompt.js';

/** Byte-stable system prompt: the same instructions Copilot gets, no measurements. */
export function buildAgentSystem(recipe: CatalogRecipe): string {
  return `${buildPrompt(recipe, null)}\n\n${STOP_RULES}`;
}

/**
 * When to stop instead of acting. Appended here (not in the shared Copilot
 * prompt) so it guides only the local agent loop and builder-eval, which share
 * this system prompt. Short on purpose: the prompt cache reuses it, so it costs
 * tokens once per build.
 */
const STOP_RULES = [
  'Stop and tell the user what to do instead of acting when the problem is outside what the tools can change:',
  'no disk space left, the port belongs to a program this repo did not start, the router fails in a way no preset',
  'explains, or your own tool call failed the quality check. After an action answers with a failure twice, stop and',
  'report instead of trying a third time.',
].join('\n');

/** The changing user message: the failing report plus how many tool turns are left. */
export function buildAgentUser(report: GateReport, turnsLeft: number): string {
  return [
    'The harness measured this failing report. Fix it with the tools, then call run_gates.',
    JSON.stringify(report, null, 2),
    '',
    `You have ${turnsLeft} tool turns left this attempt.`,
    'When every gate passes, or when no safe tool can help, stop calling tools and say in one plain sentence what is left.',
  ].join('\n');
}
