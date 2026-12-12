// Per-run HTTP filter. MXC's hostLoopback allow opens every loopback port, and egress
// port rules do not narrow it. With a networkProxy set, direct TCP (including 127.0.0.1
// ports other than this proxy) is EACCES. This process is the only forward path.
import http from 'node:http';
import net from 'node:net';

export interface FilterProxyOptions {
  brokerPort: number;
  routerPort?: number;
  /** Hostname to addresses resolved when the attempt started. */
  pins: Readonly<Record<string, readonly string[]>>;
}

export interface FilterProxy {
  port: number;
  url: string;
  close: () => Promise<void>;
}

const HOP = new Set([
  'connection',
  'proxy-connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'te',
  'trailer',
]);

function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function isPublicIp(address: string): boolean {
  const mapped = address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address;
  const parts = mapped.split('.');
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) {
    const nums = parts.map(Number);
    if (nums.some((part) => part > 255)) return false;
    const a = nums[0] ?? 0;
    const b = nums[1] ?? 0;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a >= 224) return false;
    return true;
  }
  const lower = address.toLowerCase();
  if (lower === '::1' || lower === '::') return false;
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return false;
  return lower.includes(':');
}

function dialAddress(host: string, pins: Readonly<Record<string, readonly string[]>>): string | null {
  const name = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(name)) {
    const known = Object.values(pins).some((list) => list.some((item) => item.toLowerCase() === name));
    return known && isPublicIp(name) ? name : null;
  }
  const list = pins[name];
  if (!list) return null;
  return list.find((item) => isPublicIp(item)) ?? null;
}

function hostOnly(value: string): string {
  const raw = value.trim().toLowerCase();
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 1 ? raw.slice(1, end) : '';
  }
  const colon = raw.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(raw.slice(colon + 1))) return raw.slice(0, colon);
  return raw;
}

function hostHeaderOk(value: string | undefined): boolean {
  if (!value) return false;
  return isLoopbackHost(hostOnly(value));
}

/**
 * CONNECT's Host is the tunnel target (measured: Node sends `api.github.com:443`),
 * or the proxy's own loopback address. A different Host is rejected.
 */
function connectHostOk(header: string | undefined, targetHost: string): boolean {
  if (!header) return false;
  const presented = hostOnly(header);
  const target = hostOnly(targetHost);
  return presented === target || isLoopbackHost(presented);
}

function originOk(value: string | undefined): boolean {
  if (!value) return true;
  try {
    return isLoopbackHost(new URL(value).hostname);
  } catch {
    return false;
  }
}

function reject(res: http.ServerResponse, status: number): void {
  if (res.headersSent || res.writableEnded) return;
  const body = status === 403 ? 'forbidden' : 'bad gateway';
  res.writeHead(status, {
    'content-type': 'text/plain',
    'content-length': Buffer.byteLength(body),
    connection: 'close',
  });
  res.end(body);
}

function splitHostPort(raw: string): { host: string; port: number } | null {
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end < 0) return null;
    const host = raw.slice(1, end);
    const port = Number(raw.slice(end + 2));
    if (!host || !Number.isInteger(port)) return null;
    return { host, port };
  }
  const colon = raw.lastIndexOf(':');
  if (colon < 1) return null;
  const port = Number(raw.slice(colon + 1));
  if (!Number.isInteger(port)) return null;
  return { host: raw.slice(0, colon), port };
}

interface ForwardTarget {
  port: number;
  path: string;
}

/** The two paths this proxy serves itself: /mcp goes to the broker, /router/... to the local model router. */
function routeByPath(raw: string, brokerPort: number, routerPort: number | undefined): ForwardTarget | null {
  const pathOnly = raw.split('?')[0] ?? raw;
  const search = raw.includes('?') ? raw.slice(raw.indexOf('?')) : '';
  if (pathOnly === '/mcp') return { port: brokerPort, path: `/mcp${search}` };
  if (routerPort !== undefined && (pathOnly === '/router' || pathOnly.startsWith('/router/'))) {
    const rest = pathOnly.slice('/router'.length) || '/';
    return { port: routerPort, path: `${rest}${search}` };
  }
  return null;
}

