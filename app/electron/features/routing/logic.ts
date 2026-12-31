// The Router page: what is saved and what is shown. Pure: no file, process or network access here. The rules themselves
// are in scripts/auto_memory.py and scripts/auto_outside.py; what is checked here is only that a setting makes sense.

export type ReadyMode = 'one' | 'auto' | 'pick';
export interface ReadySettings { mode: ReadyMode; most: number; leaveGB: number | null; preload: boolean }

export type TaskKind = 'vision' | 'long' | 'coding' | 'reasoning' | 'general';
export const TASK_KINDS: TaskKind[] = ['reasoning', 'coding', 'long', 'general', 'vision'];

/** `in` and `out`: US dollars a million tokens. Null: the provider does not say, so the user has to. */
export interface OutsideModel { id: string; context: number; vision: boolean; in: number | null; out: number | null }
export interface OutsideProvider { base: string; allowPlain: boolean; onThisPC: boolean; models: OutsideModel[] }
export interface OutsideRules {
  kinds: TaskKind[]; whenLocalCannot: boolean; wish: string; never: string[]; images: boolean; checkSecrets: boolean; noTraining: boolean;
  dayUSD: number; monthUSD: number; dayRequests: number; maxReply: number; prefer: Record<string, string>;
}
export interface OutsideSettings { on: boolean; providers: Record<string, OutsideProvider>; rules: OutsideRules }

export interface KnownProvider { id: string; title: string; base: string; key: boolean; keyPage: string | null }
/** The same names and addresses as KNOWN in scripts/auto_outside.py (a test compares them). */
export const KNOWN_PROVIDERS: KnownProvider[] = [
  { id: 'openrouter', title: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: true, keyPage: 'openrouter.ai/keys' },
  { id: 'openai', title: 'OpenAI', base: 'https://api.openai.com/v1', key: true, keyPage: 'platform.openai.com/api-keys' },
  { id: 'deepseek', title: 'DeepSeek', base: 'https://api.deepseek.com', key: true, keyPage: 'platform.deepseek.com' },
  { id: 'minimax', title: 'MiniMax', base: 'https://api.minimax.io/v1', key: true, keyPage: 'platform.minimax.io' },
  { id: 'glm', title: 'GLM (Z.ai)', base: 'https://api.z.ai/api/paas/v4', key: true, keyPage: 'z.ai' },
  { id: 'ollama', title: 'Ollama on this PC', base: 'http://127.0.0.1:11434/v1', key: false, keyPage: null },
  { id: 'ollama-cloud', title: 'Ollama Cloud', base: 'https://ollama.com/v1', key: true, keyPage: 'ollama.com' },
];

export const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const MODEL_ID = /^[\w./:@+-]{1,200}$/;
export const LEAST_FREE_GB = 4;

export const DEFAULT_READY: ReadySettings = { mode: 'one', most: 3, leaveGB: null, preload: true };
export const DEFAULT_RULES: OutsideRules = {
  kinds: [], whenLocalCannot: false, wish: '', never: [], images: false, checkSecrets: true, noTraining: true,
  dayUSD: 1, monthUSD: 10, dayRequests: 50, maxReply: 8192, prefer: {},
};
export const DEFAULT_OUTSIDE: OutsideSettings = { on: false, providers: {}, rules: DEFAULT_RULES };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function parse(text: string | null): Record<string, unknown> | null {
  try { return record(JSON.parse((text ?? '').replace(/^\uFEFF/, ''))); } catch { return null; }
}
function within(value: unknown, least: number, most: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= least && value <= most ? value : null;
}

export function checkReady(input: unknown): ReadySettings | null {
  const raw = record(input);
  if (!raw || (raw.mode !== 'one' && raw.mode !== 'auto' && raw.mode !== 'pick') || typeof raw.preload !== 'boolean') return null;
  const most = within(raw.most, 2, 8);
  const leaveGB = raw.leaveGB === null ? null : within(raw.leaveGB, LEAST_FREE_GB, 512);
  if (most === null || !Number.isInteger(most) || (raw.leaveGB !== null && leaveGB === null)) return null;
  return { mode: raw.mode, most, leaveGB, preload: raw.preload };
}

