#!/usr/bin/env node
// Checks every file in recipes/catalog.json against Hugging Face, so a recipe never points at a file its publisher
// moved, replaced or removed (the 2026-12-11 Qwen4 failure: ggml-org deleted the repo the recipe used).
//
//   node scripts/check-catalog.mjs            report only; exit 1 if any recipe file needs a person
//   node scripts/check-catalog.mjs --write    also follow trusted publishers' own changes and save the catalog
//
// Followed automatically, for publishers in the catalog's trustedPublishers list only:
//   changed  the same file was re-uploaded (new size or SHA-256): the pin moves to Hugging Face's own SHA-256
//   moved    the same file name now lives elsewhere in the same repo, or in the publisher's renamed repo
//            (the repo name without an -old, -legacy or -archive ending)
// Everything else (a file that is gone, a split file, an untrusted publisher's change) fails the run for a person to
// decide. The app fetches the catalog from main at start-up, so a saved fix reaches every install without a new version.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HF = 'https://huggingface.co';

export function publisherOf(repo) { return String(repo).split('/')[0]; }

/** Every file of a repo as path -> { size, sha256 }, with the HTTP status of the listing (200 when it was read). */
export async function repoFiles(repo, fetchImpl = fetch) {
  const files = new Map();
  // Only a plain "owner/name" goes into the URL, and only Hugging Face's own next-page links are followed.
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,95})\/([A-Za-z0-9][A-Za-z0-9._-]{0,95})$/.exec(String(repo));
  if (!m) return { status: 0, files, error: `"${repo}" is not a Hugging Face repo name (owner/name)` };
  const apiBase = `${HF}/api/models/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}/tree/main`;
  let url = `${apiBase}?recursive=true`;
  for (let page = 0; url && page < 50; page++) {
    let res;
    try { res = await fetchImpl(url, { headers: { Accept: 'application/json' } }); } catch (err) { return { status: 0, files, error: String(err?.message ?? err) }; }
    if (!res.ok) return { status: res.status, files };
    for (const item of await res.json()) {
      if (item?.type === 'file') files.set(item.path, { size: Number(item.size), sha256: item.lfs?.oid ?? null });
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '');
    url = next && next[1].startsWith(`${apiBase}?`) ? next[1] : null;
  }
  return { status: 200, files };
}

/** The publisher's renamed repo, if the name ends in -old, -legacy, -deprecated or -archive(d). */
export function renamedRepos(repo) {
  const [owner, name] = String(repo).split('/');
  const stripped = name.replace(/-(old|legacy|deprecated|archived?)$/i, '');
  return stripped !== name ? [`${owner}/${stripped}`] : [];
}

function sameNameElsewhere(files, wanted) {
  const base = wanted.split('/').pop();
  const hits = [...files.entries()].filter(([p]) => p !== wanted && p.split('/').pop() === base);
  return hits.length === 1 ? { path: hits[0][0], ...hits[0][1] } : null;
}

/**
 * One result per catalog file: state ok | changed | moved | gone | unreadable, with a proposed fix for changed and
 * moved. "unreadable" (network or Hugging Face trouble) is reported but never treated as a missing file.
 */
