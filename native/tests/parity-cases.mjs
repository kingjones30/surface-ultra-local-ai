// What parity.mjs asks both sides. `meant`: parts of the answer that differ on purpose, with the reason beside it.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { routing } from './parity-routing.mjs';

// A Word file as far as a reader of its text is concerned: a zip with one part, not compressed.
function word(body) {
  const name = Buffer.from('word/document.xml');
  const data = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:body>${body}</w:body></w:document>`);
  const types = Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  const links = Buffer.from('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" '
    + 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const parts = [], list = [];
  let at = 0;
  for (const [n, d] of [[Buffer.from('[Content_Types].xml'), types], [Buffer.from('_rels/.rels'), links], [name, data]]) {
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt32LE(zlib.crc32(d), 10);
    common.writeUInt32LE(d.length, 14);
    common.writeUInt32LE(d.length, 18);
    common.writeUInt16LE(n.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    parts.push(Buffer.from('PK\x03\x04'), common, n, d);
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, place, n);
    at += 30 + n.length + d.length;
  }
  const end = Buffer.alloc(18);
  end.writeUInt16LE(3, 4);
  end.writeUInt16LE(3, 6);
  end.writeUInt32LE(Buffer.concat(list).length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, ...list, Buffer.from('PK\x05\x06'), end]);
}

// ---- documents: a collection both sides find there, files of every kind but PDF, and what is asked about them
function documents() {
  const folder = (root) => path.join(root, 'local', root.endsWith('core') ? 'Super Ultra' : 'Super Ultra Native', 'docs');
  const at = '2026-01-02T03:04:05.000Z';
  const long = Array.from({ length: 400 }, (_, i) => `Sentence ${i} tells that panda ${i % 7} ate ${i * 3} grams of bamboo.${i % 9 ? ' ' : '\n\n'}`).join('');
  const p = (inner) => `<w:p>${inner}</w:p>`, t = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const files = {
    'notes.txt': 'First line\r\nsecond line with \u00e4\u00f6\u00fc and \u7af9.\n\n\n\nAfter a gap.   Many    blanks.\tA tab.',
    'long.txt': long,
    'broken.txt': Buffer.from([0x41, 0xff, 0x42, 0xe2, 0x82, 0x43, 0xf0, 0x9f, 0x90, 0xbc, 0xc0, 0x80, 0x44]),
    'bom.txt': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('After the mark')]),
    'empty.txt': '', 'blank.md': ' \n\t\n ',
    'read.md': '# Title\n\nSome *words* and `code`.\n\n- one\n- two\n\n```\nlet x = 1;\n```\n',
    'page.html': '<!doctype html><html><head><title>T &amp; t</title><style>p{color:red}</style><script>if (a<b) x("</p>")</script></head><body>'
      + '<h1>Head</h1><p>One &lt;two&gt; &#8364; &#x7af9; &nbsp;three<br>four</p><!-- hidden --><ul><li>a</li><li>b</li></ul><table><tr><td>c</td><td>d</td></tr></table></body></html>',
    'letter.docx': word(p(t('Dear &amp; kind') + t(' reader')) + p('<w:r><w:t>Tab</w:t><w:tab/><w:t>after</w:t><w:br/><w:t>next</w:t></w:r>') + p('')
      + p(`<w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:ins>${t('added')}</w:ins>`)
      + `<w:tbl><w:tr><w:tc>${p(t('cell 1'))}</w:tc><w:tc>${p(t('cell 2'))}</w:tc></w:tr></w:tbl>${p(t('End.'))}`),
    'damaged.docx': 'PK not a zip', 'picture.png': 'x',
  };
  const prepare = (root) => {
    fs.mkdirSync(path.join(folder(root), 'parity'), { recursive: true });
    fs.writeFileSync(path.join(folder(root), 'parity', 'chunks.json'),
      JSON.stringify({ id: 'parity', name: 'Prepared', createdAt: at, updatedAt: at, dim: null, files: [], chunks: [] }));
    fs.mkdirSync(path.join(folder(root), 'other'), { recursive: true });
    fs.writeFileSync(path.join(folder(root), 'other', 'chunks.json'), '{ not json');
    fs.mkdirSync(path.join(root, 'files'), { recursive: true });
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(root, 'files', name), data);
  };
  // Left out: names that are made up anew each time, and times. Meant: a line break in a Word paragraph separates words
  // (the original glues them together), and a damaged file is called that.
  const same = (value) => JSON.parse(JSON.stringify(value, (k, v) => (k === 'text' ? v.replace('after\nnext', 'afternext') : /^(id|fileId|chunkId|createdAt|updatedAt|indexedAt|addedAt|seconds)$/.test(k) && v !== 'parity' ? undefined : v)).replace(/Can't find end of central directory[^"]*/g, 'The Word file is damaged.'));
  const look = (a) => ('value' in a ? { value: same(a.value) } : a);
  const add = (name) => ({ call: 'docs:add', args: (root) => ['parity', [{ name, path: path.join(root, 'files', name) }]], name: `docs:add ${name}`, look });
  const ask = (question, id = 'parity') => ({ call: 'docs:ask', args: [id, question], look });
  return [
    { call: 'docs:list' }, { call: 'docs:info' },
    { call: 'docs:list', before: prepare }, { call: 'docs:create', args: ['  My notes '], look }, { call: 'docs:create', args: [' '] }, { call: 'docs:create', args: [7], look },
    { call: 'docs:create', args: [null] }, { call: 'docs:rename', args: ['parity', ' Renamed '], look }, { call: 'docs:rename', args: ['parity', ''] },
    { call: 'docs:rename', args: ['../x', 'n'] }, { call: 'docs:rename', args: ['nobody', 'n'] },
    ...Object.keys(files).map(add), add('missing.txt'),
    { call: 'docs:list', look, name: 'docs:list after adding' },
    { call: 'docs:info', name: 'passages on disk',
      look: (_a, root) => same(JSON.parse(fs.readFileSync(path.join(folder(root), 'parity', 'chunks.json'), 'utf8')).chunks) },
    ask('How much bamboo did panda 3 eat?'), ask('kind reader'), ask('sentence 399'), ask(''), ask(null), ask('x', 'nobody'), ask('x', '..'),
    { call: 'docs:reindex', args: ['parity', 'nothing'] }, { call: 'docs:reindex', args: ['nobody', 'x'] },
    { call: 'docs:delete', args: ['..'] }, { call: 'docs:delete', args: ['nobody'] }, { call: 'docs:delete', args: ['parity'] }, { call: 'docs:delete', args: ['parity'] },
    { call: 'docs:list', look, name: 'docs:list at the end' },
  ];
}

export function cases({ port, ids, engineDir }) {
  const settings = (root, change = {}) => [{
    modelsDir: path.join(root, 'models'), engineDir: engineDir || path.join(root, 'engine'), routerPort: port, theme: 'dark', updateChannel: 'stable',
    lastUpdateCheckAt: null, copilotConnected: false, modelModes: {}, keepInTray: true, ...change,
  }];
  const save = (change, name, meant) => ({ call: 'settings:save', args: (root) => settings(root, change), name: `settings:save ${name ?? JSON.stringify(change)}`, meant });
  const set = (key, value, more = {}) => ({ call: 'models:set-setting', args: [ids[0], {}, key, value, {}], name: `set ${key}=${JSON.stringify(value)}`, ...more });
  const overrides = (text) => (_root, repo) => {
    fs.mkdirSync(path.join(repo, 'config'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'config', 'overrides.json'), text);
  };
  return [
    { call: 'settings:get' },
    { ...save({}, 'first'), setup: true, before: (root) => { for (const d of ['models', 'engine']) fs.mkdirSync(path.join(root, d), { recursive: true }); } },
    { call: 'settings:get' },
    save({ routerPort: 80 }), save({ routerPort: 70000 }), save({ routerPort: 'x' }), save({ routerPort: 9930.5 }), save({ theme: 'pink' }),
    save({ updateChannel: 'beta' }), save({ modelsDir: '' }), save({ modelsDir: 'models' }, undefined, ['value', 'error']) /* a folder without a drive depends on where the app was started: refused */, save({ modelsDir: 'C:\\Windows\\System32' }),
    save({ modelsDir: '\\\\server\\share' }), save({ modelsDir: '\\\\?\\C:\\x' }), save({ modelsDir: 'C:\\a\\..\\b' }), save({ modelsDir: 'C:\\con' }),
    save({ modelsDir: 'C:\\x:stream' }), save({ modelsDir: 'C:\\' }), save({ engineDir: 7 }), save({ modelModes: { [ids[0]]: 'always', bad: 'x' } }),
    save({ modelModes: { [ids[0]]: 'iced' } }), save({ modelModes: [] }), save({ lastUpdateCheckAt: 'yesterday' }), save({ extra: 1 }),
    { call: 'settings:save', args: ['text'] }, { call: 'settings:save', args: [null] },
    { ...save({}, 'back'), setup: true }, { call: 'settings:get' },
    { call: 'catalog' }, { call: 'catalog:meta' },
    { call: 'engine:status' },
    { call: 'models:state', meant: ['value.freeBytes'] /* the drive is in use meanwhile */ },
    { call: 'router:status' },
    { call: 'system', meant: ['value.freeMemGB', 'value.freeBytes'] },
    // winget cannot run in here. The core says so (null); the original took it for "not installed".
    { call: 'winget:status', look: (a) => a.value.map((p) => ({ ...p, installed: p.installed === true })) },
    { call: 'startup:status' }, { call: 'startup:last' }, { call: 'copilot:status' },
    { call: 'updates:get', meant: ['value.signed' /* unknown until the first check, not "no" */, 'value.privateEdition' /* not in every Electron app */] },
    { call: 'models:download', args: ['no-such-recipe'] }, { call: 'models:pause', args: ['a', 'b'], meant: ['value'] /* says that there was nothing to pause */ },
    { call: 'models:cancel', args: [ids[0], 'x.gguf'], meant: ['value'] },
    { call: 'models:delete', args: ['no-such-recipe'] }, { call: 'models:delete', args: ['../../x'] },
    { call: 'models:get-settings', args: [ids[0]] }, { call: 'models:get-settings', args: ['../x'] }, { call: 'models:get-settings', args: [7] },
    { call: 'models:thinking-props', args: [ids[0]] }, { call: 'models:thinking-props', args: ['../x'] },
    { call: 'models:try-settings', args: [ids[0]], meant: ['value.seconds'] },
    set('ctx-size', 8192), set('ctx-size', 8192), { call: 'models:get-settings', args: [ids[0]] },
    set('ctx-size', 'a lot'), set('ctx-size', -5), set('no-such', 1), set('reasoning', 'off'), set('reasoning-budget', 5), set('temp', 0.7), set('temp', 99),
    set('ctx-size', null), set('', null), { call: 'models:get-settings', args: [ids[0]] },
    { call: 'models:get-settings', args: [ids[0]], before: overrides('{ not json'), name: 'overrides damaged' }, set('ctx-size', 8192),
    { call: 'models:get-settings', args: [ids[0]], before: overrides('[1]'), name: 'overrides a list' },
    { call: 'models:get-settings', args: [ids[0]], before: overrides(`{"${ids[0]}": 5}`), name: 'overrides entry a number' },
    { call: 'models:get-settings', args: [ids[0]], before: overrides(''), name: 'overrides empty' },
    { call: 'script:run', args: ['Evil.ps1', []] }, { call: 'script:run', args: ['..\\Start-Local-Models.ps1', []] },
    { call: 'script:run', args: ['Start-Local-Models.ps1', ['-Evil']] }, { call: 'script:run', args: ['Add-Copilot-Provider.ps1', ['-ModelId', 'a;b']] },
    { call: 'script:run', args: ['Start-Local-Models.ps1', []] }, { call: 'script:run', args: ['Start-AI-Services.ps1', []] },
    // Never "add-copilot" with a model: it would close the Copilot app of whoever runs this.
    ...[['start-router', []], ['start-services', []], ['add-copilot', []], ['add-copilot', ['no-such']], ['redownload', []],
      ['redownload', ['no-such', 5]], ['format-disk', []], [null, null]].map(([action, recipeIds]) => ({
      call: 'doctor:fix', args: (root) => (root.endsWith('core') ? [action, recipeIds] : [{ action, recipeIds }]), name: `doctor:fix ${action} ${recipeIds}` })),
    { call: 'winget:install', args: ['Evil.App'] },
    ...documents(),
    ...routing(port),
  ];
}
