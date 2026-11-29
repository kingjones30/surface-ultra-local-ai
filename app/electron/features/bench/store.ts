import * as fs from 'fs';
import * as path from 'path';
import { BENCH_KINDS, type BenchKind, type BenchRun, type KindResult } from './parse';

function isKind(value: unknown): value is KindResult {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as KindResult;
  return (row.genTokS === null || typeof row.genTokS === 'number')
    && (row.promptTokS === null || typeof row.promptTokS === 'number')
    && Array.isArray(row.samples)
    && (row.draftAccept === null || typeof row.draftAccept === 'number')
    && (row.error === null || typeof row.error === 'string');
}

export function isBenchRun(value: unknown): value is BenchRun {
  if (typeof value !== 'object' || value === null) return false;
  const run = value as BenchRun;
  if (typeof run.id !== 'string' || typeof run.at !== 'string' || typeof run.recipe !== 'string') return false;
  if (!/^[\w.-]+$/.test(run.recipe)) return false;
  if (typeof run.kinds !== 'object' || run.kinds === null) return false;
  for (const key of Object.keys(run.kinds)) {
    if (!(BENCH_KINDS as readonly string[]).includes(key)) return false;
    if (!isKind(run.kinds[key as BenchKind])) return false;
  }
  return true;
}

export function saveRun(dir: string, run: BenchRun): string {
  if (!isBenchRun(run)) throw new Error('Refusing to save a benchmark that is missing its fields.');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${run.id.replace(/[^\w.-]+/g, '')}.json`;
  if (!name.endsWith('.json') || name.includes('..')) throw new Error('Refusing to save outside the benchmark folder.');
  const dest = path.join(dir, name);
  const tmp = `${dest}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(run, null, 2));
  fs.renameSync(tmp, dest);
  return dest;
}

export function listRuns(dir: string): BenchRun[] {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const runs: BenchRun[] = [];
  for (const name of names) {
    if (!/^[\w.-]+\.json$/.test(name)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as unknown;
      if (isBenchRun(parsed)) runs.push(parsed);
    } catch { /* skip a file this PC cannot read */ }
  }
  runs.sort((a, b) => a.at.localeCompare(b.at));
  return runs;
}

function cell(value: string | number | null): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function kindCells(kind: KindResult | undefined): (string | number | null)[] {
  if (!kind || kind.error) return [null, null, null];
  return [
    kind.genTokS,
    kind.promptTokS,
    kind.draftAccept === null ? null : Math.round(kind.draftAccept * 1000) / 10,
  ];
}

export function runsToCsv(runs: BenchRun[]): string {
  const header = [
    'at', 'recipe',
    'prose_tok_s', 'prose_prompt_tok_s', 'prose_draft_accept_pct',
    'code_edit_tok_s', 'code_edit_prompt_tok_s', 'code_edit_draft_accept_pct',
    'long_prompt_tok_s', 'long_prompt_prompt_tok_s', 'long_prompt_draft_accept_pct',
    'engine_build', 'driver', 'error',
  ];
  const lines = [header.join(',')];
  for (const run of runs) {
    const row = [
      run.at, run.recipe,
      ...kindCells(run.kinds.prose),
      ...kindCells(run.kinds.codeEdit),
      ...kindCells(run.kinds.longPrompt),
      run.engineBuild, run.driver, run.error,
    ];
    lines.push(row.map(cell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function runsToMarkdown(runs: BenchRun[], documented: Record<string, Partial<Record<BenchKind, number>>>): string {
  const lines = ['# Benchmark runs', '', 'Numbers are from this PC. Documented speeds are the recipe standard, when it has one.', ''];
  if (!runs.length) {
    lines.push('No runs saved on this PC yet.', '');
    return lines.join('\n');
  }
  lines.push('| When | Recipe | Prose tok/s | Code edit tok/s | Long prompt tok/s | Engine | Driver |');
  lines.push('| --- | --- | ---: | ---: | ---: | --- | --- |');
  for (const run of runs) {
    const cellOf = (kind: BenchKind) => {
      const row = run.kinds[kind];
      if (!row) return '';
      if (row.error) return row.error;
      return row.genTokS === null ? '' : String(row.genTokS);
    };
    lines.push(`| ${run.at} | ${run.recipe} | ${cellOf('prose')} | ${cellOf('codeEdit')} | ${cellOf('longPrompt')} | ${run.engineBuild ?? ''} | ${run.driver ?? ''} |`);
  }
  lines.push('', '## Documented speeds', '', '| Recipe | Prose | Code edit | Long prompt |', '| --- | ---: | ---: | ---: |');
  const ids = [...new Set(runs.map((run) => run.recipe))];
  for (const id of ids) {
    const doc = documented[id] ?? {};
    const show = (kind: BenchKind) => (typeof doc[kind] === 'number' ? String(doc[kind]) : '');
    lines.push(`| ${id} | ${show('prose')} | ${show('codeEdit')} | ${show('longPrompt')} |`);
  }
  lines.push('');
  return lines.join('\n');
}