export async function checkCatalog(catalog, { fetchImpl = fetch } = {}) {
  const trusted = new Set(catalog.trustedPublishers ?? []);
  const cache = new Map();
  const tree = async (repo) => { if (!cache.has(repo)) cache.set(repo, await repoFiles(repo, fetchImpl)); return cache.get(repo); };
  const results = [];
  for (const recipe of catalog.recipes ?? []) {
    for (const [index, file] of (recipe.files ?? []).entries()) {
      const r = { recipe: recipe.id, index, role: file.role, repo: file.repo, path: file.path, trusted: trusted.has(publisherOf(file.repo)), state: 'ok', fix: null, note: '' };
      const listing = await tree(file.repo);
      if (listing.status === 0 || listing.status === 429 || listing.status >= 500) {
        r.state = 'unreadable'; r.note = listing.status ? `Hugging Face answered HTTP ${listing.status}` : `no answer (${listing.error})`;
        results.push(r); continue;
      }
      const hit = listing.status === 200 ? listing.files.get(file.path) : undefined;
      if (hit) {
        if (hit.size !== Number(file.size) || (hit.sha256 && hit.sha256 !== String(file.sha256).toLowerCase())) {
          r.state = 'changed';
          r.note = `the publisher replaced the file (${file.size} -> ${hit.size} bytes)`;
          if (hit.sha256) r.fix = { repo: file.repo, path: file.path, size: hit.size, sha256: hit.sha256 };
        }
        results.push(r); continue;
      }
      r.state = 'gone';
      r.note = listing.status === 200 ? 'the file is no longer in the repo' : `the repo answered HTTP ${listing.status}`;
      const inRepo = listing.status === 200 ? sameNameElsewhere(listing.files, file.path) : null;
      if (inRepo?.sha256) {
        r.state = 'moved'; r.fix = { repo: file.repo, path: inRepo.path, size: inRepo.size, sha256: inRepo.sha256 }; r.note += `; same file name at ${inRepo.path}`;
      } else {
        for (const candidate of renamedRepos(file.repo)) {
          const other = await tree(candidate);
          const same = other.status === 200 ? (other.files.get(file.path) ?? sameNameElsewhere(other.files, file.path)) : null;
          if (same?.sha256) {
            r.state = 'moved'; r.fix = { repo: candidate, path: same.path ?? file.path, size: same.size, sha256: same.sha256 }; r.note += `; same file name in ${candidate}`;
            break;
          }
        }
      }
      results.push(r);
    }
  }
  return results;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Applies trusted publishers' changed and moved files to the catalog text, touching only those values (the rest of
 * the file stays byte for byte), and moves updatedAt forward so installed apps take the new list. Returns the new text
 * and how many file pins changed.
 */
export function applyFixes(text, catalog, results, now = new Date()) {
  let out = text;
  let changed = 0;
  const fileOf = (r) => catalog.recipes.find((x) => x.id === r.recipe)?.files?.[r.index];
  for (const r of results) {
    if (r.applied || !r.fix || !r.trusted || (r.state !== 'changed' && r.state !== 'moved')) continue;
    const file = fileOf(r);
    if (!file) continue;
    // Every recipe that lists this exact file gets the same new pin from one replace.
    const block = new RegExp(
      `("repo":\\s*)"${escapeRe(file.repo)}"(,\\s*"path":\\s*)"${escapeRe(file.path)}"(,\\s*"saveAs":\\s*"${escapeRe(file.saveAs)}",\\s*"size":\\s*)${escapeRe(file.size)}(,\\s*"sha256":\\s*)"${escapeRe(file.sha256)}"`,
      'g',
    );
    const next = out.replace(block, (_m, a, b, c, d) => `${a}"${r.fix.repo}"${b}"${r.fix.path}"${c}${r.fix.size}${d}"${r.fix.sha256}"`);
    if (next === out) {
      // The file block is not in the usual key order: parse and patch the entry instead of leaving it for a person.
      const patched = patchJsonEntry(out, file, r.fix);
      if (!patched) continue;
      out = patched;
    } else {
      out = next;
    }
    for (const same of results) {
      const f = fileOf(same);
      if (f && f.repo === file.repo && f.path === file.path && f.saveAs === file.saveAs && f.size === file.size && f.sha256 === file.sha256) { same.applied = true; changed += 1; }
    }
  }
  if (changed) {
    const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    out = /"updatedAt":\s*"[^"]*"/.test(out)
      ? out.replace(/("updatedAt":\s*)"[^"]*"/, `$1"${stamp}"`)
      : out.replace(/^\{(\r?\n)/, `{$1  "updatedAt": "${stamp}",$1`);
  }
  return { text: out, changed };
}

/** Backup patch for a file block the pin regex cannot match (keys in another order): parse the catalog, update
 * every entry that names this exact file, and reserialize with the file's own line endings. Null when it cannot. */
