// node --test scripts/tests/check-catalog.test.mjs  (no network: Hugging Face is a fake here)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFixes, checkCatalog, needsPerson, renamedRepos, repoFiles, thinkingIssues } from '../check-catalog.mjs';

const sha = (c) => c.repeat(64);
const fakeHub = (repos) => async (url) => {
  const repo = decodeURIComponent(/\/api\/models\/(.+?)\/tree\//.exec(url)[1]);
  const files = repos[repo];
  if (typeof files === 'number') return { ok: false, status: files, headers: new Map(), json: async () => ({}) };
  if (!files) return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
  return { ok: true, status: 200, headers: new Map(), json: async () => files.map(([path, size, oid]) => ({ type: 'file', path, size, lfs: { oid } })) };
};

const catalogText = `{\r\n  "updatedAt": "2026-12-01T00:00:00Z",\r\n  "trustedPublishers": [\r\n    "ggml-org"\r\n  ],\r\n  "recipes": [\r\n    {\r\n      "id": "a",\r\n      "files": [\r\n        {\r\n          "role": "model",\r\n          "repo": "ggml-org/M-GGUF-old",\r\n          "path": "m.gguf",\r\n          "saveAs": "m.gguf",\r\n          "size": 10,\r\n          "sha256": "${sha('a')}"\r\n        },\r\n        {\r\n          "role": "draft",\r\n          "repo": "ggml-org/M-GGUF-old",\r\n          "path": "d.gguf",\r\n          "saveAs": "d.gguf",\r\n          "size": 5,\r\n          "sha256": "${sha('b')}"\r\n        }\r\n      ],\r\n      "preset": { "temp": 1.0 }\r\n    },\r\n    {\r\n      "id": "b",\r\n      "files": [\r\n        {\r\n          "role": "model",\r\n          "repo": "someone/X-GGUF",\r\n          "path": "x.gguf",\r\n          "saveAs": "x.gguf",\r\n          "size": 7,\r\n          "sha256": "${sha('c')}"\r\n        },\r\n        {\r\n          "role": "model",\r\n          "repo": "ggml-org/M-GGUF-old",\r\n          "path": "m.gguf",\r\n          "saveAs": "m.gguf",\r\n          "size": 10,\r\n          "sha256": "${sha('a')}"\r\n        }\r\n      ]\r\n    }\r\n  ]\r\n}\r\n`;

test('a renamed repo is found by dropping -old', () => {
  assert.deepEqual(renamedRepos('ggml-org/Qwen4-35B-A3B-GGUF-old'), ['ggml-org/Qwen4-35B-A3B-GGUF']);
  assert.deepEqual(renamedRepos('ggml-org/Qwen4-35B-A3B-GGUF'), []);
});

test('follows a trusted publisher to its renamed repo, patches only the pins, keeps the formatting', async () => {
  const catalog = JSON.parse(catalogText);
  const results = await checkCatalog(catalog, { fetchImpl: fakeHub({
    'ggml-org/M-GGUF-old': 401,
    'ggml-org/M-GGUF': [['m.gguf', 11, sha('d')]],
    'someone/X-GGUF': [['x.gguf', 7, sha('c')]],
  }) });
  const byKey = Object.fromEntries(results.map((r) => [`${r.recipe}:${r.role}:${r.path}`, r]));
  assert.equal(byKey['a:model:m.gguf'].state, 'moved');
  assert.equal(byKey['a:draft:d.gguf'].state, 'gone');      // not in the renamed repo: a person decides
  assert.equal(byKey['b:model:x.gguf'].state, 'ok');
  assert.equal(byKey['b:model:x.gguf'].trusted, false);

  const fixed = applyFixes(catalogText, catalog, results, new Date('2026-12-12T01:02:03.456Z'));
  assert.equal(fixed.changed, 2);                             // recipe a and recipe b share m.gguf
  const doc = JSON.parse(fixed.text);
  assert.equal(doc.updatedAt, '2026-12-12T01:02:03Z');
  for (const id of ['a', 'b']) {
    const m = doc.recipes.find((r) => r.id === id).files.find((f) => f.path === 'm.gguf');
    assert.deepEqual([m.repo, m.size, m.sha256], ['ggml-org/M-GGUF', 11, sha('d')]);
  }
  assert.ok(fixed.text.includes('"temp": 1.0'), 'numbers keep their spelling');
  assert.ok(!/[^\r]\n/.test(fixed.text), 'CRLF line endings are kept');
  assert.deepEqual(results.filter(needsPerson).map((r) => `${r.recipe}:${r.role}`), ['a:draft']);
});

test('an untrusted publisher\'s re-upload is reported, not followed', async () => {
  const catalog = JSON.parse(catalogText);
  const results = await checkCatalog(catalog, { fetchImpl: fakeHub({
    'ggml-org/M-GGUF-old': [['m.gguf', 10, sha('a')], ['d.gguf', 5, sha('b')]],
    'someone/X-GGUF': [['x.gguf', 8, sha('e')]],
  }) });
  const x = results.find((r) => r.path === 'x.gguf');
  assert.equal(x.state, 'changed');
  const fixed = applyFixes(catalogText, catalog, results);
  assert.equal(fixed.changed, 0);
  assert.equal(fixed.text, catalogText);
  assert.deepEqual(results.filter(needsPerson).map((r) => r.path), ['x.gguf']);
});

test('a file block in another key order is still pinned, keeping CRLF', async () => {
  const text = `{\r\n  "updatedAt": "2026-12-01T00:00:00Z",\r\n  "trustedPublishers": [\r\n    "ggml-org"\r\n  ],\r\n  "recipes": [\r\n    {\r\n      "id": "a",\r\n      "files": [\r\n        {\r\n          "sha256": "${sha('a')}",\r\n          "size": 10,\r\n          "saveAs": "m.gguf",\r\n          "path": "m.gguf",\r\n          "repo": "ggml-org/M-GGUF-old",\r\n          "role": "model"\r\n        }\r\n      ]\r\n    }\r\n  ]\r\n}\r\n`;
  const catalog = JSON.parse(text);
  const results = await checkCatalog(catalog, { fetchImpl: fakeHub({
    'ggml-org/M-GGUF-old': 401,
    'ggml-org/M-GGUF': [['m.gguf', 11, sha('d')]],
  }) });
  assert.equal(results[0].state, 'moved');
  const fixed = applyFixes(text, catalog, results, new Date('2026-12-12T01:02:03.456Z'));
  assert.equal(fixed.changed, 1);
  const doc = JSON.parse(fixed.text);
  assert.deepEqual([doc.recipes[0].files[0].repo, doc.recipes[0].files[0].size], ['ggml-org/M-GGUF', 11]);
  assert.equal(doc.updatedAt, '2026-12-12T01:02:03Z');
  assert.ok(!/[^\r]\n/.test(fixed.text), 'CRLF line endings are kept');
});

test('Hugging Face trouble is not mistaken for a missing file', async () => {
  const catalog = JSON.parse(catalogText);
  const results = await checkCatalog(catalog, { fetchImpl: fakeHub({ 'ggml-org/M-GGUF-old': 503, 'someone/X-GGUF': 429 }) });
  assert.ok(results.every((r) => r.state === 'unreadable'));
  assert.equal(results.filter(needsPerson).length, 0);
});

test('only a plain owner/name reaches Hugging Face, and only its own next-page links are followed', async () => {
  const asked = [];
  const hub = async (url) => {
    asked.push(url);
    const links = { 'link': '<https://evil.example/api/models/a/b/tree/main?cursor=2>; rel="next"' };
    return { ok: true, status: 200, headers: new Map(Object.entries(links)), json: async () => [{ type: 'file', path: 'f.gguf', size: 1, lfs: { oid: sha('a') } }] };
  };
  for (const bad of ['a/b/../../c', '../a/b', 'a/b?x=1', 'a', 'https://evil.example/a/b', 'a/b#c']) {
    const r = await repoFiles(bad, hub);
    assert.equal(r.status, 0, bad);
    assert.match(r.error, /not a Hugging Face repo name/);
  }
  assert.equal(asked.length, 0);
  const ok = await repoFiles('ggml-org/M-GGUF-old', hub);
  assert.equal(ok.status, 200);
  assert.deepEqual(asked, ['https://huggingface.co/api/models/ggml-org/M-GGUF-old/tree/main?recursive=true']);
});

test('a thinking block names a real off method', () => {
  const good = { recipes: [
    { id: 'a', thinking: { toggle: true, efforts: ['low', 'high'], off: 'switch' } },
    { id: 'b', thinking: { toggle: true, off: 'budget' } },
    { id: 'c', thinking: { toggle: false } },
    { id: 'd' },
    { id: 'e', thinking: { toggle: true, off: 'switch', zeroLimit: false } },
  ] };
  assert.deepEqual(thinkingIssues(good), []);
  const bad = { recipes: [
    { id: 'a', thinking: { toggle: 'yes' } },
    { id: 'b', thinking: { toggle: true, efforts: [] } },
    { id: 'c', thinking: { toggle: true, efforts: ['low', 'low'] } },
    { id: 'd', thinking: { toggle: true, off: 'sometimes' } },
    { id: 'e', thinking: 'switchable' },
    { id: 'f', thinking: { toggle: true, zeroLimit: 'no' } },
  ] };
  const issues = thinkingIssues(bad);
  assert.equal(issues.length, 6);
  assert.ok(issues.every((i) => /recipe [a-f]: thinking/.test(i.error)));
  assert.ok(issues.some((i) => i.error.includes('thinking.off must be "switch" or "budget"')));
  assert.ok(issues.some((i) => i.error.includes('thinking.zeroLimit must be a boolean')));
});

test('a file moved inside its repo is followed', async () => {
  const catalog = JSON.parse(catalogText);
  const results = await checkCatalog(catalog, { fetchImpl: fakeHub({
    'ggml-org/M-GGUF-old': [['Q4/m.gguf', 10, sha('a')], ['d.gguf', 5, sha('b')]],
    'someone/X-GGUF': [['x.gguf', 7, sha('c')]],
  }) });
  const m = results.find((r) => r.recipe === 'a' && r.role === 'model');
  assert.equal(m.state, 'moved');
  assert.equal(m.fix.path, 'Q4/m.gguf');
});
