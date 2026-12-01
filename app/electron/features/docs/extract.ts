import { createRequire } from 'node:module';
import * as path from 'path';
import { pathToFileURL } from 'node:url';
import type { TextPart } from './logic/types';

export type DocKind = 'pdf' | 'docx' | 'md' | 'txt' | 'html';

export function docKind(name: string): DocKind | null {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  if (ext === '.md' || ext === '.markdown') return 'md';
  if (ext === '.txt') return 'txt';
  if (ext === '.html' || ext === '.htm') return 'html';
  return null;
}

const NAMED_ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function fromCodePoint(n: number): string | null {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : null;
}

/** Decodes entities in one pass, so `&amp;lt;` becomes the text `&lt;`, never `<`. Unknown entities stay as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, name: string) => {
    const key = name.toLowerCase();
    if (key.startsWith('#x')) return fromCodePoint(parseInt(key.slice(2), 16)) ?? whole;
    if (key.startsWith('#')) return fromCodePoint(parseInt(key.slice(1), 10)) ?? whole;
    return NAMED_ENTITIES[key] ?? whole;
  });
}

/**
 * Plain text for the index (it is shown only as text). Comments, scripts and styles are dropped, including an end
 * tag written `</script >` and one that never closes, then the remaining tags, then entities are decoded once.
 */
export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?(?:--!?>|$)/g, ' ')
    .replace(/<script\b[\s\S]*?(?:<\/script[^>]*>|$)/gi, ' ')
    .replace(/<style\b[\s\S]*?(?:<\/style[^>]*>|$)/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(stripped)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pdfjsRoot(): string {
  const starts: string[] = [];
  if (typeof __dirname !== 'undefined') starts.push(__dirname);
  starts.push(process.cwd());
  for (const start of starts) {
    try {
      const req = createRequire(path.join(start, 'package.json'));
      return path.dirname(req.resolve('pdfjs-dist/package.json'));
    } catch { /* try the next start */ }
  }
  throw new Error('pdfjs-dist is not installed.');
}

function workerUrl(absPath: string): string {
  const unpacked = absPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return pathToFileURL(unpacked).href;
}

function itemsToText(items: unknown[]): string {
  let out = '';
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('str' in item)) continue;
    const str = (item as { str?: unknown }).str;
    if (typeof str !== 'string') continue;
    out += str;
    out += (item as { hasEOL?: unknown }).hasEOL ? '\n' : ' ';
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/ {2,}/g, ' ').trim();
}

async function extractPdf(bytes: Buffer): Promise<{ pages: number; parts: TextPart[] }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs') as {
    getDocument: (src: { data: Uint8Array; verbosity?: number; isEvalSupported?: boolean; disableFontFace?: boolean; useSystemFonts?: boolean; stopAtErrors?: boolean; enableXfa?: boolean }) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }> }>; destroy: () => Promise<void> };
    GlobalWorkerOptions: { workerSrc: string };
  };
  const root = pdfjsRoot();
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl(path.join(root, 'legacy', 'build', 'pdf.worker.mjs'));
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);
  // Untrusted PDFs: no eval-compiled font code, no fetching of external resources, no scripting.
  const task = pdfjs.getDocument({ data, verbosity: 0, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, enableXfa: false });
  try {
    const doc = await task.promise;
    const parts: TextPart[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      parts.push({ page: i, text: itemsToText(content.items) });
    }
    return { pages: doc.numPages, parts };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

export async function extractBuffer(name: string, bytes: Buffer): Promise<{ pages: number | null; parts: TextPart[] }> {
  const kind = docKind(name);
  if (!kind) throw new Error('Use a PDF, Word, Markdown, text, or HTML file.');
  if (kind === 'txt' || kind === 'md') {
    return { pages: null, parts: [{ page: null, text: bytes.toString('utf8').replace(/^\uFEFF/, '') }] };
  }
  if (kind === 'html') return { pages: null, parts: [{ page: null, text: htmlToText(bytes.toString('utf8')) }] };
  if (kind === 'docx') {
    const mod = await import('mammoth') as { extractRawText?: (opts: { buffer: Buffer }) => Promise<{ value?: string }>; default?: { extractRawText?: (opts: { buffer: Buffer }) => Promise<{ value?: string }> } };
    const extractRawText = mod.extractRawText ?? mod.default?.extractRawText;
    if (!extractRawText) throw new Error('Word extraction is not available.');
    const result = await extractRawText({ buffer: bytes });
    return { pages: null, parts: [{ page: null, text: result.value ?? '' }] };
  }
  const pdf = await extractPdf(bytes);
  return { pages: pdf.pages, parts: pdf.parts };
}
