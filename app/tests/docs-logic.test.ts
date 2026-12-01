import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'node:url';
import { approximateTokenSpans, CHUNK_MAX_TOKENS, chunkDocument, chunkText } from '../electron/features/docs/logic/chunk';
import { parseCitations } from '../electron/features/docs/logic/citations';
import { cosineTopK } from '../electron/features/docs/logic/cosine';
import { DOCS_RULE, buildDocsMessages } from '../electron/features/docs/logic/prompt';
import { mapRerank } from '../electron/features/docs/logic/rerank';
import { collectionDir, createCollection, loadCollection, saveCollection } from '../electron/features/docs/store';
import { extractBuffer, htmlToText } from '../electron/features/docs/extract';
import { readCapped } from '../electron/pathGuard';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'docs');

describe('document chunker', () => {
  it('keeps every chunk under the embedder cap and overlaps the previous chunk', () => {
    const words = Array.from({ length: 900 }, (_, index) => `w${String(index).padStart(3, '0')}`);
    const chunks = chunkText(words.join(' '), { targetTokens: 800, overlapTokens: 100, maxTokens: CHUNK_MAX_TOKENS });
    expect(CHUNK_MAX_TOKENS).toBe(480);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(approximateTokenSpans(chunk.text).length).toBeLessThanOrEqual(CHUNK_MAX_TOKENS);
    expect(chunks[0].text.includes('w380')).toBe(true);
    expect(chunks[0].text.includes('w479')).toBe(true);
    expect(chunks[1].text.startsWith('w380')).toBe(true);
  });

  it('records the pages a chunk touches and leaves non-PDF text without a page', () => {
    const spanned = chunkDocument([
      { page: 1, text: 'Pandas eat bamboo.' },
      { page: 2, text: 'Red pandas are not bears.' },
    ], { targetTokens: 800, maxTokens: 480, overlapTokens: 10 });
    expect(spanned).toHaveLength(1);
    expect(spanned[0].page).toBe(1);
    expect(spanned[0].pageEnd).toBe(2);
    const plain = chunkDocument([{ page: null, text: 'A note without pages.' }]);
    expect(plain[0].page).toBeNull();
    expect(plain[0].pageEnd).toBeNull();
  });
});

describe('cosine top-k', () => {
  it('ranks the closest rows and drops a zero-length request', () => {
    const query = new Float32Array([1, 0]);
    const vectors = new Float32Array([1, 0, 0, 1, 1, 1, 0, 0]);
    const top = cosineTopK(query, vectors, 2, 2);
    expect(top.map((row) => row.index)).toEqual([0, 2]);
    expect(top[0].score).toBeCloseTo(1);
    expect(top[1].score).toBeCloseTo(1 / Math.sqrt(2));
    expect(cosineTopK(query, vectors, 2, 0)).toEqual([]);
    expect(cosineTopK(query, new Float32Array([0, 0]), 2, 1)[0].score).toBe(0);
  });
});

describe('citations', () => {
  it('keeps in-range numbers once, in order', () => {
    expect(parseCitations('See [2], again [2], also [01] and [4].', 3)).toEqual([1, 2]);
    expect(parseCitations('no numbers', 3)).toEqual([]);
    expect(parseCitations('[1]', 0)).toEqual([]);
  });

  it('tells the model to say when the documents do not contain the answer', () => {
    const messages = buildDocsMessages('What do pandas eat?', [{
      n: 1, chunkId: 'c', fileName: 'pandas.pdf', page: 1, pageEnd: 2, text: 'Pandas eat bamboo.', score: 0.5,
    }]);
    expect(messages[0].content).toContain(DOCS_RULE);
    expect(messages[1].content).toContain('[1]');
    expect(messages[1].content).toContain('pandas.pdf, pages 1-2');
    expect(messages[1].content).toContain('Question: What do pandas eat?');
  });
});

describe('rerank mapping', () => {
  it('maps scores back onto collection rows and skips duplicates', () => {
    const mapped = mapRerank([5, 8, 2], [
      { index: 9, score: 1 },
      { index: 0, score: 0.8 },
      { index: 0, score: 0.7 },
      { index: 2, score: 0.4 },
    ], 6);
    expect(mapped).toEqual([{ chunkIndex: 5, score: 0.8 }, { chunkIndex: 2, score: 0.4 }]);
  });
});

