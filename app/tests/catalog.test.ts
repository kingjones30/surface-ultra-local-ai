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
    const remote = JSON.parse(JSON.stringify(bundled));
    remote.recipes[0].summary = 'Changed on main.';
    expect(isCatalogNewer(remote, bundled)).toBe(true);
    expect(isCatalogNewer(bundled, bundled)).toBe(false);
  });
  it('compares explicit version markers when present', () => {
    const remote = { ...bundled, updatedAt: '2026-11-30T00:00:00.000Z' };
    const older = { ...bundled, updatedAt: '2026-11-29T00:00:00.000Z' };
    expect(isCatalogNewer(remote, older)).toBe(true);
    expect(isCatalogNewer(older, remote)).toBe(false);
    expect(isCatalogNewer({ recipes: [] }, bundled)).toBe(false);
  });
  it('parses GitHub repo URLs and builds the raw catalog URL', () => {
    expect(parseGitHubRepo('https://github.com/KingJones/surface-ultra-local-ai')).toEqual({ owner: 'KingJones', repo: 'surface-ultra-local-ai' });
    expect(parseGitHubRepo('https://github.com/')).toBeNull();
    expect(rawCatalogUrl('https://github.com/KingJones/surface-ultra-local-ai')).toBe('https://raw.githubusercontent.com/KingJones/surface-ultra-local-ai/main/recipes/catalog.json');
  });
});
