// Turns measured facts into the doctor checklist. Explanations use only those facts.

export type CheckId = 'arm' | 'driver' | 'engine' | 'router' | 'services' | 'recipes' | 'copilot' | 'disk';
export type FixId = 'start-router' | 'start-services' | 'add-copilot' | 'redownload' | 'smart-app-control';
export type CheckStatus = 'pass' | 'fail';

export const CHECK_ORDER: CheckId[] = ['arm', 'driver', 'engine', 'router', 'services', 'recipes', 'copilot', 'disk'];

export const CHECK_TITLES: Record<CheckId, string> = {
  arm: 'Windows on Arm64',
  driver: 'NVIDIA driver',
  engine: 'AI engine',
  router: 'Model router',
  services: 'Voice and search',
  recipes: 'Downloaded models',
  copilot: 'GitHub Copilot',
  disk: 'Free disk space',
};

export const FIX_LABELS: Record<FixId, string> = {
  'start-router': 'Start the router',
  'start-services': 'Start voice and search',
  'add-copilot': 'Add to Copilot',
  redownload: 'Download again',
  'smart-app-control': 'Open Smart App Control',
};

export interface CheckItem {
  id: CheckId;
  title: string;
  status: CheckStatus;
  detail: string;
  fix: FixId | null;
  recipeIds: string[];
}

export interface RecipeFileFact { saveAs: string; size: number }
export interface FileSeen { exists: boolean; size: number | null; part: boolean }

export interface RecipeRollup {
  intact: { id: string; title: string }[];
  partial: { id: string; title: string; problem: string }[];
}

export interface ProviderRow { modelId: string; baseUrl: string }

export interface DoctorFacts {
  platform: string;
  archLabel: string;
  arm64: boolean;
  driverVersion: string | null;
  driverName: string | null;
  driverError: string | null;
  enginePresent: boolean;
  engineVersion: string | null;
  engineError: string | null;
  /** Windows Smart App Control stops the engine (smartAppControl.ts). */
  engineSacBlocked: boolean;
  routerRunning: boolean;
  routerError: string | null;
  servicesRunning: boolean;
  servicesError: string | null;
  npuReady: boolean | null;
  npuError: string | null;
  recipes: RecipeRollup;
  copilotInstalled: boolean;
  copilotDbFound: boolean;
  copilotDbError: string | null;
  /** Downloaded (size-intact) recipes and whether each provider row matches the router. */
  providers: { id: string; title: string; present: boolean; detail: string }[];
  freeBytes: number | null;
  diskError: string | null;
}

export interface HashFileResult {
  saveAs: string;
  ok: boolean;
  detail: string;
}

