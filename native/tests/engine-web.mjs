// A running engine must not serve web pages: node tests/engine-web.mjs PORT
// It asks as this app does, as a page of a web site would, and by a foreign name that leads to this PC.
import http from 'node:http';

const port = Number(process.argv[2]);
const ask = (method, path, headers) => new Promise((resolve) => {
  const r = http.request({ host: '127.0.0.1', port, method, path, headers, timeout: 10_000 }, (a) => {
    a.resume();
    a.on('end', () => resolve({ status: a.statusCode, open: a.headers['access-control-allow-origin'] }));
  });
  r.on('error', (e) => resolve({ status: e.code }));
  r.on('timeout', () => r.destroy(new Error('silent')));
  r.end(method === 'POST' ? '{}' : undefined);
});
const json = { 'content-type': 'application/json' };
const page = { origin: 'https://example.com' };
const cases = [
  ['the app itself is answered', 200, 'GET', '/v1/models', {}],
  ['a web page is refused', 403, 'GET', '/v1/models', page],
  ['a web page cannot chat', 403, 'POST', '/v1/chat/completions', { ...page, ...json }],
  ['nor can one that hides where it is from', 403, 'POST', '/v1/chat/completions', { origin: 'null', ...json }],
  // Some engines answer this question with 200. What counts is that no permission is in the answer.
  ['nor is it given permission', 0, 'OPTIONS', '/v1/chat/completions', { ...page, 'access-control-request-method': 'POST' }],
  ['a foreign name for this PC is refused', 403, 'GET', '/v1/models', { host: `example.com:${port}` }],
];
let bad = 0;
for (const [what, want, ...how] of cases) {
  const got = await ask(...how);
  const ok = (!want || got.status === want) && (want === 200 || got.open === undefined);
  bad += ok ? 0 : 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${got.status}${got.open ? `, open to ${got.open}` : ''}`);
}
process.exit(bad ? 1 : 0);
