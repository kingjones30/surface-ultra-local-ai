// The line protocol with the C++ host (host/main.cpp). stdout belongs to it, so nothing else may print there.
import { createInterface } from 'node:readline';

export type HostEvent = { name: string } & Record<string, unknown>;
export interface PageMessage { t?: unknown; id?: unknown; ch?: unknown; args?: unknown }
export interface Handlers { page(message: PageMessage): void; event(event: HostEvent): void; closed(): void }

const write = process.stdout.write.bind(process.stdout);
let nextCall = 1;
const waiting = new Map<number, (value: unknown) => void>();

/** Call before anything else loads: stray prints go to the log (stderr), never into the protocol. */
export function reserveStdout(): void {
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
}

/** JSON as one line. Text that JSON allows but line readers may split on is escaped. */
export function line(kind: 'U' | 'N', value: unknown): string {
  return `${kind}${JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}\n`;
}
export function toPage(value: unknown): void { write(line('U', value)); }
export function tell(method: string, args: Record<string, unknown> = {}): void { write(line('N', { m: method, a: args })); }
export function ask<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  const id = nextCall++;
  return new Promise((resolve) => { waiting.set(id, resolve as (value: unknown) => void); write(line('N', { id, m: method, a: args })); });
}

export function parseLine(text: string): { kind: string; value: unknown } | null {
  if (text.length < 2) return null;
  try { return { kind: text[0], value: JSON.parse(text.slice(1)) }; } catch { return null; }
}

export function listen(handlers: Handlers): void {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (text) => {
    const got = parseLine(text);
    if (!got || !got.value || typeof got.value !== 'object') return;
    if (got.kind === 'U') handlers.page(got.value as PageMessage);
    else if (got.kind === 'E') handlers.event(got.value as HostEvent);
    else if (got.kind === 'R') {
      const reply = got.value as { id?: number; v?: unknown };
      const done = waiting.get(Number(reply.id));
      waiting.delete(Number(reply.id));
      done?.(reply.v ?? null);
    }
  });
  lines.on('close', handlers.closed);
}
