import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { insideRoot } from './windowPolicy';

const LOCAL = 0x04034b50;
const CD = 0x02014b50;
const EOCD = 0x06054b50;

export function zipEntryAllowed(name: string): boolean {
  if (!name || name.length > 260 || /[\0:\\]/.test(name)) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  const body = name.endsWith('/') ? name.slice(0, -1) : name;
  if (!body) return false;
  const parts = body.split('/');
  return parts.length > 0 && parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

function isSymlink(externalAttr: number): boolean {
  const unix = (externalAttr >>> 16) & 0xffff;
  return (unix & 0o170000) === 0o120000;
}

interface Entry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
  externalAttr: number;
  flags: number;
}

function readEntries(fd: number, size: number): Entry[] {
  const tailLen = Math.min(size, 66_000);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('The archive is not a zip file.');
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('This zip layout is not supported.');
  if (cdOffset + cdSize > size) throw new Error('The archive directory is damaged.');
  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOffset);
  const entries: Entry[] = [];
  let p = 0;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== CD) throw new Error('The archive directory is damaged.');
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const compSize = cd.readUInt32LE(p + 20);
    const uncompSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const externalAttr = cd.readUInt32LE(p + 38);
    const localOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({ name, method, compSize, uncompSize, localOffset, externalAttr, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Extract a zip only when every entry stays inside `destDir`. Links and `..` names are refused. */
export function extractZipFile(zipPath: string, destDir: string): void {
  const size = fs.statSync(zipPath).size;
  const fd = fs.openSync(zipPath, 'r');
  try {
    const entries = readEntries(fd, size);
    const root = path.resolve(destDir);
    fs.mkdirSync(root, { recursive: true });
    for (const entry of entries) {
      const name = entry.name.replace(/\\/g, '/');
      if (!zipEntryAllowed(name)) throw new Error(`Refusing a zip entry that escapes the folder: ${entry.name}`);
      if ((entry.flags & 1) !== 0) throw new Error('An encrypted zip entry was refused.');
      if (isSymlink(entry.externalAttr)) throw new Error(`Refusing a zip link: ${entry.name}`);
      const outPath = path.resolve(root, name);
      if (!insideRoot(root, outPath)) throw new Error(`Refusing a zip entry that escapes the folder: ${entry.name}`);
      if (name.endsWith('/')) {
        fs.mkdirSync(outPath, { recursive: true });
        continue;
      }
      if (entry.method !== 0 && entry.method !== 8) throw new Error(`A zip entry uses an unsupported method (${entry.method}).`);
      const local = Buffer.alloc(30);
      if (fs.readSync(fd, local, 0, 30, entry.localOffset) !== 30 || local.readUInt32LE(0) !== LOCAL) {
        throw new Error('The archive is damaged.');
      }
      const dataOffset = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      const compressed = Buffer.alloc(entry.compSize);
      if (entry.compSize && fs.readSync(fd, compressed, 0, entry.compSize, dataOffset) !== entry.compSize) {
        throw new Error('The archive is damaged.');
      }
      const data = entry.method === 0 ? compressed : zlib.inflateRawSync(compressed);
      if (data.length !== entry.uncompSize) throw new Error(`The zip entry ${entry.name} has the wrong size.`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, data);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** Stored-method zip, used by tests and small archives. */
export function packStoredZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(20, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CD, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, entry.data);
    centrals.push(central, name);
    offset += 30 + name.length + entry.data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
