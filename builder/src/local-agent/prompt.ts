// The one-question menu prompt for the local builder model.
//
// Turn 1 and turn 2 share a byte-identical fixed prefix (the task, the recipe, the
// rules); only the changing suffix (failing gate, tried list, menu) differs, so the
// router reuses the cached prompt. buildMenuPrompt returns {prefix, suffix}; the test
// asserts the prefix is byte-identical between two turns of one build.
import type { GateReport } from '../types.js';
import type { CandidateFix, TriedFix } from './fixes.js';

export interface MenuPrompt {
  /** Fixed text first: identical bytes for every turn of a build. */
  prefix: string;
  /** Changing part last: failing gate, tried list, numbered menu. */
  suffix: string;
  /** The full prompt sent to the model. */
  text: string;
  /** Valid choice numbers (1..fixes.length, where the last fix is always "stop"). */
  maxChoice: number;
}

export const MENU_DETAIL_CHARS = 500;
export const MENU_MAX_ACTIONS = 4;

function recipeLine(recipe: { id: string; title: string; memoryGB: number; files: { saveAs: string }[] }): string {
  return `Recipe: ${recipe.id} — ${recipe.title}. Memory: ${recipe.memoryGB} GB. Files: ${recipe.files.length}.`;
}

function triedLine(tried: TriedFix[]): string {
  if (tried.length === 0) return 'Already tried: nothing yet.';
  return `Already tried: ${tried.map((t) => t.changed).join('; ')}.`;
}

function clipDetail(detail: string): string {
  const oneLine = detail.replace(/\s+/g, ' ').trim();
  return oneLine.length > MENU_DETAIL_CHARS ? `${oneLine.slice(0, MENU_DETAIL_CHARS)}…` : oneLine;
}

/** The fixed prefix: task, recipe, rules. Nothing turn-specific may enter here. */
export function menuPrefix(recipe: { id: string; title: string; memoryGB: number; files: { saveAs: string }[] }): string {
  return [
    `You set up the local recipe "${recipe.id}" on this PC by picking ONE numbered action.`,
    'You cannot run tools. Reply with JSON only: {"choice": <number>, "why": "<one sentence>"}.',
    'Pick the stop action only when no action below can plausibly help.',
    '',
    recipeLine(recipe),
    '',
  ].join('\n');
}

/**
 * The changing suffix: the one failing gate (trimmed), what was tried, and a menu of
 * 2 to 5 actions. The last menu entry is always "stop and tell the user".
 */
export function menuSuffix(report: GateReport, tried: TriedFix[], fixes: CandidateFix[]): string {
  const failing = report.gates.find((gate) => gate.status === 'fail') ?? report.gates[0];
  if (!failing) throw new Error('The gate report lists no gates, so there is no menu.');
  const shown = fixes.slice(0, MENU_MAX_ACTIONS);
  if (shown.length === 0) throw new Error('The fixes table lists no action, so there is no menu.');
  const lines = [
    triedLine(tried),
    '',
    `The one failing gate is "${failing.id}". What was measured:`,
    clipDetail(failing.detail),
    'What you can pick:',
    ...shown.map((fix, i) => `${i + 1}. ${fix.title} — ${fix.why}${fix.stop ? ` Tell the user: ${fix.stop}` : ''}`),
  ];
  return lines.join('\n');
}

export function buildMenuPrompt(
  recipe: { id: string; title: string; memoryGB: number; files: { saveAs: string }[] },
  report: GateReport,
  tried: TriedFix[],
  fixes: CandidateFix[],
): MenuPrompt {
  const prefix = menuPrefix(recipe);
  const suffix = menuSuffix(report, tried, fixes.slice(0, MENU_MAX_ACTIONS));
  return { prefix, suffix, text: `${prefix}${suffix}`, maxChoice: Math.min(fixes.length, MENU_MAX_ACTIONS) };
}

/** The JSON schema sent as response_format so the answer cannot be invalid. N is the menu size. */
export function choiceSchema(maxChoice: number): Record<string, unknown> {
  return {
    type: 'json_schema',
    json_schema: {
      name: 'build_choice',
      strict: true,
      schema: {
        type: 'object',
        properties: {
          choice: { type: 'integer', minimum: 1, maximum: maxChoice },
          why: { type: 'string', minLength: 1, maxLength: 200 },
        },
        required: ['choice', 'why'],
        additionalProperties: false,
      },
    },
  };
}

export interface ParsedChoice {
  choice: number;
  why: string;
}

/**
 * Validate the model's answer anyway. Returns null when the answer is invalid or
 * picks "stop": both end the build with the program's own summary.
 */
export function parseChoice(raw: string, fixes: CandidateFix[]): ParsedChoice | null {
  const shown = fixes.slice(0, MENU_MAX_ACTIONS);
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, ' ').trim();
  const start = cleaned.lastIndexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const choice = record.choice;
  const why = record.why;
  if (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 1 || choice > shown.length) return null;
  if (typeof why !== 'string' || !why.trim()) return null;
  const fix = shown[choice - 1];
  if (!fix || fix.stop) return null;
  return { choice, why: why.trim().slice(0, 200) };
}

/** True when the answer is a valid pick of the stop entry. */
export function isStopChoice(raw: string, fixes: CandidateFix[]): boolean {
  const shown = fixes.slice(0, MENU_MAX_ACTIONS);
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, ' ').trim();
  const start = cleaned.lastIndexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return false;
  try {
    const value = JSON.parse(cleaned.slice(start, end + 1)) as { choice?: unknown };
    if (typeof value.choice !== 'number' || !Number.isInteger(value.choice)) return false;
    const fix = shown[value.choice - 1];
    return fix?.stop !== undefined && fix.stop.length > 0;
  } catch {
    return false;
  }
}
