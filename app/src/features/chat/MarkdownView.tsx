import { useState, type ReactNode } from 'react';
import { invoke } from '../../bridge';
import { safeHttpUrl } from '../../../electron/linkPolicy';
import { chatCopy } from './copy';
import { highlight, parseMarkdown, type MdBlock, type MdInline } from './markdown';

function Inline({ inline }: { inline: MdInline }): ReactNode {
  if (inline.type === 'text') {
    const parts = inline.text.split('\n');
    return parts.map((part, index) => (
      <span key={index}>{index > 0 && <br />}{part}</span>
    ));
  }
  if (inline.type === 'code') return <code className="studio-inline-code">{inline.text}</code>;
  if (inline.type === 'strong') return <strong>{inline.inlines.map((child, index) => <Inline key={index} inline={child} />)}</strong>;
  if (inline.type === 'em') return <em>{inline.inlines.map((child, index) => <Inline key={index} inline={child} />)}</em>;
  return (
    <button type="button" className="ext-link" onClick={() => {
      const href = safeHttpUrl(inline.href);
      if (!href) return;
      if (!window.confirm(`Open this link in your browser?\n${href}`)) return;
      void invoke('shell:openExternal', href).catch(() => undefined);
    }}>{inline.text}</button>
  );
}

function Inlines({ inlines }: { inlines: MdInline[] }) {
  return inlines.map((inline, index) => <Inline key={index} inline={inline} />);
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [note, setNote] = useState<string | null>(null);
  const tokens = highlight(code, language);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setNote(chatCopy.copied);
    } catch {
      setNote(chatCopy.copyFailed);
    }
  };
  return (
    <div className="studio-code">
      <div className="studio-code-bar">
        <span>{language || chatCopy.code}</span>
        <button type="button" className="ghost studio-copy" onClick={() => { void copy(); }}>{note ?? chatCopy.copy}</button>
      </div>
      <pre><code>{tokens.map((token, index) => (
        <span key={index} className={token.kind === 'plain' ? undefined : `studio-tok studio-tok-${token.kind}`}>{token.text}</span>
      ))}</code></pre>
    </div>
  );
}

function Block({ block }: { block: MdBlock }) {
  if (block.type === 'code') return <CodeBlock language={block.language} code={block.code} />;
  if (block.type === 'heading') {
    const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
    return <Tag><Inlines inlines={block.inlines} /></Tag>;
  }
  if (block.type === 'list') {
    const Tag = block.ordered ? 'ol' : 'ul';
    return <Tag>{block.items.map((item, index) => <li key={index}><Inlines inlines={item} /></li>)}</Tag>;
  }
  if (block.type === 'quote') return <blockquote><Inlines inlines={block.inlines} /></blockquote>;
  if (block.type === 'hr') return <hr />;
  if (block.type === 'table') {
    return (
      <div className="studio-table-wrap">
        <table>
          <thead><tr>{block.header.map((cell, index) => <th key={index}><Inlines inlines={cell} /></th>)}</tr></thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{row.map((cell, index) => <td key={index}><Inlines inlines={cell} /></td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return <p><Inlines inlines={block.inlines} /></p>;
}

export function MarkdownView({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  if (!blocks.length && text) return <p className="studio-plain">{text}</p>;
  return <div className="studio-md">{blocks.map((block, index) => <Block key={index} block={block} />)}</div>;
}
