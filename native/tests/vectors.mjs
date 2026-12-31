// Runs the app's own TypeScript on many inputs and writes what it answered, for logic_test to compare.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const native = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(native, '..', 'app');
const out = path.resolve(process.argv[2] ?? path.join(native, '.build', 'vectors.json'));
const { build } = createRequire(path.join(app, 'package.json'))('esbuild');
const entry = ['src/lib/fit', 'src/lib/format', 'src/lib/models', 'src/lib/catalog', 'src/features/chat/protocol', 'src/features/chat/markdown', 'electron/features/chat/store',
  'electron/linkPolicy', 'electron/redact', 'electron/features/dashboard/logic', 'electron/features/palette/rank', 'electron/features/monitor/parse', 'src/lib/copilotModels', 'src/lib/modelSettings', 'electron/features/models/settings', 'electron/features/routing/logic'].map((f, i) => `export * as m${i} from ${JSON.stringify(path.join(app, f).replaceAll('\\', '/'))};`).join('\n');
const bundle = path.join(path.dirname(out), 'vectors-bundle.mjs');
fs.mkdirSync(path.dirname(out), { recursive: true });
await build({ stdin: { contents: entry, resolveDir: app, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'error', loader: { '.css': 'empty' } });
const { m0: fit, m1: format, m2: models, m3: catalog, m4: protocol, m5: markdown, m6: store, m7: links, m8: redact, m9: dash, m10: rank, m11: monitor, m12: copilot, m13: tune, m14: tuneMain, m15: routing } = await import(pathToFileURL(bundle).href);

const cases = [];
const add = (fn, input, answer) => cases.push({ fn, in: input, out: answer === undefined ? null : answer });
const each = (fn, inputs, f) => { for (const x of inputs) add(fn, x, f(x)); };

const recipes = JSON.parse(fs.readFileSync(path.join(native, '..', 'recipes', 'catalog.json'), 'utf8')).recipes;
const budgets = [[8188, 31.9], [40960, 68.4], [16384, 34], [49152, 137.2], [4096, 16], [24576, 25]];
for (const [mib, os] of budgets) {
  const b = fit.gpuBudget(`${mib} MiB`, os);
  add('budget', [mib, os], [b.dedicatedGB, b.sharedGB, b.usableGB, b.budgetGB]);
  for (const r of recipes) {
    const f = fit.recipeFit(r, b);
    add('fit', [mib, os, r.id], [f.status, f.context, f.needGB, fit.fitsThisPc(r, (id) => recipes.find((x) => x.id === id), b)]);
  }
}
for (const r of recipes) add('card', r.id, [models.speedOf(r).value ?? '', models.speedOf(r).label, models.tagsOf(r), models.monogramOf(r), models.isThinking(r)]);
each('speed', ['short chat 46-52 tok/s', 'x 46 – 52.5 tok/s', '12 TOK/S', 'no number', '', 'a 1 - 2 - 3 tok/s', '  code 5tok/s '], (h) => { const s = models.speedOf({ highlight: h }); return [s.value ?? '', s.label]; });
each('monogram', ['Qwen3.8-27B fast', 'Gemma', '(x) y', '.a .b', '', 'éa bc'], (title) => models.monogramOf({ title }));
each('gb', [0, 1e9, 19226568928, 123456789, 5.05e9], format.fmtGB);
each('bps', [0, 999, 1500, 999999, 1e6, 23456789], format.fmtSpeed);
each('eta', [null, 0, 59, 60, 61, 3599, 3600, 9999], format.fmtEta);

const marks = [{ version: 'v2' }, { version: 'v10' }, { updatedAt: '2026-12-26T10:00:00Z' }, { updatedAt: '2026-12-26T10:00:00+02:00' }, { updatedAt: '2026-12-25' }, { a: 1, b: [1, 2] }, { b: [1, 2], a: 1 }, { b: [2, 1], a: 1 }, {}];
const { isCatalogNewer } = await (async () => { const f = path.join(path.dirname(out), 'vectors-catalog.mjs'); await build({ entryPoints: [path.join(app, 'electron/catalog.ts')], bundle: true, format: 'esm', platform: 'node', outfile: f, logLevel: 'error' }); return import(pathToFileURL(f).href); })();
const good = structuredClone({ recipes: recipes.slice(0, 2) });
// Versions are plain dates or words here: Date.parse would read a bare "2" as a date, which no catalog uses.
for (const a of marks) for (const b of marks) add('newer', [{ ...a, ...good }, { ...b, ...good }], isCatalogNewer({ ...a, ...good }, { ...b, ...good }));
const broken = (f) => { const c = structuredClone(good); f(c.recipes[0], c); return c; };
each('catalog', [good, {}, { recipes: [] }, broken((r) => { r.id = ''; }), broken((r) => { r.files[0].sha256 = 'xyz'; }), broken((r) => { r.memoryGB = -1; }), broken((r) => { delete r.copilot; }), broken((r) => { r.fitGB = { 0: 3 }; }), broken((r, c) => { c.recipes[1].id = r.id; }), broken((r) => { r.files = []; })], (c) => catalog.validateCatalogShape(c).ok);

const urls = ['https://github.com/a/b', 'http://example.com', 'HTTPS://Example.COM/A?q=1#x', 'https://example.com:443/x', 'https://example.com:8443', 'http://localhost/', 'http://127.0.0.1:9930/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'https://user:pw@github.com/', 'https://github.com@evil.com/',
  'javascript:alert(1)', 'file:///c:/x', 'ftp://a.b/', 'https://a b.com', 'https://x.local/', 'https://x.localhost', 'https://intranet/', 'https://10.0.0.1/x', 'https://github.com\\@evil.com', 'https://github.com.evil.com/', 'https://www.huggingface.co/x', 'https://github.com:444/', 'http://github.com/', '', 'https://', 'https://example.com/a"b<c>', 'https://example.com/é', 'https://example.com?x=1', 'x'.repeat(3000), 'https://example.com/a\nb', 'ms-settings:', '//github.com/x'];
each('safeUrl', urls, (u) => links.safeHttpUrl(u) ?? '');
// A browser reads "\\" in an address as "/". The port refuses it instead (checked in logic_test).
each('external', urls.filter((u) => !u.includes('\\')), links.externalOpenAllowed);
each('redact', ['nothing here', 'Authorization: Bearer abcdefghijkl', 'token=abc rest', 'sk-abcdefgh12345 and hf_ABCDEFGHIJ', 'ghp_1234567', 'ghp_12345678', 'password : hunter2 ok', 'API-KEY=x', 'the secret is out', 'secret:', 'AKIAABCDEFGHIJK', 'github_pat_ab_cd_ef_gh', 'xsk-12345678', 'HF_TOKEN = hf_abcdefgh1 tail'], redact.redactSecrets);

for (const [id, mode, loaded, max] of [['a', 'swap', [['b', 'swap'], ['c', 'always']], 2], ['a', 'always', [['b', 'swap']], 2], ['a', 'always', [['b', 'swap'], ['c', 'always']], 2], ['a', 'swap', [['a', 'swap']], 1], ['a', 'swap', [], 1]])
  add('plan', { id, mode, loaded, max }, dash.planLoad({ targetId: id, targetMode: mode, loaded: loaded.map(([i, m]) => ({ id: i, mode: m })), modelsMax: max }).unloadFirst);

// Dashboard
for (const [mib, os] of budgets) { const b = fit.gpuBudget(`${mib} MiB`, os); for (const some of [recipes, recipes.slice(0, 9), recipes.filter((_, i) => i % 3 === 1), []]) { const t = dash.togetherCombo(some, b.budgetGB); add('together', [mib, os, some.map((r) => r.id)], [t.ids, t.totalGB]); } add('builders', [mib, os], fit.recommendBuilders(recipes, b).map((x) => [x.id, x.mode, x.score])); }
each('services', [{}, { cpu_models_loaded: { a: true, b: false, c: 1 }, npu: { ready: true, speech: { a: { loaded: true }, s: { loaded: true }, t: {} }, models: { embed: { e: { loaded_buckets: [128] }, f: { loaded_buckets: [] } }, bad: 3 } } }, { npu: null }], (h) => monitor.parseServicesHealth(h).loaded);
const log = 'x-fast failed to load\r\nmodel x: error one\n  name=x exited with status 1  \nnothing about X here\nx-fast error\ny.b ERROR\nyzb error\nabcx error\n' + 'x error ' + 'é'.repeat(400) + '\nlast x-fast: fine';
const metrics = ['', '# HELP\nllamacpp:predicted_tokens_seconds 41.26\n', 'llamacpp:predicted_tokens_seconds 0\nllamacpp:tokens_predicted_total 300\nllamacpp:tokens_predicted_seconds_total 7.5\n', 'llamacpp:tokens_predicted_total 0\nllamacpp:tokens_predicted_seconds_total 0', 'llamacpp:predicted_tokens_seconds{a="b"} 1.5e1\r\n', 'other 5\nllamacpp:predicted_tokens_seconds x'];
each('metrics', metrics, (t) => dash.analyticsFromModelMetrics(t).tokensPerSec);
// Deploy and settings per model
each('groups', [[], ['auto', 'claude-a', 'gpt-5', 'x', 'claude-b', 'claude-a', '', 'MAI-1', 'gpt'], ['z-1', 'grok-2']], (l) => copilot.groupCopilotModels(l).map((g) => [g.label, g.models]));
const tries = ['on', 'off', '', 'low', '-x', 'a'.repeat(21), 'Time is up.', 'a"b', 'x'.repeat(121), 0, -1, -2, 1, 1.5, 2, 2.01, 32, 1000, 1001, 1024, 262144, 262145, null, true];
for (const key of [...tune.USER_SETTING_KEYS, 'nope']) for (const v of tries) { const a = tune.validateUserSetting(key, v), b = tuneMain.validateSettingInput(key, v); if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`The page and the backend disagree on ${key}`); add('setting', [key, v], a.ok ? ['ok', a.value] : ['no', a.error]); }
add('settingList', null, tune.USER_SETTINGS.map((s) => [s.key, s.label, s.help, s.minBuild]));
// A model the catalog knows nothing about: what its own template says, also when that is nonsense.
const toggles = '{% if enable_thinking %}<think>{% endif %}';
each('template', [
  null, {}, [], 'x', { chat_template: 7 }, { chat_template: 'plain' }, { chat_template: toggles }, { chat_template: 'a <THINK> b' },
  { chat_template: 'message.reasoning_content' }, { chat_template: '/think' }, { chat_template: 'Reasoning_Effort' },
  { chat_template_caps: { supports_reasoning_content: true } }, { chat_template_caps: { reasoning_effort: 1 } }, { chat_template_caps: 'enable_thinking' },
  { reasoning_effort_levels: ['low', 'high', 'low', '', 5, 'a b', '-x', 'x'.repeat(20), 'x'.repeat(21), '\u00e9'] },
  { chat_template_caps: { reasoning_effort_levels: ['low', 'medium', 'high'], reasoning_effort_rejected: ['high'] } },
  { reasoning_effort_levels: ['max'], chat_template_caps: { reasoning_effort_levels: ['low', 'max'], reasoning_effort_rejected: ['low'] } },
  { reasoning_effort_levels: ['low'], reasoning_effort_rejected: true }, { reasoning_effort_levels: ['low'], chat_template_caps: { reasoning_effort_rejected: true } },
  { reasoning_effort_levels: ['low'], reasoning_effort_rejected: 'low' }, { reasoning_effort_levels: 'low' }, { reasoning_effort_rejected: true },
], (props) => { const t = tune.thinkingCapability({}, props); return [t.mode, t.efforts]; });
for (const r of recipes) { const t = tune.thinkingCapability(r, undefined); add('thinking', r.id, [t.mode, t.efforts, tune.thinkingZeroLimit(r.thinking)]); add('recommended', r.id, tune.USER_SETTING_KEYS.map((k) => tune.recommendedLabel(r.preset, k))); for (const [mib, os] of budgets) add('contexts', [mib, os, r.id], tune.contextOptions(r, fit.gpuBudget(`${mib} MiB`, os).budgetGB)); }
each('build', ['1.1.0-dev (build 12974, commit 72a780e)', 'BUILD  7', 'build x', 'rebuild 5', '', 'b12974-72a'], (v) => tuneMain.parseEngineBuild(v) ?? -1);

