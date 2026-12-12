// Validation and freshness rules for the recipe catalog. The main process keeps
// a copy of this logic in electron/catalog.ts so both sides agree on the shape.

export interface CatalogValidation { ok: boolean; errors: string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;
const EFFORT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;

function checkThinking(value: unknown, at: string, errors: string[]): void {
  // Optional per-recipe capability: toggle true = thinking can be switched on/off,
  // toggle false = the model always thinks, absent = the model never thinks.
  // efforts lists the levels its template accepts (e.g. low, medium, high).
  // off says how the card turns thinking off: "switch" writes reasoning off,
  // "budget" keeps reasoning on, writes reasoning-budget 0 and drops the effort.
  // zeroLimit false = a zero thinking limit breaks or does nothing on this recipe,
  // so the card never offers it (absent means true).
  if (value === undefined) return;
  if (!isRecord(value)) { errors.push(`${at}.thinking must be an object`); return; }
  if (typeof value.toggle !== 'boolean') errors.push(`${at}.thinking.toggle must be a boolean`);
  if (value.efforts !== undefined) {
    if (!Array.isArray(value.efforts) || value.efforts.length === 0 || value.efforts.length > 8) {
      errors.push(`${at}.thinking.efforts must be a non-empty array of up to 8 levels`);
    } else {
      const seen = new Set<string>();
      value.efforts.forEach((effort) => {
        if (!isNonEmptyString(effort) || !EFFORT_RE.test(effort)) errors.push(`${at}.thinking.efforts must be short level names`);
        else if (seen.has(effort)) errors.push(`${at}.thinking.efforts must not repeat ${effort}`);
        else seen.add(effort);
      });
    }
  }
  if (value.off !== undefined && value.off !== 'switch' && value.off !== 'budget') {
    errors.push(`${at}.thinking.off must be "switch" or "budget"`);
  }
  if (value.zeroLimit !== undefined && typeof value.zeroLimit !== 'boolean') {
    errors.push(`${at}.thinking.zeroLimit must be a boolean`);
  }
}

const BUILDER_SCORE_RE = /^(\d+) of (\d+)$/;

/** "11 of 12": a measured count out of a real total, never more passes than scenarios. */
function isBuilderScore(score: string): boolean {
  const match = BUILDER_SCORE_RE.exec(score.trim());
  return match !== null && Number(match[2]) > 0 && Number(match[1]) <= Number(match[2]);
}

function checkBuilderScore(value: unknown, at: string, mode: string): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) { errors.push(`${at}.builder.${mode} must be an object`); return errors; }
  if (typeof value.score !== 'string' || !isBuilderScore(value.score)) {
    errors.push(`${at}.builder.${mode}.score must look like "11 of 12"`);
  }
  if (value.measuredAt !== undefined && (typeof value.measuredAt !== 'string' || Number.isNaN(Date.parse(value.measuredAt)))) {
    errors.push(`${at}.builder.${mode}.measuredAt must be a date string`);
  }
  if (value.engine !== undefined && !isNonEmptyString(value.engine)) {
    errors.push(`${at}.builder.${mode}.engine must be a non-empty string`);
  }
  return errors;
}

function checkBuilder(value: unknown, at: string): string[] {
  if (!isRecord(value)) return [`${at}.builder must be an object`];
  const errors: string[] = [];
  if (value.guided !== undefined) errors.push(...checkBuilderScore(value.guided, at, 'guided'));
  if (value.agent !== undefined) errors.push(...checkBuilderScore(value.agent, at, 'agent'));
  if (value.minCtx !== undefined) {
    if (typeof value.minCtx !== 'number' || !Number.isInteger(value.minCtx) || value.minCtx < 8192 || value.minCtx > 262144) {
      errors.push(`${at}.builder.minCtx must be an integer context from 8192 to 262144`);
    }
  }
  if (value.guided === undefined && value.agent === undefined && value.minCtx === undefined) {
    errors.push(`${at}.builder must name guided, agent or minCtx`);
  }
  return errors;
}

