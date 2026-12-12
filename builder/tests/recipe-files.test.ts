import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJournal, rollback } from '../src/journal.js';
import { loadSettings } from '../src/settings.js';
import { checkRecipeFiles, useRecipeFile } from '../src/tools/recipe-files.js';
import { makeTempRepo, pushEnv, removeTemp, worktreeRoot } from './helpers.js';

// A recipe list with the 2026-12-11 Qwen4 case: the publisher deleted the "-old" repo and put the same file in the
// repo without the ending. Plus one re-upload by a trusted publisher and one change by a community publisher.
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const catalog = {
  updatedAt: '2026-12-01T00:00:00Z',
  trustedPublishers: ['ggml-org', 'unsloth'],
  recipes: [
    {
      id: 'moved-fast', title: 'Moved fast', family: 'm', summary: 's', memoryGB: 1,
      files: [{ role: 'model', repo: 'ggml-org/M-GGUF-old', path: 'M-Q4_K_M.gguf', saveAs: 'M-Q4_K_M.gguf', size: 100, sha256: OLD }],
      preset: {}, copilot: { name: 'Moved fast', vision: false, maxPromptTokens: 1024 },
    },
    {
      id: 'moved-thinking', title: 'Moved thinking', family: 'm', summary: 's', memoryGB: 1,
      files: [{ role: 'model', repo: 'ggml-org/M-GGUF-old', path: 'M-Q4_K_M.gguf', saveAs: 'M-Q4_K_M.gguf', size: 100, sha256: OLD }],
      preset: {}, copilot: { name: 'Moved thinking', vision: false, maxPromptTokens: 1024 },
    },
    {
      id: 'community', title: 'Community', family: 'c', summary: 's', memoryGB: 1,
      files: [{ role: 'model', repo: 'someone/C-GGUF', path: 'C.gguf', saveAs: 'C.gguf', size: 100, sha256: OLD }],
      preset: {}, copilot: { name: 'Community', vision: false, maxPromptTokens: 1024 },
    },
    {
      id: 'gone', title: 'Gone', family: 'g', summary: 's', memoryGB: 1,
      files: [{ role: 'model', repo: 'unsloth/G-GGUF', path: 'G.gguf', saveAs: 'G.gguf', size: 100, sha256: OLD }],
      preset: {}, copilot: { name: 'Gone', vision: false, maxPromptTokens: 1024 },
    },
  ],
};

const hub: Record<string, { status: number; files?: { path: string; size: number; sha: string }[] }> = {
  'ggml-org/M-GGUF-old': { status: 401 },
  'ggml-org/M-GGUF': { status: 200, files: [{ path: 'M-Q4_K_M.gguf', size: 120, sha: NEW }] },
  'someone/C-GGUF': { status: 200, files: [{ path: 'C.gguf', size: 130, sha: NEW }] },
  'unsloth/G-GGUF': { status: 200, files: [{ path: 'other.gguf', size: 1, sha: NEW }] },
};