export function readReady(text: string | null): ReadySettings {
  return checkReady({ ...DEFAULT_READY, ...parse(text) }) ?? DEFAULT_READY;
}

/** What the page wants to save, or why not. Nothing is guessed: a rule that is not understood must not be saved as another. */
export function checkOutside(input: unknown): { ok: true; settings: OutsideSettings } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  const raw = record(input);
  const rules = record(raw?.rules);
  const providers = record(raw?.providers);
  if (!raw || !rules || !providers || typeof raw.on !== 'boolean') return no('These settings are not valid.');
  const outProviders: Record<string, OutsideProvider> = {};
  for (const [id, value] of Object.entries(providers).slice(0, 32)) {
    const entry = record(value);
    if (!PROVIDER_ID.test(id) || !entry || typeof entry.base !== 'string' || entry.base.length > 300 || !Array.isArray(entry.models)) return no('A provider is not valid.');
    const problem = addressProblem(entry.base, entry.allowPlain === true);
    if (problem) return no(problem);
    const models: OutsideModel[] = [];
    for (const item of entry.models.slice(0, 200)) {
      const model = record(item);
      const price = (v: unknown) => (v === null ? null : within(v, 0, 99_999));
      if (!model || typeof model.id !== 'string' || !MODEL_ID.test(model.id)) return no('A model name is not valid.');
      if ((model.in !== null && price(model.in) === null) || (model.out !== null && price(model.out) === null)) return no(`The price of ${model.id} is not valid.`);
      models.push({ id: model.id, context: within(model.context, 0, 1e9) ?? 0, vision: model.vision === true, in: price(model.in), out: price(model.out) });
    }
    outProviders[id] = { base: entry.base.replace(/\/+$/, ''), allowPlain: entry.allowPlain === true, onThisPC: entry.onThisPC === true, models };
  }
  if (!Array.isArray(rules.kinds) || !rules.kinds.every((k) => TASK_KINDS.includes(k as TaskKind))) return no('The kinds of task are not valid.');
  if (typeof rules.wish !== 'string' || rules.wish.length > 2000) return no('The description is longer than 2,000 characters.');
  if (!Array.isArray(rules.never) || rules.never.length > 500 || !rules.never.every((n) => typeof n === 'string' && n.length <= 300)) return no('The never list is not valid: at most 500 lines of 300 characters.');
  const dayUSD = within(rules.dayUSD, 0, 10_000);
  const monthUSD = within(rules.monthUSD, 0, 100_000);
  const dayRequests = within(rules.dayRequests, 0, 100_000);
  const maxReply = within(rules.maxReply, 256, 200_000);
  if (dayUSD === null || monthUSD === null || dayRequests === null || maxReply === null) return no('A limit is not a valid number.');
  for (const key of ['whenLocalCannot', 'images', 'checkSecrets', 'noTraining'] as const) if (typeof rules[key] !== 'boolean') return no('These settings are not valid.');
  const prefer: Record<string, string> = {};
  for (const [kind, name] of Object.entries(record(rules.prefer) ?? {})) if ((kind === 'any' || TASK_KINDS.includes(kind as TaskKind)) && typeof name === 'string') prefer[kind] = name.slice(0, 250);
  return {
    ok: true,
    settings: {
      on: raw.on, providers: outProviders,
      rules: {
        kinds: rules.kinds as TaskKind[], whenLocalCannot: rules.whenLocalCannot === true, wish: rules.wish.trim(),
        never: (rules.never as string[]).map((n) => n.trim()).filter(Boolean), images: rules.images === true, checkSecrets: rules.checkSecrets === true,
        noTraining: rules.noTraining === true, dayUSD, monthUSD, dayRequests: Math.floor(dayRequests), maxReply: Math.floor(maxReply), prefer,
      },
    },
  };
}