export function validateCatalogShape(value: unknown): CatalogValidation {
  const errors: string[] = [];
  if (!isRecord(value)) return { ok: false, errors: ['catalog is not an object'] };
  if (value.defaults !== undefined && !isRecord(value.defaults)) errors.push('catalog.defaults must be an object');
  if (!Array.isArray(value.recipes) || value.recipes.length === 0) {
    errors.push('catalog.recipes must be a non-empty array');
    return { ok: false, errors };
  }
  const seenIds = new Set<string>();
  value.recipes.forEach((recipe, index) => {
    const at = `recipes[${index}]`;
    if (!isRecord(recipe)) { errors.push(`${at} must be an object`); return; }
    if (!isNonEmptyString(recipe.id)) errors.push(`${at}.id must be a non-empty string`);
    else if (seenIds.has(recipe.id as string)) errors.push(`${at}.id duplicates an earlier recipe id`);
    else seenIds.add(recipe.id as string);
    if (!isNonEmptyString(recipe.title)) errors.push(`${at}.title must be a non-empty string`);
    checkThinking(recipe.thinking, at, errors);
    if (!isNonEmptyString(recipe.summary)) errors.push(`${at}.summary must be a non-empty string`);
    if (typeof recipe.memoryGB !== 'number' || !(recipe.memoryGB > 0)) errors.push(`${at}.memoryGB must be a positive number`);
    if (recipe.editionOf !== undefined && !isNonEmptyString(recipe.editionOf)) errors.push(`${at}.editionOf must be the id of the full recipe`);
    if (recipe.fitGB !== undefined) {
      // Optional: measured GPU memory (GB, dedicated + shared) at each context, used to fit a recipe to a PC.
      if (!isRecord(recipe.fitGB)) errors.push(`${at}.fitGB must be an object of context -> GB`);
      else for (const [ctx, gb] of Object.entries(recipe.fitGB)) {
        if (!/^[1-9]\d{0,6}$/.test(ctx) || typeof gb !== 'number' || !Number.isFinite(gb) || !(gb > 0)) errors.push(`${at}.fitGB[${ctx}] must map a context to a positive number of GB`);
      }
    }
    if (recipe.builder !== undefined) errors.push(...checkBuilder(recipe.builder, at));
    if (!Array.isArray(recipe.files) || recipe.files.length === 0) { errors.push(`${at}.files must be a non-empty array`); return; }
    recipe.files.forEach((file, fileIndex) => {
      const fat = `${at}.files[${fileIndex}]`;
      if (!isRecord(file)) { errors.push(`${fat} must be an object`); return; }
      for (const key of ['role', 'repo', 'path', 'saveAs'] as const) {
        if (!isNonEmptyString(file[key])) errors.push(`${fat}.${key} must be a non-empty string`);
      }
      if (typeof file.size !== 'number' || !Number.isFinite(file.size) || file.size <= 0) errors.push(`${fat}.size must be a positive number`);
      if (!isNonEmptyString(file.sha256) || !SHA256_RE.test(file.sha256 as string)) errors.push(`${fat}.sha256 must be a 64-character hex string`);
    });
    if (!isRecord(recipe.copilot)) errors.push(`${at}.copilot must be an object`);
    else {
      if (!isNonEmptyString(recipe.copilot.name)) errors.push(`${at}.copilot.name must be a non-empty string`);
      if (typeof recipe.copilot.vision !== 'boolean') errors.push(`${at}.copilot.vision must be a boolean`);
      if (typeof recipe.copilot.maxPromptTokens !== 'number' || recipe.copilot.maxPromptTokens <= 0) errors.push(`${at}.copilot.maxPromptTokens must be a positive number`);
    }
  });
  return { ok: errors.length === 0, errors };
}

/** Version marker for a catalog: explicit version field, else updatedAt, else null. */
export function catalogVersionMarker(catalog: unknown): string | null {
  if (!isRecord(catalog)) return null;
  if (typeof catalog.version === 'string' && catalog.version) return catalog.version;
  if (typeof catalog.version === 'number') return String(catalog.version);
  if (typeof catalog.updatedAt === 'string' && catalog.updatedAt) return catalog.updatedAt;
  if (typeof catalog.updated === 'string' && catalog.updated) return catalog.updated;
  return null;
}

/** Same value with every object's keys sorted, so a reordered-but-identical catalog is not "newer". Arrays keep their order: the recipe list order is content. */
export function canonicalizeCatalog(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeCatalog);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalizeCatalog(value[key])]));
  return value;
}

/**
 * A live catalog is newer when it carries a later version marker, or — with no
 * markers on either side — when its content differs from the bundled copy.
 * Main-branch content is authoritative, so any change there is an update.
 */
export function isCatalogNewer(remote: unknown, bundled: unknown): boolean {
  if (!validateCatalogShape(remote).ok) return false;
  const remoteMarker = catalogVersionMarker(remote);
  const bundledMarker = catalogVersionMarker(bundled);
  if (remoteMarker !== null || bundledMarker !== null) {
    if (remoteMarker === null) return false;
    if (bundledMarker === null) return true;
    const remoteDate = Date.parse(remoteMarker);
    const bundledDate = Date.parse(bundledMarker);
    if (!Number.isNaN(remoteDate) && !Number.isNaN(bundledDate)) return remoteDate > bundledDate;
    return remoteMarker > bundledMarker;
  }
  return JSON.stringify(canonicalizeCatalog(remote)) !== JSON.stringify(canonicalizeCatalog(bundled));
}

/** `owner/repo` from a GitHub repo URL, or null when it cannot be parsed. */
export function parseGitHubRepo(repoUrl: string): { owner: string; repo: string } | null {
  const match = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/.exec(repoUrl.trim());
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

export function rawCatalogUrl(repoUrl: string, branch = 'main'): string | null {
  const parsed = parseGitHubRepo(repoUrl);
  if (!parsed) return null;
  return `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${branch}/recipes/catalog.json`;
}
