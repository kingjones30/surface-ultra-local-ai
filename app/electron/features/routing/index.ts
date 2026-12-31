import type { IpcMain } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Host } from '../../host';
import { findPython, runPython } from '../../python';
import { autoDecisions, autoEnabled, autoPort, type AutoDecision } from '../copilot/auto';
import {
  PROVIDER_ID, addressProblem, advisedLeaveGB, checkOutside, checkReady, readOutside, readReady, readyNow, spentOf,
  type OutsideModel, type OutsideSettings, type ReadyNow, type ReadySettings, type Spent,
} from './logic';

export const prefixes = ['routing'] as const;

/** What changes by itself; the page asks for it again and again. */
export interface RoutingLive {
  /** What the server measures now. Null while it does not run. */
  now: ReadyNow | null;
  spent: Spent;
  decisions: AutoDecision[];
}

export interface RoutingState extends RoutingLive {
  ready: ReadySettings;
  ramGB: number;
  advisedGB: number;
  /** "Auto" is in Copilot's model list. */
  autoOn: boolean;
  outside: OutsideSettings;
  /** The file could not be read, so nothing leaves this PC until it is saved again. */
  outsideBroken: boolean;
  /** Providers with a saved key, with the address it was saved for. Never the key. */
  keys: Record<string, string | null>;
}

type Answer = { ok: true } | { ok: false; error: string };
const NO_PYTHON = 'Python was not found. Install Python 3 on the Essentials page, then try again.';

const config = (ctx: Host, name: string) => path.join(ctx.repoRoot(), 'config', name);
const read = (ctx: Host, name: string): string | null => { try { return fs.readFileSync(config(ctx, name), 'utf8'); } catch { return null; } };

function save(ctx: Host, name: string, data: unknown): void {
  const file = config(ctx, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

async function server(ctx: Host, route: string, body?: unknown, patience = 30_000): Promise<{ status: number; text: string } | null> {
  const port = autoPort(read(ctx, 'settings.example.json'), read(ctx, 'settings.json'));
  try {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      signal: AbortSignal.timeout(body ? patience : 4000),
      ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    });
    return { status: res.status, text: await res.text() };
  } catch { return null; }
}

/** scripts/auto_outside.py: keys in Windows Credential Manager, and the providers' lists of models. */
async function outsideScript(ctx: Host, args: string[], input?: string): Promise<Record<string, unknown>> {
  const script = path.join(ctx.repoRoot(), 'scripts', 'auto_outside.py');
  const py = await findPython(script);
  if (!py) return { ok: false, error: NO_PYTHON };
  const run = await runPython(py, ['-I', script, ...args], input);
  try { return JSON.parse(run.stdout) as Record<string, unknown>; } catch { return { ok: false, error: 'The answer could not be read. Logs (in the sidebar) may say more.' }; }
}
const answer = (got: Record<string, unknown>): Answer => (got.ok === true ? { ok: true } : { ok: false, error: typeof got.error === 'string' ? got.error : 'That did not work.' });

async function live(ctx: Host): Promise<RoutingLive> {
  const [now, decisions] = await Promise.all([server(ctx, '/auto/ready'), server(ctx, '/auto/decisions')]);
  const day = new Date();
  const today = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  return {
    now: now?.status === 200 ? readyNow(now.text) : null,
    spent: spentOf(read(ctx, 'outside-spent.json'), today),
    decisions: decisions?.status === 200 ? autoDecisions(decisions.text, 8) : [],
  };
}

async function state(ctx: Host): Promise<RoutingState> {
  const { settings: outside, broken } = readOutside(read(ctx, 'outside.json'));
  const names = Object.keys(outside.providers);
  const [now, keys] = await Promise.all([live(ctx), names.length ? outsideScript(ctx, ['keys', ...names]) : Promise.resolve({} as Record<string, unknown>)]);
  const ramGB = os.totalmem() / 1e9;
  return {
    ...now, ready: readReady(read(ctx, 'ready-models.json')), ramGB: Math.round(ramGB), advisedGB: advisedLeaveGB(ramGB),
    autoOn: autoEnabled(read(ctx, 'auto-model.json')), outside, outsideBroken: broken,
    keys: Object.fromEntries(names.map((n) => [n, typeof keys[n] === 'string' ? keys[n] as string : null])),
  };
}

