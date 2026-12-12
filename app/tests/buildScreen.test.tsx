import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { BuildWithCopilot } from '../src/screens/Build';
import catalog from '../../recipes/catalog.json';
import type { Recipe } from '../src/bridge';

// A JSON import widens string unions (thinking.off) to string; the catalog checker holds the real values.
const recipes = catalog.recipes as unknown as Recipe[];

describe('Build with Copilot screen', () => {
  it('explains the safety rules and stays empty in preview', () => {
    expect(typeof window).toBe('undefined');
    const html = renderToStaticMarkup(<BuildWithCopilot recipes={recipes} downloaded={recipes.slice(0, 1)} />);
    expect(html).toContain('Copilot does the setup work');
    expect(html).toContain('safe tools');
    expect(html).toContain('undoes changes if the standard is not met');
    expect(html).toContain('Unavailable in preview');
    expect(html).toContain('Past reports are unavailable in preview');
    expect(html).toContain('<option value="auto" selected="">Auto: Copilot picks a model your plan offers</option>');
    expect(html).toContain('In the app, this list shows the models from your Copilot CLI.');
    expect(html).not.toContain('placeholder="Model id"');
    expect(html).toContain('value="5"');
    expect(html).toContain('value="90"');
    expect(html).toContain(catalog.recipes[0].highlight);
    expect(html).not.toContain('Measured gates');
    expect(html).not.toContain('Copilot attempt');
    expect(html).not.toContain('proseTokS');
  });

  it('offers Copilot or a local model, with the honest unverified note', () => {
    const html = renderToStaticMarkup(<BuildWithCopilot recipes={recipes} downloaded={recipes.slice(0, 1)} />);
    expect(html).toContain('Build with');
    expect(html).toContain('GitHub Copilot');
    expect(html).toContain('A model on this PC');
    expect(html).toContain('Script (no AI)');
    // The builder picker shows when the local option is picked; the source holds it.
    const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'features', 'build', 'Build.tsx'), 'utf8');
    expect(page).toContain('{buildCopy.builderModel}');
    expect(page).toContain('buildCopy.noVerifiedBuilder');
    const copy = fs.readFileSync(path.join(__dirname, '..', 'src', 'copy', 'build.ts'), 'utf8');
    expect(copy).toContain('No local builder model has been verified yet');
  });
});
