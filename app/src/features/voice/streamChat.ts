import { loopbackFetch } from '../../lib/loopback';
import { consumeSseBuffer, deltaFromEvent, type RouterTimings } from './sse';

export async function streamChat(opts: {
  port: number;
  model: string;
  messages: { role: string; content: string }[];
  signal: AbortSignal;
  onText: (text: string) => void;
}): Promise<{ text: string; timings: RouterTimings | null }> {
  const res = await loopbackFetch(`http://127.0.0.1:${opts.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: opts.model, stream: true, messages: opts.messages }),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) throw new Error(`The router answered ${res.status}.`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  let timings: RouterTimings | null = null;
  const take = (chunk: string, flush: boolean) => {
    buf += chunk;
    const parsed = consumeSseBuffer(flush ? `${buf}\n` : buf);
    buf = parsed.rest;
    for (const event of parsed.events) {
      const delta = deltaFromEvent(event);
      if (delta.timings) timings = delta.timings;
      if (delta.text) {
        text += delta.text;
        opts.onText(text);
      }
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    take(dec.decode(value, { stream: true }), false);
  }
  take(dec.decode(), true);
  return { text, timings };
}