export function readySettings(ctx: Host): ReadySettings { return readReady(read(ctx, 'ready-models.json')); }

/** Loads a model through the memory guard. Null: the guard is not in charge or does not run, so the caller loads as before. */
export async function guardedLoad(ctx: Host, id: string): Promise<{ ok: boolean; error?: string } | null> {
  if (readySettings(ctx).mode !== 'auto') return null;
  const got = await server(ctx, '/auto/load', { model: id }, 600_000);
  if (!got || got.status === 503) return null;
  try {
    const data = JSON.parse(got.text) as { ok?: boolean; error?: { message?: string } };
    return got.status === 200 ? { ok: data.ok === true } : { ok: false, error: data.error?.message };
  } catch { return null; }
}

/** Lets a running router and the Auto server take the new settings. A stopped router stays stopped. */
async function apply(ctx: Host): Promise<Answer> {
  const code = await ctx.scriptRun('Start-Local-Models.ps1', ['-PresetsOnly']);
  return code === 0 ? { ok: true } : { ok: false, error: 'It is saved, but the router did not take it over. Start the router again on the Home page.' };
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('routing:get', () => state(ctx));
  ipc.handle('routing:live', () => live(ctx));
  ipc.handle('routing:save-ready', async (_event, input: unknown): Promise<Answer> => {
    const ready = checkReady(input);
    if (!ready) return { ok: false, error: 'These settings are not valid.' };
    save(ctx, 'ready-models.json', ready);
    return apply(ctx);
  });
  ipc.handle('routing:save-outside', async (_event, input: unknown): Promise<Answer> => {
    const got = checkOutside(input);
    if (!got.ok) return got;
    save(ctx, 'outside.json', got.settings);
    return apply(ctx);
  });
  ipc.handle('routing:key-set', async (_event, provider: unknown, base: unknown, plain: unknown, key: unknown): Promise<Answer> => {
    if (typeof provider !== 'string' || !PROVIDER_ID.test(provider) || typeof base !== 'string' || typeof key !== 'string' || key.length > 2000) return { ok: false, error: 'That does not look like a key.' };
    const problem = addressProblem(base, plain === true);
    if (problem) return { ok: false, error: problem };
    // On standard input: an argument would show the key to every program that lists processes.
    return answer(await outsideScript(ctx, ['key-set', provider, ...(plain === true ? ['--plain'] : [])], JSON.stringify({ origin: base, key })));
  });
  ipc.handle('routing:key-delete', async (_event, provider: unknown): Promise<Answer> => {
    if (typeof provider !== 'string' || !PROVIDER_ID.test(provider)) return { ok: false, error: 'That provider is not valid.' };
    return answer(await outsideScript(ctx, ['key-delete', provider]));
  });
  ipc.handle('routing:models', async (_event, provider: unknown, base: unknown, plain: unknown): Promise<{ ok: true; models: OutsideModel[] } | { ok: false; error: string }> => {
    if (typeof provider !== 'string' || !PROVIDER_ID.test(provider) || typeof base !== 'string') return { ok: false, error: 'That provider is not valid.' };
    const problem = addressProblem(base, plain === true);
    if (problem) return { ok: false, error: problem };
    const got = await outsideScript(ctx, ['models', provider, '--base', base, ...(plain === true ? ['--plain'] : [])]);
    return got.ok === true && Array.isArray(got.models) ? { ok: true, models: (got.models as OutsideModel[]).slice(0, 2000) } : answer(got) as { ok: false; error: string };
  });
  ipc.handle('routing:explain', async (_event, question: unknown) => {
    if (typeof question !== 'string' || !question.trim() || question.length > 20_000) return { ok: false, error: 'Type a question first.' };
    const got = await server(ctx, '/auto/explain', { messages: [{ role: 'user', content: question }] });
    if (!got) return { ok: false, error: 'The router does not run. Start it on the Home page.' };
    try {
      const data = JSON.parse(got.text) as { error?: { message?: string } } & Record<string, unknown>;
      return got.status === 200 ? { ok: true, ...data } : { ok: false, error: data.error?.message ?? 'That did not work.' };
    } catch { return { ok: false, error: 'That did not work.' }; }
  });
}