function item(id: CheckId, status: CheckStatus, detail: string, fix: FixId | null = null, recipeIds: string[] = []): CheckItem {
  return { id, title: CHECK_TITLES[id], status, detail, fix, recipeIds };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  const digits = value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function summarizeRecipes(
  recipes: { id: string; title: string; files: RecipeFileFact[] }[],
  seen: Record<string, FileSeen>,
): RecipeRollup {
  const intact: RecipeRollup['intact'] = [];
  const partial: RecipeRollup['partial'] = [];
  for (const recipe of recipes) {
    if (!recipe.files.length) continue;
    const problems: string[] = [];
    let touched = false;
    for (const file of recipe.files) {
      const got = seen[file.saveAs];
      if (got?.exists || got?.part) touched = true;
      if (!got?.exists) problems.push(`${file.saveAs} is missing`);
      else if (got.size !== file.size) problems.push(`${file.saveAs} is ${got.size ?? 0} bytes and the catalog says ${file.size}`);
    }
    if (problems.length === 0) intact.push({ id: recipe.id, title: recipe.title });
    else if (touched) partial.push({ id: recipe.id, title: recipe.title, problem: problems[0] });
  }
  return { intact, partial };
}

function normUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export function providerGaps(recipes: { id: string; title: string }[], rows: ProviderRow[], wantedBase: string): DoctorFacts['providers'] {
  const wanted = normUrl(wantedBase);
  return recipes.map((recipe) => {
    const hits = rows.filter((row) => row.modelId === recipe.id);
    if (!hits.length) return { id: recipe.id, title: recipe.title, present: false, detail: `${recipe.title} is not in Copilot's model list.` };
    const match = hits.find((row) => normUrl(row.baseUrl) === wanted);
    if (match) return { id: recipe.id, title: recipe.title, present: true, detail: `${recipe.title} points at this PC's router.` };
    return { id: recipe.id, title: recipe.title, present: false, detail: `${recipe.title} is in Copilot, pointed at ${hits[0].baseUrl}.` };
  });
}

export function judgeHashFile(
  file: { saveAs: string; size: number; sha256: string },
  actual: { exists: boolean; size: number | null; sha256: string | null },
): HashFileResult {
  if (!actual.exists) return { saveAs: file.saveAs, ok: false, detail: `${file.saveAs} is missing, so it was not hashed.` };
  if (actual.size !== file.size) return { saveAs: file.saveAs, ok: false, detail: `${file.saveAs} is ${actual.size ?? 0} bytes and the catalog says ${file.size}, so it was not hashed.` };
  if (!actual.sha256) return { saveAs: file.saveAs, ok: false, detail: `${file.saveAs} could not be hashed.` };
  if (actual.sha256.toLowerCase() === file.sha256.toLowerCase()) return { saveAs: file.saveAs, ok: true, detail: `${file.saveAs} matches the catalog SHA-256.` };
  return { saveAs: file.saveAs, ok: false, detail: `${file.saveAs} SHA-256 is ${actual.sha256.toLowerCase()} and the catalog SHA-256 is ${file.sha256.toLowerCase()}.` };
}

export function reduceDoctor(facts: DoctorFacts): CheckItem[] {
  const items: CheckItem[] = [];

  items.push(facts.arm64
    ? item('arm', 'pass', 'This PC is Windows on Arm64.')
    : item('arm', 'fail', `This PC reports ${facts.archLabel || facts.platform || 'an unknown system'}. These models are built for Windows on Arm64.`));

  if (facts.driverVersion) {
    const name = facts.driverName ? ` (${facts.driverName})` : '';
    items.push(item('driver', 'pass', `NVIDIA driver ${facts.driverVersion} is installed${name}.`));
  } else {
    items.push(item('driver', 'fail', facts.driverError || 'nvidia-smi did not report a driver version.'));
  }

  if (facts.enginePresent && facts.engineSacBlocked) {
    items.push(item('engine', 'fail', 'Windows Smart App Control is blocking the engine, so no model can load. Open Smart App Control in Windows Security, choose Off, then run the checks again.', 'smart-app-control'));
  } else if (facts.enginePresent && facts.engineVersion) items.push(item('engine', 'pass', `The engine starts. ${facts.engineVersion}`));
  else if (!facts.enginePresent) items.push(item('engine', 'fail', facts.engineError || 'The engine program llama-server.exe is not in the engine folder.'));
  else items.push(item('engine', 'fail', facts.engineError || 'The engine did not print a version.'));

  items.push(facts.routerRunning
    ? item('router', 'pass', 'The model router answered and is healthy.')
    : item('router', 'fail', facts.routerError || 'The model router is not running.', 'start-router'));

  if (!facts.servicesRunning) {
    items.push(item('services', 'fail', facts.servicesError || 'Voice and search is not running.', 'start-services'));
  } else if (facts.npuReady === true) {
    items.push(item('services', 'pass', 'Voice and search is running, and the NPU is ready.'));
  } else if (facts.npuReady === false) {
    const why = facts.npuError ? ` ${facts.npuError}` : '';
    items.push(item('services', 'fail', `Voice and search is running. The NPU is not ready.${why}`));
  } else {
    items.push(item('services', 'fail', 'Voice and search answered, and it did not say whether the NPU is ready.'));
  }

  if (facts.recipes.intact.length && facts.recipes.partial.length === 0) {
    const names = facts.recipes.intact.map((recipe) => recipe.title).join(', ');
    items.push(item('recipes', 'pass', `${names} ${facts.recipes.intact.length === 1 ? 'is' : 'are'} downloaded, and the file sizes match the catalog.`));
  } else if (facts.recipes.partial.length) {
    const names = facts.recipes.partial.map((recipe) => `${recipe.title} (${recipe.problem})`).join('; ');
    const also = facts.recipes.intact.length ? ` ${facts.recipes.intact.map((recipe) => recipe.title).join(', ')} ${facts.recipes.intact.length === 1 ? 'is' : 'are'} complete.` : '';
    items.push(item('recipes', 'fail', `A download looks incomplete. ${names}.${also}`, 'redownload', facts.recipes.partial.map((recipe) => recipe.id)));
  } else {
    items.push(item('recipes', 'fail', 'No model is downloaded yet. Download one on the Models page.'));
  }

  if (!facts.copilotInstalled) {
    items.push(item('copilot', 'fail', 'The GitHub Copilot app is not installed. Add it from Essentials.'));
  } else if (facts.copilotDbError) {
    items.push(item('copilot', 'fail', facts.copilotDbError));
  } else if (!facts.copilotDbFound) {
    items.push(item('copilot', 'fail', 'GitHub Copilot is installed. Its model list is not there yet. Open Copilot once so it can create that list.'));
  } else if (!facts.providers.length) {
    items.push(item('copilot', 'pass', 'GitHub Copilot is installed. No downloaded model is waiting to be added.'));
  } else if (facts.providers.every((row) => row.present)) {
    items.push(item('copilot', 'pass', 'GitHub Copilot is installed, and each downloaded model is in its model list.'));
  } else {
    const missing = facts.providers.filter((row) => !row.present);
    items.push(item('copilot', 'fail', missing.map((row) => row.detail).join(' '), 'add-copilot', missing.map((row) => row.id)));
  }

  if (facts.freeBytes === null) items.push(item('disk', 'fail', facts.diskError || 'Free space on the models drive could not be read.'));
  else if (facts.freeBytes <= 0) items.push(item('disk', 'fail', 'The models drive has no free space.'));
  else items.push(item('disk', 'pass', `${formatBytes(facts.freeBytes)} free on the models drive.`));

  return items;
}

export interface DoctorReport {
  at: string;
  items: CheckItem[];
  hash: { recipeId: string; at: string; ok: boolean; detail: string } | null;
}

export function reportMarkdown(report: DoctorReport): string {
  const lines = ['# Doctor report', '', `Checked: ${report.at}`, ''];
  for (const row of report.items) {
    lines.push(`## ${row.title}`, '', `${row.status === 'pass' ? 'Pass' : 'Problem'}. ${row.detail}`, '');
  }
  if (report.hash) {
    lines.push('## File fingerprints', '', `${report.hash.ok ? 'Pass' : 'Problem'}. ${report.hash.recipeId}: ${report.hash.detail}`, '');
  }
  return lines.join('\n');
}

/** Args for `cli.js` when its help text offers a one-gate run. Null when it would run every gate. */
export function filesGateArgs(help: string, recipe: string): string[] | null {
  if (!recipe || /[^\w.-]/.test(recipe)) return null;
  if (/\s--gates\b/.test(help) || help.includes('--gates ')) return ['gates', '--recipe', recipe, '--gates', 'files'];
  if (/\s--gate\b/.test(help) || help.includes('--gate ')) return ['gates', '--recipe', recipe, '--gate', 'files'];
  return null;
}

export function filesGateFromReport(json: unknown): { ok: boolean; detail: string } | null {
  if (typeof json !== 'object' || json === null || !Array.isArray((json as { gates?: unknown }).gates)) return null;
  const gates = (json as { gates: { id?: string; status?: string; detail?: string }[] }).gates;
  const files = gates.find((gate) => gate.id === 'files');
  if (!files) return null;
  const detail = typeof files.detail === 'string' && files.detail.trim() ? files.detail.trim() : 'The files check finished without an explanation.';
  return { ok: files.status === 'pass', detail };
}
