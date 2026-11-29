import { ALLOWED_PRESET_KEYS, type GateReport, type PresetKey } from '../types.js';
import type { CatalogRecipe } from '../settings.js';
import { AGENT_TOOL_NAMES, BUILDER_MCP_SERVER } from './tools.js';

export function presetKeyLines(): string {
  const lines: string[] = [];
  for (const key of Object.keys(ALLOWED_PRESET_KEYS) as PresetKey[]) {
    const spec = ALLOWED_PRESET_KEYS[key];
    if (spec.kind === 'int') {
      lines.push(`- ${key}: integer from ${spec.min} to ${spec.max}`);
    } else {
      lines.push(`- ${key}: one of ${spec.values.map((v) => JSON.stringify(v)).join(', ')}`);
    }
  }
  return lines.join('\n');
}

function catalogSummary(recipe: CatalogRecipe): string {
  const files = recipe.files.map((f) => `${f.role}: ${f.saveAs} (${f.size} bytes)`).join('\n');
  const highlight = recipe.highlight ? `\nHighlight (from the catalog): ${recipe.highlight}` : '';
  return [
    `Id: ${recipe.id}`,
    `Title: ${recipe.title}`,
    `Family: ${recipe.family}`,
    `Summary: ${recipe.summary}${highlight}`,
    `Memory: ${recipe.memoryGB} GB`,
    `Copilot display name: ${recipe.copilot.name}`,
    `Vision: ${recipe.copilot.vision ? 'yes' : 'no'}`,
    `Max prompt tokens: ${recipe.copilot.maxPromptTokens}`,
    `Catalog preset: ${JSON.stringify(recipe.preset)}`,
    `Files:\n${files}`,
  ].join('\n');
}

/**
 * Prompt for one Copilot attempt. `report` is the harness measurement that just failed.
 * A dry run passes null: nothing has been measured, so no gate numbers are invented.
 */
export function buildPrompt(recipe: CatalogRecipe, report: GateReport | null): string {
  const reportText = report
    ? JSON.stringify(report, null, 2)
    : 'Not measured. This is a dry run. When a gate fails, this section is the GateReport JSON from runGates().';
  return [
    `Set up the local recipe "${recipe.id}" on this PC.`,
    `You can act only by calling tools on the MCP server ${BUILDER_MCP_SERVER}.`,
    'You have no shell, no file tools, and no other MCP server.',
    '',
    'Recipe',
    catalogSummary(recipe),
    '',
    'Failing gate report',
    reportText,
    '',
    'Rules',
    `- Use only these ${BUILDER_MCP_SERVER} tools: ${AGENT_TOOL_NAMES.join(', ')}.`,
    '- Call get_preset before you change anything, so you see the catalog preset and the current overrides.',
    '- Change one preset setting at a time.',
    '- Call run_gates after each change.',
    '- Stop when all gates pass, or when you have no further safe idea.',
    '- Never claim success yourself. Only the harness runGates() measurement decides that a gate passed.',
    '',
    'Allowed preset keys',
    presetKeyLines(),
    '',
    'Any other preset key is rejected. Do not change a key that is not in that list.',
  ].join('\n');
}