/** A file that cannot be read shows as off, which is also how scripts/auto_outside.py takes it. */
export function readOutside(text: string | null): { settings: OutsideSettings; broken: boolean } {
  if (text === null) return { settings: DEFAULT_OUTSIDE, broken: false };
  const raw = parse(text);
  const got = checkOutside({ ...DEFAULT_OUTSIDE, ...raw, rules: { ...DEFAULT_RULES, ...record(raw?.rules) } });
  return raw && got.ok ? { settings: got.settings, broken: false } : { settings: DEFAULT_OUTSIDE, broken: true };
}

/** The rule of base_problem in scripts/auto_outside.py, for an answer while typing. The script checks again before it connects. */
export function addressProblem(base: string, plain: boolean): string | null {
  let url: URL;
  try { url = new URL(base); } catch { return 'That address is not valid. It looks like https://host/v1.'; }
  if (/[\s\\]/.test(base) || url.username || url.password || url.search || url.hash || !url.hostname) return 'That address is not valid. It looks like https://host/v1.';
  if (url.protocol === 'https:') return null;
  if (url.protocol !== 'http:') return 'The address must start with https.';
  if (isLocal(url.hostname)) return null;
  if (!isHome(url.hostname)) return 'The address must start with https, so that the key and the chats are encrypted.';
  return plain ? null : 'This address is on your network without encryption. Anyone on it could read the key and the chats. Allow it below only if you trust the network.';
}
export function isLocal(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}
export function isHome(host: string): boolean {
  const part = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!part) return false;
  const [a, b] = [Number(part[1]), Number(part[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
}

// --- What the server of the Auto model reports ---

export interface ReadyNow {
  freeGB: number | null; leaveGB: number | null; advisedGB: number | null; low: boolean;
  models: { id: string; gb: number; busy: boolean; pinned: boolean }[];
  events: { at: string; what: string; model: string; why: string }[];
}
export interface Spent { dayUSD: number; monthUSD: number; dayRequests: number; problem: boolean }

const text = (value: unknown, most = 300) => (typeof value === 'string' ? value.slice(0, most) : '');
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function readyNow(body: string): ReadyNow | null {
  const raw = parse(body);
  if (!raw || !Array.isArray(raw.models) || !Array.isArray(raw.events)) return null;
  return {
    freeGB: number(raw.freeGB), leaveGB: number(raw.leaveGB), advisedGB: number(raw.advisedGB), low: raw.low === true,
    models: raw.models.map(record).flatMap((m) => (m ? [{ id: text(m.id), gb: number(m.gb) ?? 0, busy: m.busy === true, pinned: m.pinned === true }] : [])),
    events: raw.events.slice(0, 5).map(record).flatMap((e) => (e ? [{ at: text(e.at), what: text(e.what), model: text(e.model), why: text(e.why) }] : [])),
  };
}

export function spentOf(file: string | null, today: string): Spent {
  const none = { dayUSD: 0, monthUSD: 0, dayRequests: 0, problem: false };
  if (file === null) return none;
  const raw = parse(file);
  const [day, month, requests] = [number(raw?.dayUSD), number(raw?.monthUSD), number(raw?.dayRequests)];
  if (!raw || day === null || month === null || requests === null) return { ...none, problem: true };
  if (raw.month !== today.slice(0, 7)) return none;
  return raw.day === today ? { dayUSD: day, monthUSD: month, dayRequests: requests, problem: false } : { ...none, monthUSD: month };
}

/** The advice of advised_leave in scripts/auto_memory.py: a sixth of Windows' memory, 6 to 12 GB. */
export function advisedLeaveGB(ramGB: number): number {
  return Math.round(Math.min(Math.max(ramGB / 6, 6), 12) * 10) / 10;
}
