// Compares this app with the Electron app on the same PC, in turn: start, memory, idle work, size.
//   node tools/measure.mjs ROUNDS native=SuperUltra.exe electron="Super Ultra.exe"
// Each app has a data folder of its own below .run and is started once before counting, so that first-run copying does
// not count. Both read the same model engine, which is not part of any number. The graphics driver is kept awake
// (tests/window/awake.cpp), because a sleeping one holds up any program's window for up to 1.4 seconds.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { put } from './put.mjs';

const native = path.resolve(import.meta.dirname, '..');
const [rounds, ...apps] = process.argv.slice(2);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const settle = 6000;  // after the live status is on screen
const watched = 10_000;  // how long idle work is counted

// ---- The Electron app writes its own folder into the router's autostart entry at every start. The copy that is measured
// must not leave that behind: the entries are put back after each start and when this ends. If it was killed instead,
// the next run refuses and says so.

const startup = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const entries = fs.readdirSync(startup).filter((name) => /^Super Ultra.*\.lnk$/.test(name))
  .map((name) => ({ file: path.join(startup, name), was: fs.readFileSync(path.join(startup, name)) }));
for (const e of entries) {
  if (e.was.includes(Buffer.from('measure-electron', 'utf16le'))) throw new Error(`${e.file} starts a measured copy. Set it right first.`);
}
function putBack() {
  for (const e of entries) put(e.file, e.was);
}
process.on('exit', putBack);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));

// ---- when is something on screen? This app writes it down; the Electron page is asked every 10 ms.

const seen = `({
  picture: (document.querySelector('main')?.innerText.length ?? 0) > 60,
  live: /Model router\\s+(Running|Stopped)/.test(document.body?.innerText ?? ''),
})`;
async function pageOf(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(500) })).json();
  const socket = new WebSocket(list.find((p) => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    socket.onopen = ok;
    socket.onerror = no;
  });
  let n = 0;
  const waiting = new Map();
  socket.onmessage = (m) => {
    const answer = JSON.parse(m.data);
    const done = waiting.get(answer.id);
    waiting.delete(answer.id);
    if (typeof done === 'function') done(answer.result?.result?.value);
  };
  return {
    ask: () => new Promise((done) => {
      waiting.set(++n, done);
      socket.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: seen, returnByValue: true } }));
    }),
    close: () => socket.close(),
  };
}

// ---- what the app and everything it started use now

function usage(pid) {
  const script = `
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
    $ids = @(${pid})
    do {
      $n = $ids.Count
      $ids = @($ids + @($all | Where-Object { $ids -contains $_.ParentProcessId -and $_.Name -match '^Super ?Ultra' } | ForEach-Object ProcessId) | Select-Object -Unique)
    } while ($ids.Count -gt $n)
    $m = Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess }
    $p = Get-Process -Id $ids
    @{
      processes = $ids.Count
      memoryMB = [math]::Round(($m | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB, 1)
      committedMB = [math]::Round(($m | Measure-Object PrivateBytes -Sum).Sum / 1MB, 1)
      handles = ($p | Measure-Object HandleCount -Sum).Sum
      cpuMs = ($p | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds } | Measure-Object -Sum).Sum
    } | ConvertTo-Json -Compress`;
  return JSON.parse(execFileSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8' }));
}

let port = 9400;
async function once(name, exe) {
  const own = path.basename(exe) === 'SuperUltra.exe';
  const data = path.join(native, '.run', `measure-${name}`);
  fs.mkdirSync(path.join(data, 'logs'), { recursive: true });
  // Nothing that belongs to one of the two only: no update checks here, and SU_SETTINGS (JSON) for the rest.
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ routerPort: 9930, ...JSON.parse(process.env.SU_SETTINGS ?? '{}') }));
  const log = path.join(data, 'logs', 'start.log');
  const env = { ...process.env };
  let args = [`--user-data-dir=${data}`, `--remote-debugging-port=${++port}`];
  if (own) {
    fs.rmSync(log, { force: true });
    fs.writeFileSync(path.join(data, 'state.json'), '{"tourSeen":true,"engineThere":true}');
    Object.assign(env, { SUPER_ULTRA_NATIVE_DATA: data, SUPER_ULTRA_TRACE: '1', SUPER_ULTRA_OFFLINE: '1' });
    args = [];
  }
  const began = performance.now();
  const child = spawn(exe, args, { env, stdio: 'ignore' });
  const at = {};
  let page = null;
  while (performance.now() - began < 40_000 && !(at.picture && at.live)) {
    let now = {};
    try {
      if (own) {
        const lines = fs.readFileSync(log, 'utf8');
        now = { picture: lines.includes('first picture'), live: lines.includes('live router status') };
      } else {
        page ??= await pageOf(port);
        now = await page.ask();
      }
    } catch { /* not up yet */ }
    const ms = Math.round(performance.now() - began);
    if (now?.picture) at.picture ??= ms;
    if (now?.live) at.live ??= ms;
    await sleep(own ? 2 : 10);
  }
  page?.close();
  await sleep(settle);
  const before = usage(child.pid);
  await sleep(watched);
  const after = usage(child.pid);
  if (child.exitCode !== null) throw new Error(`${name} ended by itself with code ${child.exitCode}`);
  try {  // only what was started here
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'pipe' });
  } catch { /* a helper process was already gone */ }
  if (child.exitCode === null && child.signalCode === null) await new Promise((ended) => child.once('exit', ended));
  putBack();
  await sleep(1000);
  const { cpuMs, ...now } = after;
  return { ...at, ...now, idleMsPerSecond: Math.round((cpuMs - before.cpuMs) / (watched / 1000) * 10) / 10 };
}

const awake = spawn(path.join(native, '.build', 'awake.exe'), ['3600'], { stdio: ['ignore', 'pipe', 'inherit'] });
awake.on('error', (e) => { throw e; });
process.on('exit', () => awake.kill());
await new Promise((ready) => awake.stdout.once('data', ready));

const list = apps.map((a) => [a.slice(0, a.indexOf('=')), path.resolve(a.slice(a.indexOf('=') + 1))]);
const results = {};
for (const [name, exe] of list) await once(name, exe);
for (let i = 0; i < Number(rounds); i++) {
  for (const [name, exe] of i % 2 ? [...list].reverse() : list) (results[name] ??= []).push(await once(name, exe));
}
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const sizeOf = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile()).reduce((sum, f) => sum + fs.statSync(path.join(f.parentPath, f.name)).size, 0);
for (const [name, runs] of Object.entries(results)) {
  const m = Object.fromEntries(Object.keys(runs[0]).map((k) => [k, median(runs.map((r) => r[k] ?? NaN))]));
  console.log(name, JSON.stringify(m));
  console.log('  each start:', runs.map((r) => `${r.picture}/${r.live}`).join(' '), 'ms');
}
awake.kill();
for (const [name, exe] of list) {
  if (path.basename(exe) !== 'SuperUltra.exe') console.log(name, `${(sizeOf(path.dirname(exe)) / 1e6).toFixed(0)} MB on disk`);
}
