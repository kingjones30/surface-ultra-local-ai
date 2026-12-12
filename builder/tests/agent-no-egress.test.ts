import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { startFilterProxy } from '../src/mxc/filter-proxy.js';
import { localProxyPins } from '../src/local-agent/ask.js';

/** Raw HTTP status for one hand-written request. */
function rawStatus(port: number, request: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let data = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(request));
    const done = (value: number) => {
      socket.destroy();
      resolve(value);
    };
    socket.on('data', (chunk: Buffer) => {
      data += chunk.toString('utf8');
      const match = /^HTTP\/1\.1 (\d{3})/m.exec(data);
      if (match) done(Number(match[1]));
    });
    socket.on('error', reject);
    setTimeout(() => done(0), 10_000);
  });
}

describe('local proxy has no egress', () => {
  it('starts the local path with no egress pins', () => {
    expect(localProxyPins()).toEqual({});
  });

  it('refuses an outside host in absolute form and on CONNECT', async () => {
    const proxy = await startFilterProxy({ brokerPort: 1, pins: localProxyPins() });
    try {
      // Absolute-form request to an outside host: the local path must refuse it.
      const absolute = await rawStatus(proxy.port, `GET http://example.com/ HTTP/1.1\r\nHost: 127.0.0.1:${proxy.port}\r\nConnection: close\r\n\r\n`);
      expect(absolute).toBe(403);
      // CONNECT tunnel to an outside host: refused as well.
      const connect = await rawStatus(proxy.port, 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nConnection: close\r\n\r\n');
      expect(connect).toBe(403);
    } finally {
      await proxy.close();
    }
  });
});
