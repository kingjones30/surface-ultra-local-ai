import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { BuildWithCopilot, ProgressBars } from '../src/features/build/Build';
import { reduceBuildEvents } from '../src/lib/buildTimeline';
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

  it('draws the bars from real state: already downloaded, live checks, no repair needed', () => {
    const at = (n: number) => `2026-01-02T00:00:0${n}.000Z`;
    const present = renderToStaticMarkup(<ProgressBars timeline={reduceBuildEvents([
      { type: 'step', at: at(1), step: 'files', status: 'ok', detail: 'present' },
    ])} />);
    expect(present).toContain('Already on this PC');
    expect(present).toContain('Not needed');
    expect(present).not.toContain('Loading 12 s');

    const checks = renderToStaticMarkup(<ProgressBars timeline={reduceBuildEvents([
      { type: 'gate', at: at(1), gate: { id: 'files', status: 'start', index: 0, total: 8 } },
      { type: 'gate', at: at(2), gate: { id: 'files', status: 'pass', index: 0, total: 8, durationMs: 4 } },
      { type: 'gate', at: at(3), gate: { id: 'router', status: 'pass', index: 1, total: 8, durationMs: 5 } },
      { type: 'gate', at: at(4), gate: { id: 'load', status: 'start', index: 2, total: 8, detail: 'Loading 12 s', elapsedSec: 12 } },
    ])} />);
    expect(checks).toContain('2 / 8');
    expect(checks).toContain('Load');
    expect(checks).toContain('Loading 12 s');

    const passed = renderToStaticMarkup(<ProgressBars timeline={reduceBuildEvents([
      { type: 'done', at: at(5), pass: true, summary: 'Gates passed', report: null },
    ])} />);
    expect(passed).toContain('Not needed: every check passed');

    const repairing = renderToStaticMarkup(<ProgressBars timeline={reduceBuildEvents([
      { type: 'agent', at: at(1), attempt: 1, status: 'start' },
      { type: 'progress', at: at(2), progress: { scope: 'agent', done: 1, total: 5, rate: 60000, budgetMs: 5400000 } },
    ])} />);
    expect(repairing).toContain('Attempt 1 of 5');
    expect(repairing).not.toContain('Not needed');
  });

  it('says which check failed instead of filling the checks bar, and names a builder download', () => {
    const at = (n: number) => `2026-01-02T00:00:0${n}.000Z`;
    const failed = renderToStaticMarkup(<ProgressBars timeline={reduceBuildEvents([
      { type: 'gate', at: at(1), gate: { id: 'files', status: 'pass', index: 0, total: 8 } },
      { type: 'gate', at: at(2), gate: { id: 'router', status: 'pass', index: 1, total: 8 } },
      { type: 'gate', at: at(3), gate: { id: 'load', status: 'fail', index: 2, total: 8 } },
      ...['chat', 'prompt-cache', 'speed', 'quality', 'long-answer'].map((id, i) => ({
        type: 'gate' as const, at: at(4), gate: { id, status: 'skip' as const, index: 3 + i, total: 8 },
      })),
    ])} />);
    expect(failed).toContain('2 / 8 passed · Load failed · 5 skipped');
    expect(failed).not.toContain('8 / 8');
    expect(failed).toContain('aria-valuenow="25"');

    const builder = renderToStaticMarkup(<ProgressBars timeline={reduceBuildEvents([
      { type: 'step', at: at(1), step: 'files', status: 'ok', detail: 'present' },
      { type: 'step', at: at(2), step: 'download_builder', status: 'start' },
      { type: 'progress', at: at(3), progress: { scope: 'download', label: 'lfm3-1.7b-fast', done: 500_000_000, total: 1_000_000_000, rate: 50_000_000, state: 'downloading' } },
    ])} />);
    expect(builder).toContain('Download (builder model)');
    expect(builder).toContain('aria-valuenow="50"');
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
