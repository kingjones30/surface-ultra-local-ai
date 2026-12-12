import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { isCatalogNewer, parseGitHubRepo, rawCatalogUrl, validateCatalogShape } from '../src/lib/catalog';

const bundled = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../recipes/catalog.json'), 'utf8'));

describe('catalog validator', () => {
  it('accepts the bundled catalog', () => {
    expect(validateCatalogShape(bundled)).toEqual({ ok: true, errors: [] });
  });
  it('rejects non-objects and empty recipe lists', () => {
    expect(validateCatalogShape(null).ok).toBe(false);
    expect(validateCatalogShape({ recipes: [] }).ok).toBe(false);
  });
  it('reports the exact field that is wrong', () => {
    const bad = JSON.parse(JSON.stringify(bundled));
    bad.recipes[0].files[0].sha256 = 'xyz';
    const result = validateCatalogShape(bad);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('sha256'))).toBe(true);
  });
  it('rejects duplicate recipe ids and bad copilot blocks', () => {
    const bad = JSON.parse(JSON.stringify(bundled));
    bad.recipes[1].id = bad.recipes[0].id;
    bad.recipes[0].copilot.vision = 'yes';
    const result = validateCatalogShape(bad);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('duplicates'))).toBe(true);
    expect(result.errors.some((e) => e.includes('vision'))).toBe(true);
  });
  it('treats changed main-branch content as newer with no version markers', () => {
    const plain = JSON.parse(JSON.stringify(bundled));
    delete plain.updatedAt;
    const remote = JSON.parse(JSON.stringify(plain));
    remote.recipes[0].summary = 'Changed on main.';
    expect(isCatalogNewer(remote, plain)).toBe(true);
    expect(isCatalogNewer(plain, plain)).toBe(false);
  });
  it('the bundled catalog carries an updatedAt marker, so main only wins when it is newer', () => {
    expect(Number.isNaN(Date.parse(bundled.updatedAt))).toBe(false);
    // An install from before markers (no updatedAt) takes main's marked catalog.
    const unmarked = JSON.parse(JSON.stringify(bundled));
    delete unmarked.updatedAt;
    expect(isCatalogNewer(bundled, unmarked)).toBe(true);
    // A build ahead of main keeps its own newer list even though main's content differs.
    const olderMain = { ...JSON.parse(JSON.stringify(bundled)), updatedAt: '2026-01-01T00:00:00Z' };
    olderMain.recipes[0].summary = 'Older text on main.';
    expect(isCatalogNewer(olderMain, bundled)).toBe(false);
  });
  it('every file of every recipe has a known role', () => {
    for (const recipe of bundled.recipes) {
      for (const file of recipe.files) expect(['model', 'mmproj', 'draft', 'part'], `${recipe.id} ${file.saveAs}`).toContain(file.role);
      expect(recipe.files.filter((file: { role: string }) => file.role === 'model').length, recipe.id).toBe(1);
    }
  });
  it('lists the parts of a split model with the first part as the model file', () => {
    for (const recipe of bundled.recipes) {
      const parts = recipe.files.filter((file: { role: string }) => file.role === 'part');
      if (!parts.length) continue;
      const model = recipe.files.find((file: { role: string }) => file.role === 'model');
      const split = /^(.*)-00001-of-(\d{5})\.gguf$/.exec(model.saveAs);
      expect(split, `${recipe.id}: the model file must be part 1`).not.toBeNull();
      expect(parts.length + 1, recipe.id).toBe(Number(split![2]));
      parts.forEach((part: { saveAs: string }, i: number) => expect(part.saveAs).toBe(`${split![1]}-${String(i + 2).padStart(5, '0')}-of-${split![2]}.gguf`));
    }
  });
  it('compares explicit version markers when present', () => {
    const remote = { ...bundled, updatedAt: '2026-11-30T00:00:00.000Z' };
    const older = { ...bundled, updatedAt: '2026-11-29T00:00:00.000Z' };
    expect(isCatalogNewer(remote, older)).toBe(true);
    expect(isCatalogNewer(older, remote)).toBe(false);
    expect(isCatalogNewer({ recipes: [] }, bundled)).toBe(false);
  });
  it('accepts an optional thinking block and rejects a bad one', () => {
    const ok = JSON.parse(JSON.stringify(bundled));
    ok.recipes[0].thinking = { toggle: true, efforts: ['low', 'medium', 'high'] };
    ok.recipes[1].thinking = { toggle: false };
    ok.recipes[2].thinking = { toggle: true, efforts: ['low'], off: 'switch' };
    ok.recipes[3].thinking = { toggle: true, off: 'budget' };
    ok.recipes[4].thinking = { toggle: true, off: 'switch', zeroLimit: false };
    ok.recipes[5].thinking = { toggle: false, zeroLimit: true };
    expect(validateCatalogShape(ok)).toEqual({ ok: true, errors: [] });
    for (const thinking of [{ toggle: 'yes' }, { efforts: ['low'] }, { toggle: true, efforts: [] }, { toggle: true, efforts: ['low', 'low'] }, { toggle: true, off: 'sometimes' }, { toggle: true, off: '' }, { toggle: true, zeroLimit: 'no' }, { toggle: true, zeroLimit: 0 }, 'switchable']) {
      const bad = JSON.parse(JSON.stringify(bundled));
      bad.recipes[0].thinking = thinking;
      const result = validateCatalogShape(bad);
      expect(result.ok, JSON.stringify(thinking)).toBe(false);
      expect(result.errors.some((e) => e.includes('thinking'))).toBe(true);
    }
  });
  it('ignores key order when comparing without version markers', () => {
    const plain = JSON.parse(JSON.stringify(bundled));
    delete plain.updatedAt;
    const reordered = JSON.parse(JSON.stringify(plain));
    reordered.recipes[0] = Object.fromEntries(Object.keys(reordered.recipes[0]).reverse().map((k) => [k, reordered.recipes[0][k]]));
    expect(isCatalogNewer(reordered, plain)).toBe(false);
    expect(isCatalogNewer(plain, reordered)).toBe(false);
  });
  it('parses GitHub repo URLs and builds the raw catalog URL', () => {
    expect(parseGitHubRepo('https://github.com/KingJones/surface-ultra-local-ai')).toEqual({ owner: 'KingJones', repo: 'surface-ultra-local-ai' });
    expect(parseGitHubRepo('https://github.com/')).toBeNull();
    expect(rawCatalogUrl('https://github.com/KingJones/surface-ultra-local-ai')).toBe('https://raw.githubusercontent.com/KingJones/surface-ultra-local-ai/main/recipes/catalog.json');
  });

  it('accepts a measured builder record and nothing unmeasured', () => {
    const good = JSON.parse(JSON.stringify(bundled));
    good.recipes[0].builder = {
      guided: { score: '11 of 12', measuredAt: '2026-12-12T00:00:00Z', engine: 'b12974-2' },
      agent: { score: '9 of 12', measuredAt: '2026-12-12T00:00:00Z', engine: 'b12974-2' },
      minCtx: 32768,
    };
    expect(validateCatalogShape(good).ok).toBe(true);
    expect(validateCatalogShape(bundled).ok).toBe(true);
    for (const builder of [{ guided: { score: 'good' } }, { agent: { score: '13 of 12' } }, { minCtx: 100 }, {}, { guided: 'yes' }]) {
      const bad = JSON.parse(JSON.stringify(bundled));
      bad.recipes[0].builder = builder;
      const result = validateCatalogShape(bad);
      expect(result.ok, JSON.stringify(builder)).toBe(false);
      expect(result.errors.some((e) => e.includes('builder'))).toBe(true);
    }
  });
});