function patchJsonEntry(text, file, fix) {
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  let hit = false;
  for (const recipe of doc.recipes ?? []) {
    for (const f of recipe.files ?? []) {
      if (f && f.repo === file.repo && f.path === file.path && f.saveAs === file.saveAs
        && Number(f.size) === Number(file.size) && String(f.sha256) === String(file.sha256)) {
        f.repo = fix.repo; f.path = fix.path; f.size = fix.size; f.sha256 = fix.sha256;
        hit = true;
      }
    }
  }
  if (!hit) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return `${JSON.stringify(doc, null, 2).replaceAll('\n', eol)}${eol}`;
}

/** True when a result still needs a person after --write. */
export function needsPerson(r) {
  if (r.state === 'ok' || r.applied) return false;
  return r.state !== 'unreadable';
}

/** Shape errors for every recipe thinking block, so a bad toggle, efforts or off value fails the run for a person. */
export function thinkingIssues(catalog) {
  const issues = [];
  for (const recipe of catalog.recipes ?? []) {
    const thinking = recipe.thinking;
    if (thinking === undefined) continue;
    const at = `recipe ${recipe.id}`;
    if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking)) {
      issues.push({ recipe: recipe.id, error: `${at}: thinking must be an object` });
      continue;
    }
    if (typeof thinking.toggle !== 'boolean') issues.push({ recipe: recipe.id, error: `${at}: thinking.toggle must be a boolean` });
    if (thinking.efforts !== undefined) {
      const levels = thinking.efforts;
      const ok = Array.isArray(levels) && levels.length > 0 && levels.length <= 8
        && levels.every((e) => typeof e === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(e))
        && new Set(levels).size === levels.length;
      if (!ok) issues.push({ recipe: recipe.id, error: `${at}: thinking.efforts must be 1 to 8 unique level names` });
    }
    if (thinking.off !== undefined && thinking.off !== 'switch' && thinking.off !== 'budget') {
      issues.push({ recipe: recipe.id, error: `${at}: thinking.off must be "switch" or "budget"` });
    }
    if (thinking.zeroLimit !== undefined && typeof thinking.zeroLimit !== 'boolean') {
      issues.push({ recipe: recipe.id, error: `${at}: thinking.zeroLimit must be a boolean` });
    }
  }
  return issues;
}

export function reportTable(results) {
  const rows = results.filter((r) => r.state !== 'ok' || !r.trusted);
  const lines = ['| Recipe | Role | File | State | Publisher | Note |', '|---|---|---|---|---|---|'];
  for (const r of rows) {
    const state = r.applied ? `${r.state}, fixed` : r.state;
    lines.push(`| ${r.recipe} | ${r.role} | ${r.repo}/${r.path} | ${state} | ${r.trusted ? 'trusted' : 'community'} | ${r.note || (r.trusted ? '' : 'not on the trusted list')} |`);
  }
  const ok = results.filter((r) => r.state === 'ok').length;
  return `${results.length} recipe files checked, ${ok} match Hugging Face.\n\n${rows.length ? lines.join('\n') : 'Nothing to report.'}\n`;
}

async function main(argv) {
  const write = argv.includes('--write');
  const at = argv.indexOf('--catalog');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = at >= 0 ? path.resolve(argv[at + 1]) : path.join(root, 'recipes', 'catalog.json');
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const catalog = JSON.parse(text);
  const results = await checkCatalog(catalog);
  let changed = 0;
  if (write) {
    const fixed = applyFixes(text, catalog, results);
    changed = fixed.changed;
    if (changed) {
      JSON.parse(fixed.text); // never save a catalog that does not parse
      fs.writeFileSync(file, fixed.text);
    }
  }
  const report = reportTable(results) + (changed ? `\nSaved ${changed} fixed file pin(s) to ${path.relative(root, file)}.\n` : '');
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Recipe files\n\n${report}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed ? 'true' : 'false'}\n`);
  const badThinking = thinkingIssues(catalog);
  for (const issue of badThinking) process.stderr.write(`${issue.error}\n`);
  const open = results.filter(needsPerson);
  const attention = [...open.map((r) => `${r.recipe} ${r.role} (${r.state})`), ...badThinking.map((i) => `${i.recipe} thinking`)];
  if (attention.length) {
    process.stderr.write(`${attention.length} recipe file(s) need a person: ${attention.join(', ')}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
