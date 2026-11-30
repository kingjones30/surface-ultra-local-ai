import { safeHttpUrl } from '../../../electron/linkPolicy';

export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; inlines: MdInline[] }
  | { type: 'em'; inlines: MdInline[] }
  | { type: 'link'; text: string; href: string };

export type MdBlock =
  | { type: 'heading'; level: number; inlines: MdInline[] }
  | { type: 'paragraph'; inlines: MdInline[] }
  | { type: 'list'; ordered: boolean; items: MdInline[][] }
  | { type: 'quote'; inlines: MdInline[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'table'; header: MdInline[][]; rows: MdInline[][][] }
  | { type: 'hr' };

export type HlKind = 'keyword' | 'string' | 'comment' | 'number' | 'plain';
export interface HlToken { kind: HlKind; text: string }

const JS = ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'class', 'new', 'import', 'export', 'from', 'async', 'await', 'of', 'in', 'try', 'catch', 'throw', 'typeof', 'void'];
const KEYWORDS: Record<string, Set<string>> = {
  js: new Set(JS),
  ts: new Set([...JS, 'type', 'interface', 'implements', 'public', 'private', 'readonly', 'extends']),
  py: new Set(['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'with', 'try', 'except', 'finally', 'lambda', 'yield', 'pass', 'None', 'True', 'False', 'and', 'or', 'not', 'in', 'is', 'async', 'await']),
  sh: new Set(['if', 'then', 'else', 'fi', 'for', 'in', 'do', 'done', 'case', 'esac', 'function', 'return', 'echo']),
  ps: new Set(['function', 'if', 'else', 'foreach', 'param', 'return', 'filter']),
  json: new Set(),
  css: new Set(),
  html: new Set(),
};

export function canonicalLang(language: string): string {
  const lang = language.trim().toLowerCase();
  if (['js', 'javascript', 'jsx', 'mjs', 'cjs'].includes(lang)) return 'js';
  if (['ts', 'typescript', 'tsx'].includes(lang)) return 'ts';
  if (['py', 'python'].includes(lang)) return 'py';
  if (['sh', 'bash', 'shell', 'zsh'].includes(lang)) return 'sh';
  if (['ps1', 'ps', 'powershell'].includes(lang)) return 'ps';
  if (lang === 'json') return 'json';
  if (['html', 'xml', 'svg'].includes(lang)) return 'html';
  if (lang === 'css') return 'css';
  return '';
}

export function highlight(code: string, language: string): HlToken[] {
  const lang = canonicalLang(language);
  const keywords = KEYWORDS[lang] ?? null;
  const hashComment = lang === 'py' || lang === 'sh' || lang === 'ps';
  const tokens: HlToken[] = [];
  const push = (kind: HlKind, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };
  let i = 0;
  while (i < code.length) {
    if (!hashComment && code.startsWith('//', i)) {
      const end = code.indexOf('\n', i);
      const n = end === -1 ? code.length : end;
      push('comment', code.slice(i, n));
      i = n;
      continue;
    }
    if (hashComment && code[i] === '#') {
      const end = code.indexOf('\n', i);
      const n = end === -1 ? code.length : end;
      push('comment', code.slice(i, n));
      i = n;
      continue;
    }
    if (!hashComment && code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      const n = end === -1 ? code.length : end + 2;
      push('comment', code.slice(i, n));
      i = n;
      continue;
    }
    if (lang === 'html' && code.startsWith('<!--', i)) {
      const end = code.indexOf('-->', i + 4);
      const n = end === -1 ? code.length : end + 3;
      push('comment', code.slice(i, n));
      i = n;
      continue;
    }
    const quote = code[i];
    if (quote === '"' || quote === "'" || quote === '`') {
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === quote) { j += 1; break; }
        if (code[j] === '\n' && quote !== '`') break;
        j += 1;
      }
      push('string', code.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(code[i]) && (i === 0 || !/[A-Za-z_]/.test(code[i - 1]))) {
      let j = i + 1;
      while (j < code.length && /[0-9.]/.test(code[j])) j += 1;
      push('number', code.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(code[i])) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_]/.test(code[j])) j += 1;
      const word = code.slice(i, j);
      push(keywords?.has(word) ? 'keyword' : 'plain', word);
      i = j;
      continue;
    }
    push('plain', code[i]);
    i += 1;
  }
  return tokens;
}

