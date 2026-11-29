import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownView } from '../src/features/chat/MarkdownView';
import { highlight, inlineText, parseMarkdown } from '../src/features/chat/markdown';

describe('markdown and code rendering', () => {
  it('parses a fenced block and renders a copy button', () => {
    const source = 'See this:\n\n```ts\nconst n = 1;\n```\n';
    const blocks = parseMarkdown(source);
    const code = blocks.find((block) => block.type === 'code');
    expect(code).toMatchObject({ type: 'code', language: 'ts', code: 'const n = 1;' });
    const html = renderToStaticMarkup(<MarkdownView text={source} />);
    expect(html).toContain('studio-copy');
    expect(html).toContain('>Copy<');
    expect(html).toContain('const');
    expect(html).toContain('studio-tok-keyword');
    expect(html).toContain('studio-tok-number');
  });

  it('renders a table and leaves script text as text', () => {
    const source = '| A | B |\n| --- | --- |\n| <script>alert(1)</script> | ok |\n';
    const blocks = parseMarkdown(source);
    expect(blocks[0]?.type).toBe('table');
    if (blocks[0]?.type !== 'table') return;
    expect(inlineText(blocks[0].header[0])).toBe('A');
    expect(inlineText(blocks[0].rows[0][0])).toContain('<script>');
    const html = renderToStaticMarkup(<MarkdownView text={source} />);
    expect(html).toContain('<table>');
    expect(html).toContain('<th>');
    expect(html).not.toMatch(/<script>/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('highlights so the tokens rebuild the source, and not words inside strings', () => {
    const source = 'const x = "const 1";\n// const\nconstant\n';
    const tokens = highlight(source, 'typescript');
    expect(tokens.map((token) => token.text).join('')).toBe(source);
    expect(tokens.filter((token) => token.kind === 'keyword').map((token) => token.text)).toEqual(['const']);
    expect(tokens.some((token) => token.kind === 'string' && token.text.includes('const'))).toBe(true);
    expect(tokens.some((token) => token.kind === 'comment' && token.text.includes('const'))).toBe(true);
    expect(tokens.filter((token) => token.kind === 'plain').map((token) => token.text).join('')).toContain('constant');
  });

  it('accepts tilde fences', () => {
    const blocks = parseMarkdown('~~~py\nprint(1)\n~~~');
    expect(blocks[0]).toMatchObject({ type: 'code', language: 'py', code: 'print(1)' });
    const tokens = highlight('print(1)', 'python');
    expect(tokens.map((token) => token.text).join('')).toBe('print(1)');
  });
});
