// Packs what is installed into one zip, which becomes part of the installer (setup/setup.rc).
//   node pack.mjs OUT.zip FOLDER [name ...]      the names: files or folders in FOLDER; none: all of it
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [out, folder, ...names] = process.argv.slice(2);
const files = [];
const add = (name) => {
  const full = path.join(folder, name);
  if (!fs.statSync(full).isDirectory()) files.push(name);
  else for (const f of fs.readdirSync(full).sort()) add(path.posix.join(name, f));
};
for (const n of names.length ? names : fs.readdirSync(folder).sort()) add(n);

const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const kDate = 0x5c21;  // the same day in every build, so the same files give the same zip
const parts = [];
const list = [];
let at = 0;
for (const name of files) {
  const data = fs.readFileSync(path.join(folder, name));
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  const smaller = deflated.length < data.length;
  const packed = smaller ? deflated : data;
  const n = Buffer.from(name, 'utf8');
  const about = Buffer.concat([u16(20), u16(0x800), u16(smaller ? 8 : 0), u16(0), u16(kDate), u32(zlib.crc32(data)), u32(packed.length), u32(data.length), u16(n.length), u16(0)]);
  const head = Buffer.concat([u32(0x04034b50), about, n]);
  parts.push(head, packed);
  list.push(Buffer.concat([u32(0x02014b50), u16(20), about, u16(0), u16(0), u16(0), u32(0), u32(at), n]));
  at += head.length + packed.length;
}
const directory = Buffer.concat(list);
const zip = Buffer.concat([...parts, directory, u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(directory.length), u32(at), u16(0)]);
if (!fs.existsSync(out) || !fs.readFileSync(out).equals(zip)) fs.writeFileSync(out, zip);
console.log(`${path.basename(out)}: ${files.length} files, ${(zip.length / 1e6).toFixed(1)} MB`);