each('title', ['  hello \n world ', '', 'x'.repeat(60), 'word '.repeat(20), 'é'.repeat(49), 'a\u00a0\u2003b'], (t) => protocol.titleFromMessage(t, false));
const T = (o) => ({ predictedPerSecond: null, promptPerSecond: null, predictedTokens: null, promptTokens: null, draftN: null, draftAccepted: null, cachedTokens: null, ...o });
const timings = [T({}), T({ predictedPerSecond: 46.04, promptPerSecond: 1234, predictedTokens: 10, promptTokens: 13, cachedTokens: 900 }), T({ draftN: 40, draftAccepted: 31, predictedPerSecond: 99.96 }), T({ cachedTokens: 0 }), T({ predictedTokens: 3 }), T({ draftN: 4 })];
each('hud', timings, (t) => { const h = protocol.hudText(Object.values(t).every((v) => v === null) ? null : t); return [h.generation, h.prompt, h.tokens, h.drafts ?? '', h.cache ?? '', h.empty]; });
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const png = { mediaType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' };
const message = (n, role, o = {}) => ({ id: id(n), role, content: `text ${n}`, reasoning: '', image: null, timings: null, finish: null, stopped: false, error: null, createdAt: '2026-12-01T00:00:00.000Z', ...o });
const chat = (o = {}) => ({ version: 1, id: id(1), title: 'A chat', modelId: 'm-1', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', settings: { systemPrompt: ' Be brief. ', temperature: 0.7, maxTokens: 512 },
  messages: [message(2, 'user', { image: png }), message(3, 'assistant', { reasoning: 'hm\nline "two"', timings: timings[1], finish: 'stop' }), message(4, 'user', { content: 'ünï 😀\ttab' }), message(5, 'assistant', { content: '', error: 'token=abc failed', stopped: true, timings: timings[2] })], ...o });
const chats = [chat(), chat({ title: '  a\r\nb  ', modelId: '  ' }), chat({ title: 'y'.repeat(200) }), chat({ id: '../x' }), chat({ version: 2 }), chat({ version: undefined }), chat({ messages: 'no' }), chat({ messages: [message('x', 'user')] }), chat({ messages: [message(2, 'system')] }), chat({ settings: null }), chat({ settings: { systemPrompt: 3, temperature: 'x', maxTokens: 1.5 } }),
  chat({ messages: [message(2, 'user', { image: { mediaType: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,AA' } }), message(3, 'user', { image: { mediaType: 'image/png', dataUrl: 'http://x/y.png' } }), message(4, 'assistant', { timings: { predictedTokens: 'x' } })] }), chat({ title: 7, messages: [] }), null, []];
each('chat', chats.map((c) => c === null ? null : JSON.parse(JSON.stringify(c))), (c) => { const n = store.normalizeChat(c); return n ? `${JSON.stringify(n, null, 2)}\n` : ''; });
for (const c of chats.slice(0, 3)) { const n = store.normalizeChat(c); add('export', n, store.exportChatMarkdown(n)); add('body', n, protocol.buildCompletionBody({ model: 'm', settings: n.settings, messages: n.messages })); }
each('exportName', ['a/b:c', '', '  x  ', 'z'.repeat(100), 'tab\tname'], store.exportFileName);
const preset = (temp, max) => ({ preset: { ...(temp === null ? {} : { temp }), ...(max === null ? {} : { 'max-tokens': max }) } });
for (const now of [[0.6, null], [0.9, 100], [null, null]]) for (const prev of [[0.6, null], [null, 100]]) for (const next of [[1, null], [null, 5]]) { const s = protocol.nextSettingsForModel({ systemPrompt: 'p', temperature: now[0], maxTokens: now[1] }, preset(...prev), preset(...next)); add('nextSettings', [now, prev, next], [s.temperature, s.maxTokens]); }

const texts = ['', 'plain', 'a\nb\n\nc', '# One\n## Two ##\n####### seven\n#none\n# ###', '**bold** and *em* and `code` and **a *b* c**', '* not closed ** here `x', '- a\n- b\n* c\n1. x\n2. y\n- z', '> q1\n> q2\n>q3\nafter', '```js\nconst a = 1;\n```\ntail', '```\nopen fence\n\nstill', '~~~py\nx\n```\n~~~', '````md\n```\n````', '| a | b |\n|---|:-:|\n| 1 | **2** |\n| 3 |\n\nend', 'a | b\nno table', '---\n***\n_ _ _\n--', '[ok](https://example.com/x) [no](javascript:1) [lo](http://localhost/x) [w](https://a.b/c d)', '   - three\n    - four', 'text\n- list\ntext', 'x\r\ny\rz', '1.no\n1. yes', '``` a`b\nx', '**', '****', '*a**b*', 'é **ü** 😀', '> \n> x', '-   \nx', '| a |\n| - |', '[a](https://github.com/x?y=1&z=(2))'];
const kids = (l) => l.map((x) => x.type === 'link' ? ['link', x.text, x.href] : x.inlines ? [x.type, kids(x.inlines)] : [x.type, x.text]);
each('markdown', texts, (t) => markdown.parseMarkdown(t).map((b) => b.type === 'heading' ? ['heading', b.level, kids(b.inlines)] : b.type === 'list' ? ['list', b.ordered, b.items.map(kids)] : b.type === 'code' ? ['code', b.language, b.code] : b.type === 'table' ? ['table', [b.header, ...b.rows].map((r) => r.map(kids))] : b.type === 'hr' ? ['hr'] : [b.type, kids(b.inlines)]));
for (const [lang, code] of [['js', 'const a = "x\\"y"; // hi\nlet b1 = 1.5 /* z\n */ + `t\n`'], ['python', "def f(x): # c\n  return None or 'a'\n"], ['html', '<!-- c --><a href="x">1</a>'], ['', 'if x1 2x 3'], ['json', '{"a": 1}'], ['PS1', 'param($x) # y'], ['js', '"open\nnext'], ['ts', 'interface A { readonly b: 1 }'], ['js', '/* open'], ['sh', 'echo "a\\']])
  add('highlight', [lang, code], markdown.highlight(code, lang).map((t) => [t.kind, t.text]));
const items = [['home', 'Home', 'Workspace'], ['models', 'Models', 'Workspace'], ['x', 'Start the router', 'Start the local model router'], ['y', 'Open Copilot', 'Open the app']].map(([i, title, hint]) => ({ id: i, title, hint, kind: 'feature' }));
each('palette', ['', 'mo', 'router', 'start rou', 'hm', 'zzz', '  Open  ', 'o'], (q) => rank.rankPalette(q, items).map((i) => i.id));

// The Router page's rules. The providers must be the ones the Python server knows, at the same addresses.
const server = fs.readFileSync(path.join(native, '..', 'scripts', 'auto_outside.py'), 'utf8');
const known = [...server.matchAll(/^ {4}"([a-z-]+)": Kind\("([^"]+)", "([^"]+)"(.*)\),$/gm)].map(([, id, title, base, rest]) => [id, title, base, !rest.includes('key=False')]);
add('providers', '', known);
add('providers', '', routing.KNOWN_PROVIDERS.map((p) => [p.id, p.title, p.base, p.key]));
const hosts = ['https://openrouter.ai/api/v1', 'http://openrouter.ai/api/v1', 'http://127.0.0.1:11434/v1', 'http://localhost:1/v1', 'http://192.168.1.4:8000/v1', 'http://10.0.0.7/v1', 'http://172.16.0.1/v1', 'http://172.32.0.1/v1', 'http://169.254.1.1/v1', 'http://nas.local/v1', 'https://user:pw@openai.com/v1', 'https://a.b/v1?key=1', 'https://a.b/v1#x', 'ftp://a.b/', 'javascript:1', '', 'openai.com', 'https://', 'https://a b/v1', 'http://127.0.0.1.evil.com/v1', 'http://192.168.1.4.evil.com/v1'];
for (const plain of [false, true]) each('address', hosts.map((h) => [h, plain]), ([h, p]) => routing.addressProblem(h, p) ?? '');
const ready = [{}, null, [], 'x', routing.DEFAULT_READY, { mode: 'auto', most: 3, leaveGB: 8, preload: false }, { mode: 'pick', most: 1, leaveGB: null, preload: true }, { mode: 'all', most: 3, leaveGB: null, preload: true }, { mode: 'auto', most: 0, leaveGB: null, preload: true }, { mode: 'auto', most: 2.5, leaveGB: null, preload: true }, { mode: 'auto', most: 99, leaveGB: null, preload: true }, { mode: 'auto', most: 3, leaveGB: 1, preload: true }, { mode: 'auto', most: 3, leaveGB: 'x', preload: true }, { mode: 'auto', most: 3, leaveGB: 1e9, preload: true }];
each('checkReady', ready, routing.checkReady);
each('readReady', ['', '{', 'null', '[]', ...ready.map((r) => JSON.stringify(r))], routing.readReady);
each('advised', [0, 8, 16, 31.9, 36, 48, 64, 68.7, 72, 128, 512], routing.advisedLeaveGB);
fs.writeFileSync(out, JSON.stringify({ recipes, items, cases }));
console.log(`vectors.json: ${cases.length} cases`);
