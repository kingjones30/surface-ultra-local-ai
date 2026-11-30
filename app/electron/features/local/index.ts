import type { IpcMain, WebContents } from 'electron';
import type { Host } from '../../host';
import { createStreamBook } from './book';
import { loopbackChannel, parseLoopbackCall } from './parse';
import { startLoopback } from './request';

export const prefixes = ['local'] as const;

const book = createStreamBook();

function send(sender: WebContents, channel: string, payload: unknown) {
  if (sender.isDestroyed()) return;
  sender.send(channel, payload);
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('local:open', (event, payload: unknown) => {
    const settings = ctx.loadSettings();
    const services = ctx.servicePaths();
    const parsed = parseLoopbackCall(payload, { routerPort: settings.routerPort, servicesPort: services.servicesPort });
    if (!parsed.ok) return parsed;
    const { call } = parsed;
    const channel = loopbackChannel(call.id);
    const sender = event.sender;
    return new Promise<{ ok: boolean; status?: number; error?: string; aborted?: boolean }>((resolve) => {
      let replied = false;
      let aborted = false;
      const reply = (body: { ok: boolean; status?: number; error?: string; aborted?: boolean }) => {
        if (replied) return;
        replied = true;
        resolve(body);
      };
      const handle = startLoopback(call, {
        onStatus(status) { reply({ ok: true, status }); },
        onChunk(chunk) { send(sender, channel, { b64: chunk.toString('base64') }); },
        onDone() {
          book.end(call.id);
          send(sender, channel, { done: true, aborted });
        },
        onError(message) {
          book.end(call.id);
          if (!replied) reply(aborted ? { ok: false, error: 'Stopped.', aborted: true } : { ok: false, error: message });
          else send(sender, channel, aborted ? { done: true, aborted: true } : { done: true, error: message });
        },
      });
      const state = book.begin(call.id, () => {
        aborted = true;
        handle.abort();
      });
      if (state === 'cancelled') {
        aborted = true;
        handle.abort();
        reply({ ok: false, error: 'Stopped.', aborted: true });
      }
    });
  });

  ipc.handle('local:abort', (_event, payload: unknown) => {
    const id = payload && typeof payload === 'object' && 'id' in payload ? String((payload as { id?: unknown }).id ?? '') : '';
    const state = book.cancel(id);
    if (state === 'ignored') return { ok: false, error: 'That request id is not valid.' };
    return { ok: true };
  });
}