function forwardTarget(req: http.IncomingMessage, brokerPort: number, routerPort: number | undefined, proxyPort: number): ForwardTarget | null {
  const raw = req.url ?? '';
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:' || url.username || url.password) return null;
    if (!isLoopbackHost(url.hostname)) return null;
    const port = Number(url.port);
    if (!Number.isInteger(port)) return null;
    // The MCP and router URLs the container gets are this proxy's own address. A client that sends every request
    // through HTTP_PROXY asks for them in absolute form, `POST http://127.0.0.1:<this port>/mcp`: measured with
    // Copilot CLI 1.0.125 on 2026-12-11, which got 403 here and started with no builder tools. That is the same
    // request as `POST /mcp`, so it is routed by path to the same two targets and nowhere else.
    if (port === proxyPort) return routeByPath(`${url.pathname}${url.search}`, brokerPort, routerPort);
    if (port !== brokerPort && port !== routerPort) return null;
    return { port, path: `${url.pathname}${url.search}` };
  }
  if (!raw.startsWith('/')) return null;
  return routeByPath(raw, brokerPort, routerPort);
}

function forwardHeaders(headers: http.IncomingHttpHeaders, port: number): http.OutgoingHttpHeaders {
  const next: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || HOP.has(key.toLowerCase())) continue;
    next[key] = value;
  }
  next.host = `127.0.0.1:${port}`;
  if (typeof headers.origin === 'string' && headers.origin.length > 0) {
    next.origin = `http://127.0.0.1:${port}`;
  }
  return next;
}

export async function startFilterProxy(options: FilterProxyOptions): Promise<FilterProxy> {
  const sockets = new Set<net.Socket>();
  let proxyPort = 0;

  const server = http.createServer((req, res) => {
    if (!hostHeaderOk(req.headers.host) || !originOk(typeof req.headers.origin === 'string' ? req.headers.origin : undefined)) {
      reject(res, 403);
      return;
    }
    const target = forwardTarget(req, options.brokerPort, options.routerPort, proxyPort);
    if (!target) {
      reject(res, 403);
      return;
    }
    const upstream = http.request({
      host: '127.0.0.1',
      port: target.port,
      method: req.method,
      path: target.path,
      headers: forwardHeaders(req.headers, target.port),
    }, (up) => {
      const headers = { ...up.headers };
      delete headers['transfer-encoding'];
      delete headers.connection;
      res.writeHead(up.statusCode ?? 502, headers);
      up.pipe(res);
    });
    upstream.on('error', () => reject(res, 502));
    req.on('error', () => upstream.destroy());
    req.pipe(upstream);
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('connect', (req, clientSocket, head) => {
    const parsed = splitHostPort(req.url ?? '');
    const hostOk = parsed ? connectHostOk(req.headers.host, parsed.host) : false;
    if (!parsed || !hostOk || !originOk(typeof req.headers.origin === 'string' ? req.headers.origin : undefined)) {
      clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    const dial = parsed ? dialAddress(parsed.host, options.pins) : null;
    if (!parsed || parsed.port !== 443 || !dial) {
      clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    const upstream = net.connect(parsed.port, dial, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
    const fail = () => {
      if (!clientSocket.destroyed) {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        clientSocket.destroy();
      }
      upstream.destroy();
    };
    upstream.on('error', fail);
    clientSocket.on('error', () => upstream.destroy());
  });

  await new Promise<void>((resolve, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    server.close();
    throw new Error('filter proxy did not bind to 127.0.0.1');
  }
  proxyPort = address.port;

  return {
    port: proxyPort,
    url: `http://127.0.0.1:${proxyPort}`,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    }),
  };
}
