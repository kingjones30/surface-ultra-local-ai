import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BuildWithCopilot } from '../src/screens/Build';
import catalog from '../../recipes/catalog.json';

describe('Build with Copilot screen', () => {
  it('explains the safety rules and stays empty in preview', () => {
    expect(typeof window).toBe('undefined');
    const html = renderToStaticMarkup(<BuildWithCopilot recipes={catalog.recipes} />);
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
});
