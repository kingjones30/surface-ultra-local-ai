// What is shipped, read from the finished files: one program and no packages, all of Windows' defences in their headers,
// nothing about the PC they were built on, and an installer that holds exactly what it should.
//   node tests/ship.mjs [folder with the programs] [--signed]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const native = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const folder = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(native, '.build'));
let good = 0;
let bad = 0;
const check = (ok, what) => {
  if (ok) good++;
  else {
    bad++;
    console.log(`FAIL ${what}`);
  }
};

// ---- one program file (the PE format of Windows)

function readProgram(file) {
  const b = fs.readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  const optional = pe + 24;
  const sections = [];
  for (let i = 0, at = optional + b.readUInt16LE(pe + 20); i < b.readUInt16LE(pe + 6); i++, at += 40) {
    sections.push({ size: b.readUInt32LE(at + 8), address: b.readUInt32LE(at + 12), raw: b.readUInt32LE(at + 20), flags: b.readUInt32LE(at + 36) });
  }
  const place = (address) => {
    const s = sections.find((x) => address >= x.address && address < x.address + x.size);
    return s ? address - s.address + s.raw : -1;
  };
  const text = (at) => b.toString('latin1', at, b.indexOf(0, at));
  const table = (n) => b.readUInt32LE(optional + 112 + n * 8);
  const libraries = [];
  if (table(1)) {
    for (let at = place(table(1)); b.readUInt32LE(at + 12); at += 20) libraries.push(text(place(b.readUInt32LE(at + 12))).toLowerCase());
  }
  if (table(13)) {  // the ones that are loaded at their first use
    for (let at = place(table(13)); b.readUInt32LE(at + 4); at += 32) libraries.push(text(place(b.readUInt32LE(at + 4))).toLowerCase());
  }
  const config = place(table(10));
  return {
    bytes: b,
    machine: b.readUInt16LE(pe + 4),
    flags: b.readUInt16LE(optional + 70),
    writableCode: sections.some((s) => (s.flags & 0x20000000) !== 0 && (s.flags & 0x80000000) !== 0),
    libraries,
    guard: b.readUInt32LE(config + 144),
    loadFrom: b.readUInt16LE(config + 78),
    signed: b.readUInt32LE(optional + 112 + 4 * 8 + 4) > 0,
  };
}

// Windows' own libraries that the app is linked with. A new one here is a decision, not an accident.
const windows = new Set(['kernel32.dll', 'user32.dll', 'gdi32.dll', 'shell32.dll', 'ole32.dll', 'oleaut32.dll', 'advapi32.dll', 'ws2_32.dll', 'iphlpapi.dll',
  'winhttp.dll', 'bcrypt.dll', 'crypt32.dll', 'wintrust.dll', 'version.dll', 'userenv.dll', 'd2d1.dll', 'd3d11.dll', 'dwrite.dll', 'dxgi.dll', 'dwmapi.dll',
  'imm32.dll', 'mscms.dll', 'uiautomationcore.dll', 'windowscodecs.dll', 'comdlg32.dll', 'propsys.dll', 'shlwapi.dll', 'winmm.dll', 'ntdll.dll']);
const mine = [os.homedir(), os.hostname(), native, path.dirname(native)].flatMap((s) => [s, s.replaceAll('\\', '/')]).filter((s) => s.length > 3);

