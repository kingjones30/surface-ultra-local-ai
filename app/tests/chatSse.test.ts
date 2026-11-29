import { describe, expect, it } from 'vitest';
import { createSseParser, type SseEvent } from '../src/features/chat/sse';

function collect(chunks: string[], finish = false): SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createSseParser((event) => events.push(event));
  for (const chunk of chunks) parser.push(chunk);
  if (finish) parser.finish();
  return events;
}

describe('SSE stream parser', () => {
  it('joins a data line that arrives split in the middle', () => {
    const events = collect([
      'data: {"choi',
      'ces":[{"delta":{"content":"Hi"}}]}\n\n',
    ]);
    expect(events).toEqual([{ type: 'data', data: '{"choices":[{"delta":{"content":"Hi"}}]}' }]);
  });

  it('emits [DONE] on finish when the blank line never arrives', () => {
    expect(collect(['data: [DONE]'])).toEqual([]);
    expect(collect(['data: [DONE]'], true)).toEqual([{ type: 'done' }]);
  });

  it('reads an error event split across chunks', () => {
    const events = collect(['event: err', 'or\r\ndata: {"error":{"message":"nope"}}\r\n\r\n']);
    expect(events).toEqual([{ type: 'error', message: 'nope' }]);
  });

  it('treats a JSON error field as an error even without an event name', () => {
    const events = collect(['data: {"error":"bad"}\n\n']);
    expect(events).toEqual([{ type: 'error', message: 'bad' }]);
  });

  it('keeps earlier text when [DONE] follows in the next chunk', () => {
    const events = collect([
      'data: {"choices":[{"delta":{"content":"A"}}]}\n',
      '\ndata: [DONE]\n\n',
    ]);
    expect(events).toEqual([
      { type: 'data', data: '{"choices":[{"delta":{"content":"A"}}]}' },
      { type: 'done' },
    ]);
  });

  it('ignores comment lines and a trailing block without data', () => {
    const events = collect([': keep-alive\n\ndata: {"ok":true}\n\n'], true);
    expect(events).toEqual([{ type: 'data', data: '{"ok":true}' }]);
  });
});