function parseInlines(src: string): MdInline[] {
  const out: MdInline[] = [];
  let text = '';
  let i = 0;
  const flush = () => {
    if (text) out.push({ type: 'text', text });
    text = '';
  };
  while (i < src.length) {
    if (src[i] === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (src.startsWith('**', i)) {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: 'strong', inlines: parseInlines(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (src[i] === '*' && src[i + 1] !== '*') {
      const end = src.indexOf('*', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: 'em', inlines: parseInlines(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (src[i] === '[') {
      const match = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(src.slice(i));
      if (match) {
        const href = safeHttpUrl(match[2]);
        if (href) {
          flush();
          out.push({ type: 'link', text: match[1], href });
          i += match[0].length;
          continue;
        }
      }
    }
    text += src[i];
    i += 1;
  }
  flush();
  return out;
}

function fenceOpen(line: string): { mark: string; language: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  if (match[1][0] === '`' && match[2].includes('`')) return null;
  const language = match[2].trim().split(/\s+/)[0] ?? '';
  return { mark: match[1], language };
}

function fenceClose(line: string, open: string): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return false;
  if (match[1][0] !== open[0] || match[1].length < open.length) return false;
  return match[2].trim() === '';
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split('|').map((cell) => cell.trim());
}

function isSeparator(line: string): boolean {
  if (!line.includes('|') && !line.includes('-')) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isHeading(line: string): RegExpExecArray | null {
  return /^ {0,3}(#{1,6}) +(.+?)\s*#*\s*$/.exec(line);
}

function isHr(line: string): boolean {
  return /^ {0,3}((-\s*){3,}|(\*\s*){3,}|(_\s*){3,})$/.test(line);
}

function listItem(line: string): { ordered: boolean; text: string } | null {
  const ordered = /^ {0,3}\d+\. +(.+)$/.exec(line);
  if (ordered) return { ordered: true, text: ordered[1] };
  const bullet = /^ {0,3}[-*] +(.+)$/.exec(line);
  if (bullet) return { ordered: false, text: bullet[1] };
  return null;
}

function quoteLine(line: string): string | null {
  const match = /^ {0,3}> ?(.*)$/.exec(line);
  return match ? match[1] : null;
}

export function parseMarkdown(text: string): MdBlock[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = fenceOpen(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !fenceClose(lines[i], fence.mark)) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', language: fence.language, code: body.join('\n') });
      continue;
    }
    const heading = isHeading(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, inlines: parseInlines(heading[2]) });
      i += 1;
      continue;
    }
    if (isHr(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const header = splitRow(line).map((cell) => parseInlines(cell));
      i += 2;
      const rows: MdInline[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]).map((cell) => parseInlines(cell)));
        i += 1;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    const item = listItem(line);
    if (item) {
      const ordered = item.ordered;
      const items: MdInline[][] = [];
      while (i < lines.length) {
        const next = listItem(lines[i]);
        if (!next || next.ordered !== ordered) break;
        items.push(parseInlines(next.text));
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    const quoted = quoteLine(line);
    if (quoted !== null) {
      const parts: string[] = [];
      while (i < lines.length) {
        const next = quoteLine(lines[i]);
        if (next === null) break;
        parts.push(next);
        i += 1;
      }
      blocks.push({ type: 'quote', inlines: parseInlines(parts.join('\n')) });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim()) {
      const next = lines[i + 1];
      if (fenceOpen(lines[i]) || isHeading(lines[i]) || isHr(lines[i]) || listItem(lines[i]) || quoteLine(lines[i]) !== null) break;
      if (next !== undefined && lines[i].includes('|') && isSeparator(next)) break;
      para.push(lines[i]);
      i += 1;
    }
    if (para.length) blocks.push({ type: 'paragraph', inlines: parseInlines(para.join('\n')) });
    else i += 1;
  }
  return blocks;
}

export function inlineText(inlines: MdInline[]): string {
  return inlines.map((inline) => {
    if (inline.type === 'text' || inline.type === 'code' || inline.type === 'link') return inline.type === 'link' ? inline.text : inline.text;
    return inlineText(inline.inlines);
  }).join('');
}
