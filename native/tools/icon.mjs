// Draws host/app.ico, the icon of the program, its window and its installers, from host/mark.svg. After a change there:
//   node tools/icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const native = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { Resvg } = createRequire(path.join(native, '../app/package.json'))('@resvg/resvg-js');
const svg = fs.readFileSync(path.join(native, 'host/mark.svg'), 'utf8');
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = sizes.map((s) => Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: s } }).render().asPng()));

const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((s, i) => {
  const b = 6 + 16 * i;
  head.writeUInt8(s % 256, b);  // 0 stands for 256
  head.writeUInt8(s % 256, b + 1);
  head.writeUInt16LE(1, b + 4);
  head.writeUInt16LE(32, b + 6);
  head.writeUInt32LE(images[i].length, b + 8);
  head.writeUInt32LE(at, b + 12);
  at += images[i].length;
});
fs.writeFileSync(path.join(native, 'host/app.ico'), Buffer.concat([head, ...images]));
console.log(`host/app.ico: ${sizes.join(', ')}`);
