import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { SUPERTONIC_MODEL, loopbackVoices } from '../electron/features/voice/speechModel';
import { fetchVoices } from '../electron/features/voice/voices';
import { pickChatModel } from '../src/features/voice/chatModel';
import { takeCompleteSentences } from '../src/features/voice/sentences';
import { consumeSseBuffer, deltaFromEvent } from '../src/features/voice/sse';
import { encodeWav } from '../src/features/voice/wav';

describe('sentence splitter', () => {
  it('waits for the character after a stop and keeps decimals together', () => {
    expect(takeCompleteSentences('Hello.', false)).toEqual({ ready: [], rest: 'Hello.' });
    expect(takeCompleteSentences('Hello.', true).ready).toEqual(['Hello.']);
    expect(takeCompleteSentences('Pi is 3.14 today. Next', false)).toEqual({
      ready: ['Pi is 3.14 today.'],
      rest: 'Next',
    });
    expect(takeCompleteSentences('Wait! Really? Yes.', true).ready).toEqual(['Wait!', 'Really?', 'Yes.']);
    expect(takeCompleteSentences('See item 3.', false).rest).toBe('See item 3.');
    expect(takeCompleteSentences('See item 3. Next', false).ready).toEqual(['See item 3.']);
  });
});

describe('router stream timings', () => {
  it('reads only timings the router sent', () => {
    const raw = [
      'data: {"choices":[{"delta":{"content":"Hi"}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"!"}}],"timings":{"predicted_per_second":12.5,"predicted_n":2,"prompt_n":4}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const parsed = consumeSseBuffer(raw);
    expect(parsed.events).toHaveLength(2);
    expect(deltaFromEvent(parsed.events[0])).toEqual({ text: 'Hi', timings: null });
    expect(deltaFromEvent(parsed.events[1]).text).toBe('!');
    expect(deltaFromEvent(parsed.events[1]).timings).toEqual({
      promptPerSecond: null,
      predictedPerSecond: 12.5,
      promptN: 4,
      predictedN: 2,
      draftN: null,
      draftNAccepted: null,
    });
    expect(consumeSseBuffer('data: {"choices":[{"delta":{"content":"A"}}]}').events).toEqual([]);
  });
});

describe('wav header', () => {
  it('writes a 16-bit mono header for the captured samples', () => {
    const bytes = encodeWav(new Float32Array([0, 0.5, -1]), 16000);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(40, true)).toBe(6);
    expect(bytes.length).toBe(50);
  });
});

describe('voice list address', () => {
  it('asks only this PC for the Supertonic voice list', async () => {
    const target = loopbackVoices(9940);
    expect(target.hostname).toBe('127.0.0.1');
    expect(target.port).toBe(9940);
    expect(target.path).toBe(`/v1/audio/voices?model=${encodeURIComponent(SUPERTONIC_MODEL)}`);
    expect(() => loopbackVoices(0)).toThrow();
    const server = createServer((req, res) => {
      expect(req.url).toBe(target.path);
      res.end(JSON.stringify({ model: SUPERTONIC_MODEL, voices: ['F1', 'M1'] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const port = (server.address() as AddressInfo).port;
      const listed = await fetchVoices(port);
      expect(listed.model).toBe(SUPERTONIC_MODEL);
      expect(listed.voices).toEqual(['F1', 'M1']);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

describe('chat model pick', () => {
  it('uses a downloaded model, preferring one the router has loaded', () => {
    expect(pickChatModel([], ['other'])).toBeNull();
    expect(pickChatModel(['alpha', 'beta'], ['beta'])).toBe('beta');
    expect(pickChatModel(['alpha', 'beta'], [])).toBe('alpha');
  });
});
