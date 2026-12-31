// What parity.mjs asks both sides about the Router page: settings good and damaged, a played Auto server, played keys.
import fs from 'node:fs';
import path from 'node:path';

export const PLAYED_KEYS = `import json, sys
given = sys.stdin.read() if sys.argv[1] == "key-set" else ""
if sys.argv[1] == "keys":
    print(json.dumps({p: ("https://openrouter.ai" if p == "openrouter" else None) for p in sys.argv[2:]}))
elif sys.argv[1] == "models" and sys.argv[2] == "openai":
    print(json.dumps({"ok": True, "models": [{"id": "a/b", "context": 128000, "vision": True, "in": 0.5, "out": None}, {"id": "ü"}]}))
elif sys.argv[1] == "models" and sys.argv[2] == "broken":
    print("not json")
elif sys.argv[1] == "models":
    print(json.dumps({"ok": False, "error": "It refused the key."}))
else:
    print(json.dumps({"ok": False, "error": repr((sys.argv[1:], given))}))
`;

const long = 'x'.repeat(5000);
// Only the server of an edition (core/edition.h) names a second engine, and only that edition's Electron app reads it.
const native = path.resolve(import.meta.dirname, '..');
const edition = fs.readdirSync(native).some((d) => fs.existsSync(path.join(native, d, 'edition.cmake')));
const second = edition ? 'Second' : '';
const decision = (more) => ({ at: '2026-12-31T10:05:00Z', kind: 'reasoning', model: 'some/model', loads: false, reason: 'it fits', ...more });
const answers = {
  ready: {
    freeGB: 21.44, leaveGB: 11.4, advisedGB: 11.4, low: false, second,
    models: [{ id: 'a', gb: 9.6, busy: true, pinned: true, engine: '' }, { id: 'b', gb: 'x', engine: second }, 5, null, { id: long }],
    events: [{ at: 'now', what: 'unloaded', model: 'c', why: long }, 7, ...Array.from({ length: 9 }, (_, i) => ({ at: String(i) }))],
  },
  decisions: { decisions: [decision({ where: 'outside', usd: 0.0042, tokens: [9561, 220, 9546] }), decision({ where: 'outside', usd: 'x', tokens: 'y' }),
    decision({ stays: 'images may not go out', loads: true }), 'no', null, ...Array.from({ length: 12 }, (_, i) => decision({ model: `m${i}`, reason: long }))] },
};
/** The Auto model's server, played. */
export function auto(route, body) {
  if (answers[route]) return { status: 200, body: answers[route] };
  if (route !== 'explain') return { status: 404, body: { error: 'no' } };
  const question = JSON.parse(body).messages[0].content;
  if (question.includes('refuse')) return { status: 400, body: { error: { message: 'No model fits.' } } };
  if (question.includes('break')) return { status: 500, body: 'no' };
  return { status: 200, body: { model: 'a', where: 'here', why: `it can: ${question}`, mostUSD: 0.12, stays: null } };
}

