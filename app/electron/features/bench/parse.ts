// Readers for scripts/Bench-Model.ps1 output and standards/recipes/<id>.json expectedTokS.

export const BENCH_KINDS = ['prose', 'codeEdit', 'longPrompt'] as const;
export type BenchKind = (typeof BENCH_KINDS)[number];

export interface KindResult {
  genTokS: number | null;
  promptTokS: number | null;
  samples: number[];
  /** Fraction 0–1 when the script printed a draft acceptance percent. */
  draftAccept: number | null;
  error: string | null;
}

export interface BenchParsed {
  kinds: Partial<Record<BenchKind, KindResult>>;
  error: string | null;
}

export interface BenchRun {
  id: string;
  at: string;
  recipe: string;
  exitCode: number | null;
  stopped: boolean;
  kinds: Partial<Record<BenchKind, KindResult>>;
  error: string | null;
  engineBuild: string | null;
  engineNote: string | null;
  driver: string | null;
  driverNote: string | null;
}

const KIND_SET = new Set<string>(BENCH_KINDS);

/** Integers from PowerShell N0, including 1,234 grouping. A single comma or dot is a decimal. */
export function parsePrintedNumber(raw: string, integer = false): number | null {
  const text = raw.trim().replace(/\s/g, '');
  if (!text) return null;
  if (integer && /^\d{1,3}(?:[.,]\d{3})+$/.test(text)) {
    const value = Number(text.replace(/[.,]/g, ''));
    return Number.isFinite(value) ? value : null;
  }
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) {
    const value = Number(text.replace(/,/g, ''));
    return Number.isFinite(value) ? value : null;
  }
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text)) {
    const value = Number(text.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(value) ? value : null;
  }
  const decimal = text.replace(',', '.');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(decimal)) return null;
  const value = Number(decimal);
  return Number.isFinite(value) ? value : null;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const RESULT = /^(\w+)\s+gen\s+(\S+)\s+tok\/s\s+\(([^)]*)\)\s+prompt\s+(\S+)\s+tok\/s(?:\s+draft accept\s+(\S+?)\s*%)?\s*$/i;
const FAILED = /^(\w+)\s+request failed\s*$/i;
const RUN_ERROR = /router is not running|has no model named|request failed/i;

function emptyKind(error: string | null): KindResult {
  return { genTokS: null, promptTokS: null, samples: [], draftAccept: null, error };
}

export function parseBenchOutput(text: string): BenchParsed {
  const kinds: BenchParsed['kinds'] = {};
  let error: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(ANSI, '').trim();
    if (!line) continue;
    const failed = FAILED.exec(line);
    if (failed && KIND_SET.has(failed[1])) {
      kinds[failed[1] as BenchKind] = emptyKind('request failed');
      continue;
    }
    const match = RESULT.exec(line);
    if (match && KIND_SET.has(match[1])) {
      const samples = match[3].split('/').map((part) => parsePrintedNumber(part, true)).filter((n): n is number => n !== null);
      const draft = match[5] ? parsePrintedNumber(match[5].replace(/%$/, '')) : null;
      kinds[match[1] as BenchKind] = {
        genTokS: parsePrintedNumber(match[2]),
        promptTokS: parsePrintedNumber(match[4], true),
        samples,
        draftAccept: draft === null ? null : draft / 100,
        error: null,
      };
      continue;
    }
    if (!error && RUN_ERROR.test(line) && !RESULT.test(line)) error = line;
  }
  return { kinds, error };
}

export function parseExpectedTokS(json: unknown): { ok: true; expected: Partial<Record<BenchKind, number>> } | { ok: false; error: string } {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, error: 'The standard file is not an object.' };
  const block = (json as { expectedTokS?: unknown }).expectedTokS;
  if (block === undefined) return { ok: true, expected: {} };
  if (typeof block !== 'object' || block === null || Array.isArray(block)) return { ok: false, error: 'expectedTokS is not an object.' };
  const expected: Partial<Record<BenchKind, number>> = {};
  for (const [key, value] of Object.entries(block)) {
    if (!KIND_SET.has(key)) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, error: `expectedTokS.${key} is not a number.` };
    expected[key as BenchKind] = value;
  }
  return { ok: true, expected };
}

export function runId(at: string, recipe: string): string {
  const stamp = at.replace(/[:.]/g, '-');
  const safe = recipe.replace(/[^\w.-]+/g, '');
  return `${stamp}-${safe}`;
}

export function kindGen(run: BenchRun, kind: BenchKind): number | null {
  const value = run.kinds[kind]?.genTokS;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