for (const name of ['SuperUltra.exe', 'Uninstall.exe', 'Setup.exe']) {
  const p = readProgram(path.join(folder, name));
  check(p.machine === 0xaa64, `${name} is built for Arm64`);
  check(p.libraries.length > 3, `${name}: its libraries can be read`);
  for (const l of p.libraries) check(windows.has(l) || l.startsWith('api-ms-win-'), `${name} loads ${l}, which is not on the list of Windows' libraries`);
  for (const [bit, what] of [[0x20, 'a 64-bit address space'], [0x40, 'a new address at each start'], [0x100, 'no code in data'], [0x4000, 'control flow guard']]) {
    check((p.flags & bit) !== 0, `${name}: ${what}`);
  }
  check((p.guard & 0x500) === 0x500, `${name}: the list of allowed jump targets is there`);
  check(p.loadFrom === 0x800, `${name}: its libraries come from System32 only`);
  check(!p.writableCode, `${name}: no code that can be written`);
  const lower = p.bytes.toString('latin1').toLowerCase();
  const wide = p.bytes.toString('utf16le').toLowerCase() + p.bytes.subarray(1).toString('utf16le').toLowerCase();
  for (const s of mine) check(!lower.includes(s.toLowerCase()) && !wide.includes(s.toLowerCase()), `${name} holds a path or a name of the PC it was built on`);
  for (const s of ['webview2loader', 'libnode', 'electron.exe']) check(!lower.includes(s), `${name}: nothing of ${s}`);
  if (args.includes('--signed')) check(p.signed, `${name} is signed`);
}

// ---- the installer's content

function readZip(b) {
  const files = new Map();
  let at = b.readUInt32LE(b.length - 6);
  for (let n = b.readUInt16LE(b.length - 12); n > 0; n--) {
    const [method, size, name, extra, note] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 20), b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32)];
    const local = b.readUInt32LE(at + 42);
    const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(from, from + size);
    files.set(b.toString('utf8', at + 46, at + 46 + name), method ? zlib.inflateRawSync(data) : data);
    at += 46 + name + extra + note;
  }
  return files;
}
const zip = fs.readFileSync(path.join(folder, 'payload.zip'));
check(fs.readFileSync(path.join(folder, 'Setup.exe')).includes(zip), 'the installer holds the newest package');
const files = readZip(zip);
const info = fs.readFileSync(path.join(folder, 'gen/build_info.cpp'), 'utf8');
const hashes = new Map([...info.matchAll(/^ {10}\{"([^"]+)", "([0-9a-f]{64})"\},$/gm)].map((m) => [m[1], m[2]]));
check(hashes.size > 50, 'the program knows the fingerprints of its files');
for (const [name, data] of files) {
  if (['SuperUltra.exe', 'Uninstall.exe'].includes(name)) {
    check(data.equals(fs.readFileSync(path.join(folder, name))), `${name} in the package is the tested one`);
  } else if (name !== 'Licences.txt') {
    check(createHash('sha256').update(data).digest('hex') === hashes.get(name.replace(/^repo\//, '')), `${name} has the fingerprint the program expects`);
  }
  check(!/(^|\/)(node_modules|\.git|\.env)|\.(pdb|node|dll|ts|tsx)$/i.test(name), `${name} does not belong in the package`);
  if (!/\.(exe|zip|png|ico)$/i.test(name)) {
    const words = data.toString('utf8').toLowerCase();
    for (const s of mine) check(!words.includes(s.toLowerCase()), `${name} holds a path or a name of the PC it was built on`);
    check(!/-----begin [a-z ]*private key|\bghp_[a-z0-9]{36}|\bsk-[a-z0-9-]{16,}|\bakia[0-9a-z]{16}\b/.test(words), `${name} holds a key`);
  }
}
check(files.size === hashes.size + 3, 'nothing is missing in the package, and nothing is extra');
check(files.has('Licences.txt') && files.has('SuperUltra.exe') && files.has('Uninstall.exe'), 'the package holds the programs and the licences');

// ---- the program about itself: every defence is in force while it runs, and its files are undamaged
let said = '';
try {
  said = execFileSync(path.join(folder, 'SuperUltra.exe'), ['--check'], { encoding: 'utf8', timeout: 60_000 });
} catch (e) {
  said = `${e.stdout ?? ''}${e.stderr ?? ''}` || String(e);
}
check(said === '', `the program finds nothing wrong with itself: ${said}`);

console.log(`ship: ${good} passed, ${bad} failed; ${files.size} files, installer ${(fs.statSync(path.join(folder, 'Setup.exe')).size / 1e6).toFixed(1)} MB`);
process.exit(bad ? 1 : 0);