export function routing(port) {
  const file = (name, text) => async (_, repo) => {
    const to = path.join(repo, 'config', name);
    if (text === null) return fs.rmSync(to, { force: true });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, typeof text === 'string' ? text : JSON.stringify(text));
  };
  const get = (name, text, what) => ({ call: 'routing:get', before: file(name, text), name: `routing:get ${name} ${what ?? JSON.stringify(text)?.slice(0, 60)}` });
  // What is on the disk after a save, not only what the call says.
  const saved = (call, name, value) => ({ call, args: [value], name: `${call} ${JSON.stringify(value)?.slice(0, 80)}`, look: (a, root) => {
    const at = [path.join(root, 'repo', 'config', name), path.join(root, 'config', name)].find((f) => fs.existsSync(f));
    // Without an engine on this PC the original does not run the script that writes the presets. The core does.
    const taken = a.value?.error?.startsWith('It is saved, but') ? { value: { ok: true } } : a;
    return { a: taken, file: at ? JSON.parse(fs.readFileSync(at, 'utf8')) : null };
  } });
  const ready = { mode: 'auto', most: 3, leaveGB: null, preload: true };
  const model = { id: 'openai/gpt', context: 128000, vision: true, in: 1.25, out: 10 };
  const provider = { base: 'https://openrouter.ai/api/v1', allowPlain: false, onThisPC: false, models: [model] };
  const rules = { wish: 'Only maths', kinds: ['reasoning'], whenLocalCannot: false, never: ['Falcon', ' two words '], images: false, checkSecrets: true, noTraining: true,
    dayUSD: 1, monthUSD: 10, dayRequests: 50, maxReply: 8192 };
  const outside = { on: true, providers: { openrouter: provider }, rules };
  const withRules = (r) => ({ ...outside, rules: { ...rules, ...r } });
  const withProvider = (id, p) => ({ ...outside, providers: { [id]: { ...provider, ...p } } });
  const today = new Date();
  const month = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const day = `${month}-${String(today.getDate()).padStart(2, '0')}`;
  const models = (id, base, plain = false) => ({ call: 'routing:models', args: [id, base, plain] });
  const key = (...args) => ({ call: 'routing:key-set', args });
  return [
    { call: 'routing:get', name: 'routing:get at the first start, no server', before: file('settings.json', { AutoModelPort: 1 }) },
    { call: 'routing:explain', args: ['no server'] }, { call: 'copilot:auto-status' },
    { call: 'routing:live', name: 'routing:live with a server', before: file('settings.json', { AutoModelPort: port }) },
    get('settings.json', { AutoModelPort: String(port) }, 'port as text'),
    { call: 'copilot:auto-status', before: file('auto-model.json', { enabled: true }) }, get('auto-model.json', { enabled: true }), get('auto-model.json', '{ no'),
    { call: 'copilot:auto-status' }, { call: 'copilot:auto-set', args: ['yes'] }, { call: 'copilot:auto-set' },
    // The settings for models kept ready.
    ...[ready, { ...ready, mode: 'pick' }, { ...ready, mode: 'one', leaveGB: 8 }, { ...ready, most: 8, leaveGB: 4 }, { ...ready, leaveGB: 11.44 }].map((v) => saved('routing:save-ready', 'ready-models.json', v)),
    ...[null, 5, [], {}, { ...ready, mode: 'all' }, { ...ready, most: 1 }, { ...ready, most: 9 }, { ...ready, most: 2.5 }, { ...ready, most: '3' }, { ...ready, leaveGB: 1 }, { ...ready, leaveGB: '8' },
      { ...ready, leaveGB: 5000 }, { ...ready, preload: 'yes' }, { ...ready, more: 1 }].map((v) => saved('routing:save-ready', 'ready-models.json', v)),
    ...['{ no', '[]', '5', '', { mode: 'auto' }, { mode: 'auto', most: 40, leaveGB: -1 }, { mode: 5 }, null].map((v) => get('ready-models.json', v)),
    // Outside models.
    ...[outside, { ...outside, on: false }, withRules({ kinds: [] }), withRules({ never: [] }), withRules({ never: [' ', 'a', 'a'] }), withRules({ dayUSD: 0.5, monthUSD: 0.5 }), withRules({ wish: '  ü  ' }),
      withProvider('ollama', { base: 'http://127.0.0.1:11434/v1' }), withProvider('my-box', { base: 'http://192.168.0.9:8000/v1', allowPlain: true }), withProvider('my-pc', { base: 'http://localhost:1234/v1', onThisPC: true }),
      withProvider('openrouter', { models: [{ id: 'a' }] }), withProvider('openrouter', { models: [] }), { ...outside, providers: {} }].map((v) => saved('routing:save-outside', 'outside.json', v)),
    ...[null, 5, [], {}, { ...outside, on: 'yes' }, { ...outside, providers: [] }, { ...outside, providers: { 'no name': provider } }, { ...outside, providers: { x: null } }, { ...outside, rules: null },
      withRules({ kinds: ['magic'] }), withRules({ kinds: 'coding' }), withRules({ wish: long }), withRules({ wish: 5 }), withRules({ never: ['x'.repeat(500)] }), withRules({ never: 'x' }), withRules({ never: Array(500).fill('abc') }),
      withRules({ dayUSD: -1 }), withRules({ dayUSD: 'x' }), withRules({ dayUSD: 99999 }), withRules({ dayRequests: 1.5 }), withRules({ dayRequests: 0 }), withRules({ maxReply: 1 }), withRules({ maxReply: 1e9 }), withRules({ images: 1 }),
      withProvider('openrouter', { base: 'http://openrouter.ai/v1' }), withProvider('openrouter', { base: 'https://evil.example/v1' }), withProvider('my-box', { base: 'http://192.168.0.9:8000/v1' }),
      withProvider('my-box', { base: 'http://8.8.8.8/v1', allowPlain: true }), withProvider('my-box', { base: 'https://u:p@x.example/v1' }), withProvider('my-box', { base: 'https://x.example/v1?a=1' }), withProvider('my-box', { base: 'ftp://x' }),
      withProvider('my-box', { base: 'x' }), withProvider('my-box', { base: 'https://x.example/v1', onThisPC: true }), withProvider('my-box', { base: 'https://127.0.0.1.evil.example/v1', onThisPC: true }), withProvider('openrouter', { models: [model, model] }),
      withProvider('openrouter', { models: [{ id: '' }] }), withProvider('openrouter', { models: [{ ...model, in: -1 }] }), withProvider('openrouter', { models: [{ ...model, id: long }] }), withProvider('openrouter', { models: 'x' }),
      withProvider('openrouter', { models: [{ ...model, id: 'a\nb' }] })].map((v) => saved('routing:save-outside', 'outside.json', v)),
    get('outside.json', outside, 'good'), ...['{ no', '[]', '5', '', { on: true }, { ...outside, rules: { ...rules, dayUSD: 'x' } }, { ...outside, providers: { openrouter: provider, bad: 5 } }, null].map((v) => get('outside.json', v)),
    // What was spent.
    ...[{ day, month, dayUSD: 0.4, monthUSD: 3.2, dayRequests: 7 }, { day: '2020-01-01', month, dayUSD: 0.4, monthUSD: 3.2, dayRequests: 7 }, { day: '2020-01-01', month: '2020-01', dayUSD: 1, monthUSD: 2, dayRequests: 3 },
      { day, month, dayUSD: 'x' }, '{ no', '', null].map((v) => get('outside-spent.json', v)),
    // Keys: what reaches the script, and by which way.
    key('openrouter', 'https://openrouter.ai/api/v1', false, 'test-only-ü'), key('my-box', 'http://192.168.0.9:8000/v1', true, 'test-only'), key('my-box', 'http://192.168.0.9:8000/v1', false, 'test-only'),
    key('openrouter', 'http://openrouter.ai/api/v1', true, 'test-only'), key('../x', 'https://openrouter.ai/api/v1', false, 'test-only'), key('openrouter', '', false, 'test-only'), { ...key('openrouter', 'https://openrouter.ai/api/v1', false, ''), meant: ['value.error'] /* refused before the script */ },
    key('openrouter', 'https://openrouter.ai/api/v1', false, long), key(), key(5, 5, 5, 5),
    { call: 'routing:key-delete', args: ['openrouter'] }, { call: 'routing:key-delete', args: ['--x'] }, { call: 'routing:key-delete' },
    models('openai', 'https://api.openai.com/v1'), models('broken', 'https://x.example/v1'), models('deepseek', 'https://api.deepseek.com/v1'), models('my-box', 'http://192.168.0.9/v1', true), models('my-box', 'http://192.168.0.9/v1'),
    models('no name', 'https://x.example/v1'), models('openai', ''), { call: 'routing:models' },
    ...['What is 2+2?', 'please refuse', 'please break', '', '  \n', 'x'.repeat(70_000), 5, null].map((q) => ({ call: 'routing:explain', args: [q], name: `routing:explain ${String(q).slice(0, 20)}` })),
  ];
}
