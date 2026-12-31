import { readFileSync } from 'fs';
import path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { modelsMaxFor } from '../electron/features/dashboard/logic';
import type { RoutingState } from '../electron/features/routing';
import {
  DEFAULT_OUTSIDE, DEFAULT_READY, KNOWN_PROVIDERS, addressProblem, advisedLeaveGB, checkOutside, checkReady, readOutside, readReady, readyNow, spentOf,
} from '../electron/features/routing/logic';
import { autoDecisions } from '../electron/features/copilot/auto';
import { OutsideCard } from '../src/features/routing/OutsideCard';
import { ReadyCard, cautions } from '../src/features/routing/ReadyCard';
import { RulesCard } from '../src/features/routing/RulesCard';
import { routingCopy as copy } from '../src/features/routing/copy';

const repo = path.resolve(__dirname, '..', '..');
const python = readFileSync(path.join(repo, 'scripts', 'auto_outside.py'), 'utf8');
const nothing = () => undefined;
const state: RoutingState = {
  ready: DEFAULT_READY, ramGB: 128, advisedGB: 12, autoOn: true, outside: DEFAULT_OUTSIDE, outsideBroken: false, keys: {},
  now: { freeGB: 60, leaveGB: 12, advisedGB: 12, low: false, events: [], models: [{ id: 'small', gb: 9.7, busy: false, pinned: false }] },
  spent: { dayUSD: 0.25, monthUSD: 2, dayRequests: 3, problem: false }, decisions: [],
};

describe('models kept ready', () => {
  it('is one at a time unless a valid file says otherwise', () => {
    for (const text of [null, '', '{', '[]', '{"mode":"all"}', '{"mode":"auto","most":1}', '{"mode":"auto","leaveGB":1}', '{"mode":"auto","most":2.5}']) expect(readReady(text)).toEqual(DEFAULT_READY);
    expect(readReady('\uFEFF{"mode":"auto","most":4}')).toEqual({ mode: 'auto', most: 4, leaveGB: null, preload: true });
    expect(checkReady({ mode: 'auto', most: 9, leaveGB: null, preload: true })).toBeNull();
    expect(checkReady({ mode: 'auto', most: 3, leaveGB: 3, preload: true })).toBeNull();
  });

  it('warns about what can go wrong on this PC', () => {
    expect(cautions(DEFAULT_READY, state).others).toEqual([]);
    expect(cautions({ ...DEFAULT_READY, mode: 'auto' }, state).others).toEqual([copy.cautionKeeps]);
    expect(cautions({ ...DEFAULT_READY, mode: 'auto', most: 2 }, { ...state, ramGB: 32 }).others).toContain(copy.cautionSmall(32));
    expect(cautions({ ...DEFAULT_READY, mode: 'auto', most: 6 }, { ...state, ramGB: 64 }).others).toContain(copy.cautionMany(6, 64));
    expect(cautions({ ...DEFAULT_READY, mode: 'auto', leaveGB: 5 }, state).others).toContain(copy.cautionLeave(12));
    expect(cautions({ ...DEFAULT_READY, mode: 'pick' }, state).others).toContain(copy.cautionPick);
    expect(cautions({ ...DEFAULT_READY, mode: 'auto' }, { ...state, now: { ...state.now!, low: true } }).low).toBe(copy.cautionLow);
  });

  it('gives the same number of models as the scripts', () => {
    const ids = ['a', 'b', 'c'];
    expect(modelsMaxFor({ a: 'always' }, ids, { mode: 'one', most: 5 })).toBe(2);
    expect(modelsMaxFor({ a: 'always' }, ids, { mode: 'pick', most: 5 })).toBe(2);
    expect(modelsMaxFor({ a: 'always' }, ids, { mode: 'auto', most: 5 })).toBe(5);
    expect(modelsMaxFor({ a: 'always', b: 'always' }, ids, { mode: 'auto', most: 2 })).toBe(3);
  });

  it('advises the same reserve as the guard', () => {
    expect([16, 32, 64, 128].map(advisedLeaveGB)).toEqual([6, 6, 10.7, 12]);
    expect(readFileSync(path.join(repo, 'scripts', 'auto_memory.py'), 'utf8')).toMatch(/min\(max\([^)]*\/ 6, 6(\.0)?\), 12(\.0)?\)/);
  });

  it('shows what is loaded, and takes no odd answer for a reading', () => {
    const html = renderToStaticMarkup(<ReadyCard state={state} value={{ ...DEFAULT_READY, mode: 'auto' }} onChange={nothing} onDashboard={nothing}>{null}</ReadyCard>);
    for (const text of ['small', '9.7 GB', copy.waiting, '60.0 GB', copy.cautionKeeps]) expect(html).toContain(text);
    expect(readyNow('[]')).toBeNull();
    expect(readyNow('{"models":[null,{"id":5}],"events":[]}')?.models).toEqual([{ id: '', gb: 0, busy: false, pinned: false }]);
  });
});

