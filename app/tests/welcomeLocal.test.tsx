import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { Welcome } from '../src/features/welcome/Welcome';
import { recipeBytes, rowState } from '../src/features/welcome/LocalSetup';
import { autoBuilderPick } from '../src/lib/fit';
import catalog from '../../recipes/catalog.json';
import type { Recipe } from '../src/bridge';
import type { Page } from '../src/types';

const recipes = catalog.recipes as unknown as Recipe[];
const brand = { productName: 'Super Ultra', tagline: '', accent: '', accent2: '', accent3: '', repoUrl: '' } as unknown as Parameters<typeof Welcome>[0]['brand'];
const none = {} as Record<Page, boolean>;

describe('setup wizard: local model instead of Copilot', () => {
  it('offers the local path beside Copilot, marked as needing no sign-in', () => {
    const html = renderToStaticMarkup(<Welcome brand={brand} go={() => undefined} guide={() => undefined} done={none} />);
    expect(html).toContain('Use a local model instead of Copilot');
    expect(html).toContain('No sign-in');
    expect(html).toContain('No GitHub account, no token, and nothing leaves this PC.');
    expect(html.indexOf('Let GitHub Copilot set it up')).toBeLessThan(html.indexOf('Use a local model instead of Copilot'));
  });

  it('marks each setup row from where the setup is', () => {
    expect(rowState('engine', 'download', null, false)).toBe('ok');
    expect(rowState('download', 'download', null, false)).toBe('running');
    expect(rowState('hermes', 'download', null, false)).toBe('waiting');
    expect(rowState('configure', 'done', null, false)).toBe('ok');
    expect(rowState('download', 'failed', 'download', false)).toBe('fail');
    expect(rowState('engine', 'failed', 'download', false)).toBe('ok');
    expect(rowState('configure', 'failed', 'download', false)).toBe('waiting');
  });

  it('counts finished files, partial files and live progress once each', () => {
    const recipe = { id: 'r', files: [{ saveAs: 'a.gguf', size: 100 }, { saveAs: 'b.gguf', size: 50 }] } as unknown as Recipe;
    expect(recipeBytes(recipe, { 'a.gguf': { present: true, partBytes: 0, size: 100 } }, {})).toEqual({ got: 100, total: 150 });
    expect(recipeBytes(recipe, { 'b.gguf': { present: false, partBytes: 20, size: 50 } }, {
      'r:b.gguf': { recipeId: 'r', saveAs: 'b.gguf', received: 30, total: 50, pct: 60, bytesPerSec: 1, etaSec: 1, state: 'downloading' },
    })).toEqual({ got: 30, total: 150 });
    expect(recipeBytes(recipe, {}, {
      'r:a.gguf': { recipeId: 'r', saveAs: 'a.gguf', received: 999, total: 100, pct: 100, bytesPerSec: 1, etaSec: 0, state: 'verifying' },
    })).toEqual({ got: 100, total: 150 });
  });

  it('picks the measured builder the docs recommend for each Surface size', () => {
    const at = (budgetGB: number) => autoBuilderPick(recipes, { dedicatedGB: 0, sharedGB: 0, usableGB: budgetGB + 3, budgetGB })?.id;
    expect(at(21)).toBe('ornith-1.5-35b-32gb');
    expect(at(48)).toBe('kat-coder-v2.5-dev-fast');
    expect(at(116)).toBe('kat-coder-v2.5-dev-fast');
  });

  it('opens Build on the local model after a local setup', () => {
    const build = fs.readFileSync(path.join(__dirname, '..', 'src', 'features', 'build', 'Build.tsx'), 'utf8');
    expect(build).toContain("useState<'copilot' | 'local' | 'script'>(() => readBuildWith() ?? 'copilot')");
    const setup = fs.readFileSync(path.join(__dirname, '..', 'src', 'features', 'welcome', 'LocalSetup.tsx'), 'utf8');
    expect(setup).toContain("saveBuildWith('local')");
    // Hermes keeps a model it already uses; only a Hermes with no model starts on the builder.
    expect(setup).toContain('const makeDefault = hermes.status?.hermesDefault.model ? null : recipe.id;');
  });
});
