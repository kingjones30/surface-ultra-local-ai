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
 * What to look at and what to try when a gate fails. Starting points, not a script: the agent decides from the gate
 * detail, the logs and check_pc, within the tools and preset keys it has.
 */
export const TROUBLESHOOTING = [
  'When something does not work',
  'These are starting points, not a script. Read the failing gate\'s detail, call read_log with source "router" (and "builder" when a tool itself failed), call check_pc, then decide. Try the fix the evidence points to first, in any order. If a change makes a gate worse, set that key back to its catalog value before you try something else.',
  '- Engine: check_pc reports engineFound, engineVersion and engineProblem. If the engine is missing or does not start, no tool can fix it: stop. If engineProblem names Smart App Control (exit code 0xC0E90002), tell the user to open Windows Security › App & browser control › Smart App Control, choose Off, then start the build again; downloading the engine again does not help. Otherwise tell the user to open Engine in Super Ultra and click Download.',
  '- A gate whose measured.setupStep is set means the build stopped at that step (download_recipe or start_router) before any gate ran; its detail is the step\'s own output.',
  '- files gate, or download_recipe failed:',
  '  - "HTTP 401", "403", "404" or "410", "moved or removed", or "SHA-256 mismatch": the publisher moved, replaced or removed a file. Call check_recipe_files. For each file it marks canPin, call use_recipe_file, then download_recipe, start_router and run_gates. A file that is gone with no replacement, or from an untrusted publisher: stop and tell the user the recipe needs an update (Super Ultra fetches corrected recipes when it starts).',
  '  - "no data arrived", "connection", "curl exit": the network dropped. Call download_recipe once more (it resumes partial files). If it fails the same way, stop: the user must check the internet connection.',
  '  - Not enough disk space: stop and tell the user how much is free (check_pc freeDiskGB) and how much the recipe needs.',
  '  - A file missing or partial with no error: call download_recipe. It resumes partial files and checks every SHA-256.',
  '- router gate, or start_router failed: read the gate detail, the start_router detail and the router log.',
  '  - "It is in config/local-models.ini, so the running router has an older copy": call start_router (it asks the router to reload). If the recipe is still not listed, call start_router with restart true.',
  '  - "It is not in config/local-models.ini": a file is missing (fix the files gate) or this PC\'s memory fit left the recipe out ("Leaving out <recipe>" in the start_router detail): lower ctx-size (131072, then 65536, then 32768) and call start_router again.',
  '  - The port is held by a router this app did not start: stop and tell the user. Do not try other ports.',
  '  - The router does not start: the router log names the reason (often the engine, see Engine above).',
  '- load gate (state failed, or a timeout): find the reason in the router log.',
  '  - Out of memory ("out of memory", "cudaMalloc failed", "failed to allocate", "unable to allocate"): compare the recipe\'s Memory with check_pc modelBudgetGB. Lower ctx-size first (halve it, not below 32768), then ubatch-size 512, then cache-type-k and cache-type-v q8_0, and last spec-type none (it drops the draft model, so generation is slower).',
  '  - The draft or MTP head fails ("draft", "mtp", "spec", a vocabulary mismatch): set spec-type none to confirm the main model loads, then try another spec-type value.',
  '  - "unknown argument", "invalid value", or an unsupported tensor type: the engine is older than the preset needs. Set the keys you changed back to the catalog values. If the catalog preset itself is refused, stop and report engineVersion.',
  '  - The first load of a large file can time out on a slow disk: call load_model once more before you change settings.',
  '  - Flash attention errors: set flash-attn off.',
  '- chat or long-answer gate: if the router log shows the server exited or ran out of memory, treat it as a load failure.',
  '- prompt-cache gate: turn 2 must reuse the prompt of turn 1, and caching stays on. Try cache-type-k and cache-type-v f16, and make sure ctx-size is not below the prompt size.',
  '- speed gate: try spec-draft-n-max one step above and below the catalog value, ubatch-size 1024 or 2048, and flash-attn on. Never trade answer quality for speed.',
  '- quality gate: sampling settings are not yours to change.',
  '  - The image check fails (the vision text is wrong or empty, for example "HERON 024"): the image got too few tokens to read small text. Set image-min-tokens 1024, call start_router, then run_gates; if it still misreads, try 2048.',
  '  - If only the tool-call check fails, report it with the gate detail.',
  '- copilot gate: call register_copilot (it closes the GitHub Copilot app, registers the recipe, and opens Copilot again), then run_gates. If it says Copilot did not close, stop and tell the user to quit Copilot fully (also from the system tray) and run the build again.',
  '- When the fix is outside your tools (the engine, the NVIDIA driver, disk space, the network, an open app), stop and say in one plain sentence what the user must do.',
].join('\n');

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
    '- Change one preset setting at a time, so each run_gates shows what that change did. When the log clearly points to two related settings (for example both cache types), you may change both, and say why.',
    '- Call run_gates after each change.',
    '- Stop when all gates pass, when you have no further safe idea, or when the fix is outside your tools. Then say in one plain sentence what is left.',
    '- Never claim success yourself. Only the harness runGates() measurement decides that a gate passed.',
    '',
    TROUBLESHOOTING,
    '',
    'Allowed preset keys',
    presetKeyLines(),
    '',
    'Any other preset key is rejected. Do not change a key that is not in that list.',
  ].join('\n');
}