describe('outside models', () => {
  const good = { on: true, providers: { openai: { base: 'https://api.openai.com/v1/', allowPlain: false, onThisPC: false, models: [{ id: 'm', context: 1000, vision: false, in: 1, out: null }] } }, rules: DEFAULT_OUTSIDE.rules };

  it('has the providers and addresses of the script', () => {
    for (const p of KNOWN_PROVIDERS) expect(python).toMatch(new RegExp(`"${p.id}"[^\\n]*"${p.base.replace(/[.]/g, '\\.')}"`));
  });

  it('keeps valid settings and refuses the rest instead of guessing', () => {
    const got = checkOutside({ ...good, rules: { ...good.rules, never: [' Contoso ', '', 'x'], wish: ' maths ' } });
    expect(got.ok && got.settings.providers.openai.base).toBe('https://api.openai.com/v1');
    expect(got.ok && got.settings.rules.never).toEqual(['Contoso', 'x']);
    expect(got.ok && got.settings.rules.wish).toBe('maths');
    const bad = [null, {}, { ...good, on: 'yes' }, { ...good, rules: { ...good.rules, never: 'Contoso' } }, { ...good, rules: { ...good.rules, kinds: ['all'] } },
      { ...good, rules: { ...good.rules, dayUSD: -1 } }, { ...good, rules: { ...good.rules, monthUSD: NaN } }, { ...good, rules: { ...good.rules, checkSecrets: undefined } },
      { ...good, providers: { 'A b': good.providers.openai } }, { ...good, providers: { x: { ...good.providers.openai, base: 'http://api.x.com' } } },
      { ...good, providers: { x: { ...good.providers.openai, models: [{ id: 'a b', in: 1, out: 1 }] } } }, { ...good, providers: { x: { ...good.providers.openai, models: [{ id: 'a', in: '1', out: 1 }] } } }];
    for (const value of bad) expect(checkOutside(value).ok, JSON.stringify(value)).toBe(false);
  });

  it('is off without a file, and off with a word about it when the file is broken', () => {
    expect(readOutside(null)).toEqual({ settings: DEFAULT_OUTSIDE, broken: false });
    expect(readOutside('{"on":true}').settings.on).toBe(true);
    for (const text of ['{', '[]', '{"on":true,"rules":{"never":"x"}}']) expect(readOutside(text)).toEqual({ settings: DEFAULT_OUTSIDE, broken: true });
  });

  it('takes only encrypted addresses, this PC, or a home network the user allowed', () => {
    for (const base of ['https://x.com/v1', 'http://127.0.0.1:11434/v1', 'http://localhost:1/v1', 'http://[::1]:1/v1']) expect(addressProblem(base, false), base).toBeNull();
    for (const base of ['http://x.com', 'http://192.168.1.2/v1', 'http://127.0.0.1.evil.com', 'https://a:b@x.com', 'https://x.com?k=1', 'file:///c:/x', 'x', 'https://x.com/ y']) expect(addressProblem(base, false), base).not.toBeNull();
    expect(addressProblem('http://192.168.1.2/v1', true)).toBeNull();
    expect(addressProblem('http://8.8.8.8/v1', true)).not.toBeNull();
  });

  it('gives a key to the script on its standard input, never as an argument', () => {
    const main = readFileSync(path.join(repo, 'app', 'electron', 'features', 'routing', 'index.ts'), 'utf8');
    expect(main).toContain('JSON.stringify({ origin: base, key })');
    const calls = [...main.matchAll(/outsideScript\(ctx, \[(.*?)\](?:, (.*?))?\)[;),]/g)];
    expect(calls.length).toBeGreaterThan(3);
    for (const [, args] of calls) expect(args.replace(/'[^']*'/g, '')).not.toMatch(/\bkey\b/);
    expect(main).not.toMatch(/log\(|console\./);
  });

  it('reads what was spent, and says so when it cannot', () => {
    const file = '{"day":"2026-12-31","dayUSD":0.5,"dayRequests":4,"month":"2026-12","monthUSD":3}';
    expect(spentOf(null, '2026-12-31')).toEqual({ dayUSD: 0, monthUSD: 0, dayRequests: 0, problem: false });
    expect(spentOf(file, '2026-12-31')).toEqual({ dayUSD: 0.5, monthUSD: 3, dayRequests: 4, problem: false });
    expect(spentOf(file, '2027-01-01').monthUSD).toBe(0);
    expect(spentOf(file.replace('31', '30'), '2026-12-31')).toEqual({ dayUSD: 0, monthUSD: 3, dayRequests: 0, problem: false });
    expect(spentOf('{', '2026-12-31').problem).toBe(true);
  });

  it('shows the warning, hides nothing about the key, and never the key', () => {
    const settings = { ...DEFAULT_OUTSIDE, on: true, providers: { openai: { ...good.providers.openai, base: 'https://api.openai.com/v1' }, ollama: { base: 'http://127.0.0.1:11434/v1', allowPlain: false, onThisPC: false, models: [] } } };
    const draw = (keys: Record<string, string | null>, autoOn = true) => renderToStaticMarkup(
      <OutsideCard state={{ ...state, keys, autoOn }} value={settings} onChange={nothing} onKeys={async () => undefined} onCopilot={nothing} />);
    const html = draw({ openai: 'https://api.openai.com:443' });
    for (const text of [copy.outsideWarnTitle, copy.keySaved, copy.priceMissing, 'type="password"', copy.keyNotNeeded]) expect(html).toContain(text);
    expect(html).not.toContain(copy.autoOff);
    expect(draw({ openai: 'https://other.com:443' }, false)).toContain(copy.keyOther);
    expect(draw({}, false)).toContain(copy.keyNone);
    expect(draw({}, false)).toContain(copy.autoOff);
  });

  it('shows the rules with their limits', () => {
    const html = renderToStaticMarkup(<RulesCard state={state} value={DEFAULT_OUTSIDE} onChange={nothing} saved>{null}</RulesCard>);
    for (const text of [copy.wish, copy.never, copy.secrets, '$0.25 of $1.00 used today', '3 of 50 questions today', copy.tryLead]) expect(html).toContain(text);
  });

  it('reads cost and reuse of an outside answer', () => {
    const row = { at: 'x', kind: 'coding', model: 'openai/m', reason: 'r', loads: false, where: 'outside', usd: 0.003, tokens: [1000, 100, 900] };
    expect(autoDecisions(JSON.stringify({ decisions: [row, { ...row, where: 'here', stays: 'no key' }] }))).toEqual([
      { at: 'x', kind: 'coding', model: 'openai/m', reason: 'r', loads: false, outside: true, usd: 0.003, tokens: 1000, cached: 900 },
      { at: 'x', kind: 'coding', model: 'openai/m', reason: 'r', loads: false, stays: 'no key' }]);
  });
});
