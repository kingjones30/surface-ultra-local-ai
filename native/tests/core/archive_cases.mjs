// Compressed data and zip files for core_test, good and hostile, made with Node's own zlib.
// node archive_cases.mjs FOLDER [program that plays the engine]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2];
fs.mkdirSync(dir, { recursive: true });
const put = (name, data) => fs.writeFileSync(path.join(dir, name), data);

const text = 'The engine answers. '.repeat(500);
const noise = crypto.createHash('shake256', { outputLength: 300_000 }).update('fixed').digest();
const mixed = Buffer.concat([Buffer.from(text), noise.subarray(0, 70_000), Buffer.from(text), Buffer.alloc(100_000, 7)]);
const samples = { empty: Buffer.alloc(0), one: Buffer.from('a'), text: Buffer.from(text), noise, mixed, zeros: Buffer.alloc(2_000_000) };
for (const [name, data] of Object.entries(samples)) {
  put(`${name}.want`, data);
  put(`${name}.stored.raw`, zlib.deflateRawSync(data, { level: 0 }));
  put(`${name}.fast.raw`, zlib.deflateRawSync(data, { level: 1 }));
  put(`${name}.best.raw`, zlib.deflateRawSync(data, { level: 9 }));
  put(`${name}.fixed.raw`, zlib.deflateRawSync(data, { strategy: zlib.constants.Z_FIXED }));
  put(`${name}.huffman.raw`, zlib.deflateRawSync(data, { strategy: zlib.constants.Z_HUFFMAN_ONLY }));
  put(`${name}.zlib`, zlib.deflateSync(data));
}

const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v & 0xffff); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
function zip(files, change = {}) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = Buffer.from(f.data ?? '');
    const packed = f.stored ? data : zlib.deflateRawSync(data);
    const crc = f.crc ?? zlib.crc32(data);
    const size = f.size ?? data.length;
    const fixed = Buffer.concat([u16(20), u16(f.flags ?? 0x800), u16(f.method ?? (f.stored ? 0 : 8)), u16(0), u16(0), u32(crc), u32(packed.length), u32(size), u16(name.length), u16(0)]);
    const local = Buffer.concat([u32(0x04034b50), fixed, name, packed]);
    list.push(Buffer.concat([u32(0x02014b50), u16((f.unix ?? 0) ? 0x31e : 20), fixed, u16(0), u16(0), u16(0), u32((f.unix ?? 0) << 16), u32(f.offset ?? at), name]));
    parts.push(local);
    at += local.length;
  }
  const directory = Buffer.concat(list);
  const count = change.count ?? files.length;
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), u32(change.length ?? directory.length), u32(change.at ?? at), u16(0)]);
  return Buffer.concat([...parts, directory, end]);
}
const good = [{ name: 'llama-server.exe', data: noise }, { name: 'sub/', data: '', stored: true }, { name: 'sub/Größe.txt', data: text }, { name: 'plain.txt', data: 'x', stored: true }];
put('good.zip', zip(good));
if (process.argv[3]) {
  const exe = fs.readFileSync(process.argv[3]);
  const engine = (version, ...more) => zip([{ name: 'llama-server.exe', data: exe }, { name: 'version.txt', data: version }, { name: 'lib/a.dll', data: version }, ...more]);
  put('engine-v1.zip', engine('1'));
  put('engine-v2.zip', engine('2'));
  put('engine-broken.zip', engine('3', { name: 'broken', data: 'x' }));
  put('engine-after.zip', engine('4', { name: 'broken-after-swap', data: 'x' }));
  put('engine-none.zip', zip([{ name: 'readme.txt', data: 'x' }]));
}
const hostile = {
  parent: [{ name: '../out.txt', data: 'x' }], inner: [{ name: 'a/../../out.txt', data: 'x' }], drive: [{ name: 'C:/out.txt', data: 'x' }], root: [{ name: '/out.txt', data: 'x' }],
  backslash: [{ name: 'a\\..\\..\\out.txt', data: 'x' }], stream: [{ name: 'a.txt:hidden', data: 'x' }], device: [{ name: 'sub/nul.txt', data: 'x' }], dots: [{ name: 'a./b', data: 'x' }],
  empty: [{ name: '', data: 'x' }], control: [{ name: 'a\u0001b', data: 'x' }], link: [{ name: 'link', data: 'C:\\Windows', unix: 0o120777 }],
  locked: [{ name: 'a.txt', data: 'x', flags: 0x801 }], method: [{ name: 'a.txt', data: 'x', method: 14 }], crc: [{ name: 'a.txt', data: 'hello', crc: 5 }],
  short: [{ name: 'a.txt', data: 'hello', size: 3 }], long: [{ name: 'a.txt', data: 'hello', size: 5000 }], bomb: [{ name: 'a.txt', data: Buffer.alloc(3_000_000), size: 100 }],
  offset: [{ name: 'a.txt', data: 'x', offset: 0x7ffffff0 }], twice: [{ name: 'a.txt', data: '1' }, { name: 'A.TXT', data: '2' }],
  // The first file is fine: nothing at all may be written when a later one is not.
  later: [{ name: 'fine.txt', data: 'x' }, { name: '../out.txt', data: 'x' }],
};
for (const [name, files] of Object.entries(hostile)) put(`bad-${name}.zip`, zip(files));
put('bad-count.zip', zip(good, { count: 60000 }));
put('bad-directory.zip', zip(good, { at: 0xfffffff0 }));
put('bad-length.zip', zip(good, { length: 0xfffffff0 }));
put('bad-cut.zip', zip(good).subarray(0, 9000));
put('bad-nothing.zip', Buffer.alloc(0));
put('bad-text.zip', 'this is a web page and not a zip');