describe('index save and load', () => {
  it('round-trips passages and float vectors, and refuses to leave the docs folder', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-index-'));
    try {
      const data = createCollection(root, 'Pandas', 'pandas');
      data.dim = 2;
      data.chunks = [
        { id: 'c1', fileId: 'f1', fileName: 'a.txt', page: 1, pageEnd: 1, text: 'bamboo' },
        { id: 'c2', fileId: 'f1', fileName: 'a.txt', page: null, pageEnd: null, text: 'shoots' },
      ];
      data.files = [{ id: 'f1', name: 'a.txt', path: 'a.txt', status: 'ready', error: null, pages: null, chunks: 2, seconds: 0.2, updatedAt: data.updatedAt }];
      saveCollection(root, data, new Float32Array([1, 0, 0, 1]));
      const loaded = loadCollection(root, 'pandas');
      expect(loaded.data.chunks.map((chunk) => chunk.text)).toEqual(['bamboo', 'shoots']);
      expect(loaded.data.chunks[1].page).toBeNull();
      expect(Array.from(loaded.vectors)).toEqual([1, 0, 0, 1]);
      saveCollection(root, loaded.data, loaded.vectors);
      expect(fs.existsSync(path.join(root, 'pandas', 'chunks.json.bak'))).toBe(true);
      expect(() => collectionDir(root, '..')).toThrow();
      expect(() => collectionDir(root, 'a/b')).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('document extraction', () => {
  // pdfjs loads its worker on first use. Alongside the rest of the suite that exceeds the default 5s: about 5 s on
  // GitHub's runners, and once over 30 s on a slow one (the lane script tests slowed the same way in that run).
  it('reads the two-page PDF fixture and the Word fixture', async () => {
    const pdf = await extractBuffer('hello.pdf', fs.readFileSync(path.join(fixtureDir, 'hello.pdf')));
    expect(pdf.pages).toBe(2);
    expect(pdf.parts.map((part) => part.page)).toEqual([1, 2]);
    expect(pdf.parts[0].text).toContain('Pandas eat bamboo.');
    expect(pdf.parts[1].text).toContain('Red pandas are not bears.');
    const docx = await extractBuffer('panda.docx', fs.readFileSync(path.join(fixtureDir, 'panda.docx')));
    expect(docx.pages).toBeNull();
    expect(docx.parts[0].page).toBeNull();
    expect(docx.parts[0].text).toContain('Pandas eat bamboo shoots.');
  }, 60_000);

  it('turns HTML into text: drops scripts, styles and comments, and decodes each entity once', () => {
    expect(htmlToText('<p>a</p><script>alert(1)</script ><p>b</p>')).toBe('a b');
    expect(htmlToText('<p>a</p><SCRIPT type="x">bad()</SCRIPT foo><style>p{}</style  ><p>b</p>')).toBe('a b');
    expect(htmlToText('<p>kept</p><script>never closed <p>gone</p>')).toBe('kept');
    expect(htmlToText('a<!-- hidden <b>x</b> -->b<!-- odd --!>c')).toBe('a b c');
    expect(htmlToText('&amp;lt;b&amp;gt; is &lt;b&gt;')).toBe('&lt;b&gt; is <b>');
    expect(htmlToText('caf&#233; &#x2014; &quot;x&quot; &apos;y&#39; &bogus; &#0; &#xD800;')).toBe('café — "x" \'y\' &bogus; &#0; &#xD800;');
    expect(htmlToText('&lt;script&gt;text, not a tag&lt;/script&gt;')).toBe('<script>text, not a tag</script>');
  });
});

describe('readCapped', () => {
  it('reads through one handle and caps the size', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'su-read-capped-'));
    try {
      const file = path.join(root, 'notes.txt');
      fs.writeFileSync(file, 'hello', 'utf8');
      expect(readCapped(file, 5)?.toString('utf8')).toBe('hello');
      expect(readCapped(file, 4)).toBeNull();
      const empty = path.join(root, 'empty.txt');
      fs.writeFileSync(empty, '');
      expect(readCapped(empty, 5)?.length).toBe(0);
      expect(() => readCapped(path.join(root, 'missing.txt'), 100)).toThrow();
      expect(() => readCapped(root, 100)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
