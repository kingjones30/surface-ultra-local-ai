import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
// Main-process mirror of src/lib/catalog: both sides must agree on the shape before a
// live copy is trusted, and both must compare content canonically.
import { isCatalogNewer, validateCatalogShape } from '../electron/catalog';

const bundled = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../recipes/catalog.json'), 'utf8'));

describe('catalog mirror (electron)', () => {
  it('accepts the bundled catalog', () => {
    expect(validateCatalogShape(bundled)).toEqual({ ok: true, errors: [] });
  });
  it('accepts an optional thinking block and rejects a bad one', () => {
    const ok = JSON.parse(JSON.stringify(bundled));
    ok.recipes[0].thinking = { toggle: true, efforts: ['low', 'medium', 'high'] };
    ok.recipes[1].thinking = { toggle: false };
    ok.recipes[2].thinking = { toggle: true, efforts: ['low'], off: 'switch' };
    ok.recipes[3].thinking = { toggle: true, off: 'budget', zeroLimit: false };
    expect(validateCatalogShape(ok)).toEqual({ ok: true, errors: [] });
    for (const thinking of [{ toggle: 'yes' }, { efforts: ['low'] }, { toggle: true, efforts: [] }, { toggle: true, off: 'sometimes' }, { toggle: true, zeroLimit: 'no' }, 'switchable']) {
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
});