const fakeFetch = (async (url: string) => {
  const repo = /api\/models\/(.+?)\/tree\//.exec(String(url))?.[1] ?? '';
  const entry = hub[repo] ?? { status: 404 };
  const body = (entry.files ?? []).map((f) => ({ type: 'file', path: f.path, size: f.size, lfs: { oid: f.sha } }));
  return new Response(JSON.stringify(body), { status: entry.status, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

describe('check_recipe_files and use_recipe_file', () => {
  let root = '';
  let restore = () => {};

  beforeEach(() => {
    root = makeTempRepo();
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(worktreeRoot(), 'scripts', 'check-catalog.mjs'), path.join(root, 'scripts', 'check-catalog.mjs'));
    fs.writeFileSync(path.join(root, 'recipes', 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n', 'utf8');
    restore = pushEnv({ SURFACE_ULTRA_REPO: root, SURFACE_ULTRA_BUILDER_STATE: path.join(root, 'builder', 'state') });
  });

  afterEach(() => {
    restore();
    removeTemp(root);
  });

  it('reports a removed repo and the trusted publisher\'s new home, changing nothing', async () => {
    const result = await checkRecipeFiles('moved-fast', fakeFetch);
    expect(result.files).toEqual([expect.objectContaining({
      saveAs: 'M-Q4_K_M.gguf', state: 'moved', trusted: true, canPin: true,
      replacement: { repo: 'ggml-org/M-GGUF', path: 'M-Q4_K_M.gguf', size: 120 },
    })]);
    expect(result.summary).toMatch(/use_recipe_file can pin the replacement/);
    expect(fs.existsSync(path.join(root, 'config', 'live-catalog.json'))).toBe(false);
  });

  it('pins the replacement for every recipe that uses the file, journaled, and the builder then reads it', async () => {
    const result = await useRecipeFile('moved-fast', 'M-Q4_K_M.gguf', fakeFetch);
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/Pinned M-Q4_K_M\.gguf to ggml-org\/M-GGUF\/M-Q4_K_M\.gguf \(120 bytes.*Call download_recipe next/);
    const live = JSON.parse(fs.readFileSync(path.join(root, 'config', 'live-catalog.json'), 'utf8'));
    for (const recipe of live.recipes.slice(0, 2)) {
      expect(recipe.files[0]).toMatchObject({ repo: 'ggml-org/M-GGUF', path: 'M-Q4_K_M.gguf', size: 120, sha256: NEW });
    }
    expect(live.recipes[2].files[0].sha256).toBe(OLD);
    expect(Date.parse(live.updatedAt)).toBeGreaterThan(Date.parse(catalog.updatedAt));
    // Build Mode and the scripts read the pinned copy from now on.
    expect(loadSettings().catalogPath).toBe(path.join(root, 'config', 'live-catalog.json'));
    expect((await checkRecipeFiles('moved-thinking', fakeFetch)).files[0].state).toBe('ok');
    // A failed build's rollback removes the pin.
    const entry = readJournal().find((e) => e.tool === 'use_recipe_file');
    expect(entry).toMatchObject({ args: { recipe: 'moved-fast', saveAs: 'M-Q4_K_M.gguf' }, result: 'ok' });
    rollback(entry!.n - 1);
    expect(fs.existsSync(path.join(root, 'config', 'live-catalog.json'))).toBe(false);
  });

  it('pins over a live catalog the app already wrote', async () => {
    // A rename onto an existing file fails on Windows: the pin must replace it, not throw.
    fs.writeFileSync(path.join(root, 'config', 'live-catalog.json'), JSON.stringify(catalog, null, 2) + '\n', 'utf8');
    const result = await useRecipeFile('moved-fast', 'M-Q4_K_M.gguf', fakeFetch);
    expect(result.ok).toBe(true);
    const live = JSON.parse(fs.readFileSync(path.join(root, 'config', 'live-catalog.json'), 'utf8'));
    expect(live.recipes[0].files[0]).toMatchObject({ repo: 'ggml-org/M-GGUF', path: 'M-Q4_K_M.gguf', size: 120, sha256: NEW });
  });

  it('never pins a community publisher\'s change or a file with no replacement', async () => {
    const community = await useRecipeFile('community', 'C.gguf', fakeFetch);
    expect(community).toMatchObject({ ok: false });
    expect(community.detail).toMatch(/not in the recipe list's trusted publishers/);
    const gone = await useRecipeFile('gone', 'G.gguf', fakeFetch);
    expect(gone).toMatchObject({ ok: false });
    expect(gone.detail).toMatch(/needs an update from its maintainers/);
    expect(fs.existsSync(path.join(root, 'config', 'live-catalog.json'))).toBe(false);
    expect(readJournal().some((e) => e.tool === 'use_recipe_file')).toBe(false);
  });
});
